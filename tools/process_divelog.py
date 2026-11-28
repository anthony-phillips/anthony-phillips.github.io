#!/usr/bin/env python3
"""
Process a Subsurface (.ssrf) XML dive log into lightweight, privacy-safe
JSON and JS data files for the Phillips Diving LLC "Where I've Been" page.

Usage:
    python3 tools/process_divelog.py
    python3 tools/process_divelog.py path/to/updated.ssrf
"""

from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
from pathlib import Path
import xml.etree.ElementTree as ET


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INPUT_DIR = REPO_ROOT / "context"
DEFAULT_WRECK_META = REPO_ROOT / "tools" / "shipwrecks_meta.json"
DEFAULT_JSON_OUT = REPO_ROOT / "data" / "dive-stats.json"
DEFAULT_JS_OUT = REPO_ROOT / "data" / "dive-stats.js"

# Salinity threshold (g/l): >= 1015 g/l is treated as saltwater, < 1015 g/l as freshwater
SALTWATER_THRESHOLD_GL = 1015.0
LITERS_PER_CUFT = 28.316846592
FALLBACK_SAC_LPM = 15.0

# Explicit water-type overrides for sites where the dive computer / log may omit salinity.
# Keys are matched case-insensitively against the Subsurface dive site name.
SITE_WATER_TYPE_OVERRIDES: dict[str, str] = {
    "bonaire": "saltwater",
    "nassau": "saltwater",
    "grand turk": "saltwater",
    "key largo": "saltwater",
    "key west": "saltwater",
    "jupiter": "saltwater",
    "blue heron bridge": "saltwater",
    "detroit zoo": "freshwater",
}

# Fallback country labels for sites missing a <geo> tag in Subsurface
SITE_COUNTRY_OVERRIDES: dict[str, str] = {
    "port austin": "USA",
    "grind stone city": "USA",
    "presque isle": "USA",
}

# Great Lakes dive ports mapped to their lake/basin for shipwreck extraction.
# Add new Great Lakes ports here if you dive wrecks from a new harbor.
GREAT_LAKES_SITE_LAKES: dict[str, str] = {
    "port sanilac": "Lake Huron",
    "harbor beach": "Lake Huron",
    "port austin": "Lake Huron",
    "grind stone city": "Lake Huron",
    "presque isle": "Lake Huron",
    "alpena": "Lake Huron",
    "rogers city": "Lake Huron",
    "lexington": "Lake Huron",
    "tobermory": "Georgian Bay (Lake Huron)",
    "wiarton": "Georgian Bay (Lake Huron)",
    "toronto": "Lake Ontario",
    "kingston": "Lake Ontario",
    "brockville": "St. Lawrence River",
    "st. ignace": "Straits of Mackinac",
    "mackinaw city": "Straits of Mackinac",
    "munising": "Lake Superior",
    "whitefish point": "Lake Superior",
    "marquette": "Lake Superior",
    "isle royale": "Lake Superior",
    "milwaukee": "Lake Michigan",
    "ludington": "Lake Michigan",
    "traverse city": "Lake Michigan",
    "erie": "Lake Erie",
    "cleveland": "Lake Erie",
}

# Dive log tags that describe conditions/landmarks rather than shipwrecks
NON_WRECK_TAGS: set[str] = {
    "malfunction",
    "big tub lighthouse",
    "penetration",
    "low visibility",
    "narcosis",
    "training",
    "solo",
    "night",
    "ice",
    "cave",
    "drift",
    "shore",
    "boat",
}


def parse_number(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return float(value.strip().split()[0].replace("%", ""))
    except (ValueError, IndexError):
        return None


def parse_duration_seconds(value: str | None) -> float:
    """Parse Subsurface time/duration strings like '32:36 min' or '1:12:05 min' into seconds."""
    if not value:
        return 0.0
    token = value.strip().split()[0]
    parts = [int(p) for p in token.split(":")]
    if len(parts) == 2:
        return parts[0] * 60.0 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]
    return float(parts[0]) * 60.0


def parse_duration_minutes(value: str | None) -> float:
    return parse_duration_seconds(value) / 60.0


def split_day_night_minutes(start_time_str: str, duration_min: float) -> tuple[float, float]:
    """
    Split a dive's underwater duration accurately between:
      - Day:   07:00:00 to 18:59:59 (minutes 420..1140 of the day)
      - Night: 19:00:00 to 06:59:59 (minutes 0..420 and 1140..1440 of the day)
    Handles dives that cross either the 7am or 7pm boundary.
    """
    if duration_min <= 0:
        return 0.0, 0.0

    try:
        parts = [int(p) for p in start_time_str.strip().split(":")]
        start_min = parts[0] * 60.0 + (parts[1] if len(parts) > 1 else 0) + (
            parts[2] / 60.0 if len(parts) > 2 else 0.0
        )
    except (ValueError, IndexError):
        return duration_min, 0.0

    day_total = 0.0
    night_total = 0.0
    remaining = duration_min
    cursor = start_min % 1440.0

    while remaining > 1e-6:
        if 420.0 <= cursor < 1140.0:
            chunk = min(remaining, 1140.0 - cursor)
            day_total += chunk
        elif cursor < 420.0:
            chunk = min(remaining, 420.0 - cursor)
            night_total += chunk
        else:
            chunk = min(remaining, 1440.0 - cursor)
            night_total += chunk
        remaining -= chunk
        cursor = (cursor + chunk) % 1440.0

    return round(day_total, 2), round(night_total, 2)


def classify_salinity_value(salinity_str: str | None) -> str | None:
    val = parse_number(salinity_str)
    if val is None or val <= 0:
        return None
    return "saltwater" if val >= SALTWATER_THRESHOLD_GL else "freshwater"


def classify_gas_mix(o2_pct: float, he_pct: float) -> str:
    if he_pct > 0.0:
        return "trimix"
    if o2_pct >= 99.0:
        return "O2"
    if o2_pct > 22.0:
        return "nitrox"
    return "air"


def parse_ssrf(input_path: Path) -> dict:
    tree = ET.parse(input_path)
    root = tree.getroot()

    # 1. Load dive sites
    sites_meta: dict[str, dict] = {}
    for site_el in root.findall(".//divesites/site"):
        uid = (site_el.attrib.get("uuid") or "").strip()
        if not uid:
            continue
        name = (site_el.attrib.get("name") or "Unknown Site").strip()
        gps_str = (site_el.attrib.get("gps") or "").strip()
        lat, lng = None, None
        if gps_str:
            coords = gps_str.split()
            if len(coords) >= 2:
                try:
                    lat = round(float(coords[0]), 6)
                    lng = round(float(coords[1]), 6)
                except ValueError:
                    pass
        geos = [g.attrib.get("value", "").strip() for g in site_el.findall("geo") if g.attrib.get("value")]
        country = geos[0] if geos else SITE_COUNTRY_OVERRIDES.get(name.lower(), "")
        sites_meta[uid] = {
            "id": uid,
            "name": name,
            "lat": lat,
            "lng": lng,
            "country": country,
            "description": (site_el.attrib.get("description") or "").strip(),
        }

    valid_dive_els = [
        d for d in root.findall(".//dives//dive") if d.attrib.get("invalid") != "1"
    ]

    # Compute median logged SAC (L/min) for estimating gas on non-transmitted cylinders
    logged_sacs = sorted(
        val
        for d in valid_dive_els
        if (val := parse_number(d.attrib.get("sac"))) is not None and 5.0 <= val <= 45.0
    )
    median_sac_lpm = logged_sacs[len(logged_sacs) // 2] if logged_sacs else FALLBACK_SAC_LPM

    # 2. First pass over valid dives to collect explicit salinity per site and gas metrics
    raw_dives = []
    site_explicit_water: dict[str, Counter] = defaultdict(Counter)

    gas_liters_total: Counter = Counter()
    gas_liters_measured: Counter = Counter()
    gas_liters_estimated: Counter = Counter()
    gas_minutes: Counter = Counter()
    gas_dive_counts: Counter = Counter()
    helium_liters_total = 0.0
    helium_liters_measured = 0.0
    helium_liters_estimated = 0.0

    for dive_el in valid_dive_els:
        site_id = (dive_el.attrib.get("divesiteid") or "").strip()
        date_str = (dive_el.attrib.get("date") or "").strip()
        time_str = (dive_el.attrib.get("time") or "12:00:00").strip()
        duration_min = parse_duration_minutes(dive_el.attrib.get("duration"))
        if duration_min <= 0:
            continue

        # Explicit salinity from <dive watersalinity="..."> or <divecomputer><water salinity="...">
        explicit_water = classify_salinity_value(dive_el.attrib.get("watersalinity"))
        dc_depths: list[float] = []
        sample_depths: list[float] = []
        header_temps: list[float] = []
        sample_temps: list[float] = []

        dt_el = dive_el.find("divetemperature")
        if dt_el is not None:
            t_val = parse_number(dt_el.attrib.get("water"))
            if t_val is not None:
                header_temps.append(t_val)

        dc_els = dive_el.findall("divecomputer")
        for dc_el in dc_els:
            if explicit_water is None:
                w_el = dc_el.find("water")
                if w_el is not None:
                    explicit_water = classify_salinity_value(w_el.attrib.get("salinity"))

            depth_el = dc_el.find("depth")
            if depth_el is not None:
                d_val = parse_number(depth_el.attrib.get("max"))
                if d_val is not None:
                    dc_depths.append(d_val)

            temp_el = dc_el.find("temperature")
            if temp_el is not None:
                t_val = parse_number(temp_el.attrib.get("water"))
                if t_val is not None:
                    header_temps.append(t_val)

            for smp_el in dc_el.findall("sample"):
                st = parse_number(smp_el.attrib.get("temp"))
                if st is not None:
                    sample_temps.append(st)
                sd = parse_number(smp_el.attrib.get("depth"))
                if sd is not None:
                    sample_depths.append(sd)

        if explicit_water and site_id:
            site_explicit_water[site_id][explicit_water] += 1

        max_depth_m = (
            round(max(dc_depths), 2)
            if dc_depths
            else (round(max(sample_depths), 2) if sample_depths else None)
        )
        all_temps = sample_temps if sample_temps else header_temps
        min_temp_c = round(min(all_temps), 2) if all_temps else None

        day_min, night_min = split_day_night_minutes(time_str, duration_min)
        tags = [
            t.strip()
            for t in (dive_el.attrib.get("tags") or "").split(",")
            if t.strip()
        ]

        # Gas consumption calculation:
        #   - Uses exact tank pressure deltas (start/end or transmitter samples) when available
        #   - Falls back to depth-integrated ATA-minutes * dive SAC (or median SAC) across gas switches
        cyl_els = dive_el.findall("cylinder")
        if cyl_els:
            dive_sac_val = parse_number(dive_el.attrib.get("sac"))
            dive_sac_lpm = (
                dive_sac_val
                if (dive_sac_val is not None and 5.0 <= dive_sac_val <= 45.0)
                else median_sac_lpm
            )
            primary_dc = next((c for c in dc_els if c.find("sample") is not None), dc_els[0] if dc_els else None)

            samp_pressures: dict[int, list[float]] = defaultdict(list)
            samples_profile: list[tuple[float, float]] = []
            gaschanges: list[tuple[float, int]] = []

            if primary_dc is not None:
                for ev in primary_dc.findall("event"):
                    if ev.attrib.get("name") != "gaschange":
                        continue
                    t_sec = parse_duration_seconds(ev.attrib.get("time"))
                    c_idx = None
                    if "cylinder" in ev.attrib:
                        try:
                            c_idx = int(ev.attrib["cylinder"])
                        except ValueError:
                            c_idx = None
                    if c_idx is None:
                        ev_o2 = parse_number(ev.attrib.get("o2")) or 21.0
                        ev_he = parse_number(ev.attrib.get("he")) or 0.0
                        for ci, cel in enumerate(cyl_els):
                            co2 = parse_number(cel.attrib.get("o2")) or 21.0
                            che = parse_number(cel.attrib.get("he")) or 0.0
                            if abs(co2 - ev_o2) < 0.6 and abs(che - ev_he) < 0.6:
                                c_idx = ci
                                break
                    if c_idx is not None and 0 <= c_idx < len(cyl_els):
                        gaschanges.append((t_sec, c_idx))
                gaschanges.sort(key=lambda x: x[0])

                for smp in primary_dc.findall("sample"):
                    t_sec = parse_duration_seconds(smp.attrib.get("time"))
                    d_m = parse_number(smp.attrib.get("depth")) or 0.0
                    samples_profile.append((t_sec, d_m))
                    for k, v in smp.attrib.items():
                        if "pressure" not in k:
                            continue
                        p_val = parse_number(v)
                        if p_val is None:
                            continue
                        idx = 0 if k in ("pressure", "pressure0") else int(k.replace("pressure", ""))
                        samp_pressures[idx].append(p_val)

            cyl_ata_min: dict[int, float] = defaultdict(float)
            cyl_min: dict[int, float] = defaultdict(float)
            if len(samples_profile) >= 2:
                active_cyl = gaschanges[0][1] if (gaschanges and gaschanges[0][0] == 0) else 0
                gc_ptr = 1 if (gaschanges and gaschanges[0][0] == 0) else 0
                for i in range(1, len(samples_profile)):
                    t0, d0 = samples_profile[i - 1]
                    t1, d1 = samples_profile[i]
                    while gc_ptr < len(gaschanges) and gaschanges[gc_ptr][0] <= t0:
                        active_cyl = gaschanges[gc_ptr][1]
                        gc_ptr += 1
                    dt_min = max(0.0, (t1 - t0) / 60.0)
                    avg_depth_m = 0.5 * (d0 + d1)
                    cyl_ata_min[active_cyl] += dt_min * (1.0 + avg_depth_m / 10.0)
                    cyl_min[active_cyl] += dt_min
            else:
                mean_d = 0.0
                if primary_dc is not None and primary_dc.find("depth") is not None:
                    dp_el = primary_dc.find("depth")
                    mean_d = parse_number(dp_el.attrib.get("mean")) or parse_number(dp_el.attrib.get("max")) or 0.0
                cyl_ata_min[0] = duration_min * (1.0 + mean_d / 10.0)
                cyl_min[0] = duration_min

            dive_seen_cats: set[str] = set()
            for idx, cel in enumerate(cyl_els):
                o2_pct = parse_number(cel.attrib.get("o2"))
                if o2_pct is None:
                    o2_pct = 21.0
                he_pct = parse_number(cel.attrib.get("he")) or 0.0
                size_l = parse_number(cel.attrib.get("size"))
                cat = classify_gas_mix(o2_pct, he_pct)

                if cyl_min[idx] > 0:
                    gas_minutes[cat] += cyl_min[idx]
                    dive_seen_cats.add(cat)

                p_start = parse_number(cel.attrib.get("start"))
                if p_start is None and len(samp_pressures[idx]) >= 2:
                    p_start = samp_pressures[idx][0]
                p_end = parse_number(cel.attrib.get("end"))
                if p_end is None and len(samp_pressures[idx]) >= 2:
                    p_end = samp_pressures[idx][-1]

                if size_l and p_start is not None and p_end is not None and p_start > p_end:
                    used_l = (p_start - p_end) * size_l
                    gas_liters_measured[cat] += used_l
                    gas_liters_total[cat] += used_l
                    if he_pct > 0:
                        he_l = used_l * (he_pct / 100.0)
                        helium_liters_measured += he_l
                        helium_liters_total += he_l
                    dive_seen_cats.add(cat)
                elif cyl_ata_min[idx] > 0:
                    est_l = cyl_ata_min[idx] * dive_sac_lpm
                    gas_liters_estimated[cat] += est_l
                    gas_liters_total[cat] += est_l
                    if he_pct > 0:
                        he_l = est_l * (he_pct / 100.0)
                        helium_liters_estimated += he_l
                        helium_liters_total += he_l

            for cat in dive_seen_cats:
                gas_dive_counts[cat] += 1

        raw_dives.append(
            {
                "date": date_str,
                "time": time_str,
                "siteId": site_id,
                "durationMin": round(duration_min, 2),
                "dayMin": day_min,
                "nightMin": night_min,
                "maxDepthM": max_depth_m,
                "minTempC": min_temp_c,
                "explicitWater": explicit_water,
                "tags": tags,
            }
        )

    # 3. Resolve water type for every dive, aggregate per site & Great Lakes shipwrecks
    site_stats: dict[str, dict] = {}
    wreck_stats: dict[str, dict] = {}
    dives_compact: list[dict] = []

    for d in raw_dives:
        site_id = d["siteId"]
        site_info = sites_meta.get(site_id)
        site_name_lower = site_info["name"].lower() if site_info else ""

        water_type = d["explicitWater"]
        if water_type is None and site_name_lower in SITE_WATER_TYPE_OVERRIDES:
            water_type = SITE_WATER_TYPE_OVERRIDES[site_name_lower]
        if water_type is None and site_id and site_explicit_water[site_id]:
            water_type = site_explicit_water[site_id].most_common(1)[0][0]
        if water_type is None:
            water_type = "unknown"

        dives_compact.append(
            {
                "date": d["date"],
                "durationMin": d["durationMin"],
                "dayMin": d["dayMin"],
                "nightMin": d["nightMin"],
                "maxDepthM": d["maxDepthM"],
                "minTempC": d["minTempC"],
                "waterType": water_type,
                "siteId": site_id or None,
            }
        )

        # Aggregate Great Lakes shipwrecks from dive tags on Great Lakes sites
        lake_name = GREAT_LAKES_SITE_LAKES.get(site_name_lower)
        if lake_name and d["tags"]:
            for tag in d["tags"]:
                if tag.lower() in NON_WRECK_TAGS:
                    continue
                if tag not in wreck_stats:
                    wreck_stats[tag] = {
                        "name": tag,
                        "lakes": Counter(),
                        "ports": Counter(),
                        "diveCount": 0,
                        "totalMinutes": 0.0,
                        "maxDepthM": None,
                        "minTempC": None,
                        "firstDate": d["date"],
                        "lastDate": d["date"],
                    }
                ws = wreck_stats[tag]
                ws["lakes"][lake_name] += 1
                ws["ports"][site_info["name"]] += 1
                ws["diveCount"] += 1
                ws["totalMinutes"] = round(ws["totalMinutes"] + d["durationMin"], 2)
                if d["maxDepthM"] is not None:
                    ws["maxDepthM"] = (
                        d["maxDepthM"]
                        if ws["maxDepthM"] is None
                        else max(ws["maxDepthM"], d["maxDepthM"])
                    )
                if d["minTempC"] is not None:
                    ws["minTempC"] = (
                        d["minTempC"]
                        if ws["minTempC"] is None
                        else min(ws["minTempC"], d["minTempC"])
                    )
                if d["date"] and (not ws["firstDate"] or d["date"] < ws["firstDate"]):
                    ws["firstDate"] = d["date"]
                if d["date"] and (not ws["lastDate"] or d["date"] > ws["lastDate"]):
                    ws["lastDate"] = d["date"]

        if site_info and site_info["lat"] is not None and site_info["lng"] is not None:
            if site_id not in site_stats:
                site_stats[site_id] = {
                    **site_info,
                    "diveCount": 0,
                    "totalMinutes": 0.0,
                    "maxDepthM": None,
                    "minTempC": None,
                    "waterTypes": Counter(),
                    "firstDate": d["date"],
                    "lastDate": d["date"],
                    "tags": Counter(),
                }
            st = site_stats[site_id]
            st["diveCount"] += 1
            st["totalMinutes"] = round(st["totalMinutes"] + d["durationMin"], 2)
            if d["maxDepthM"] is not None:
                st["maxDepthM"] = (
                    d["maxDepthM"]
                    if st["maxDepthM"] is None
                    else max(st["maxDepthM"], d["maxDepthM"])
                )
            if d["minTempC"] is not None:
                st["minTempC"] = (
                    d["minTempC"]
                    if st["minTempC"] is None
                    else min(st["minTempC"], d["minTempC"])
                )
            st["waterTypes"][water_type] += 1
            if d["date"] and (not st["firstDate"] or d["date"] < st["firstDate"]):
                st["firstDate"] = d["date"]
            if d["date"] and (not st["lastDate"] or d["date"] > st["lastDate"]):
                st["lastDate"] = d["date"]
            for t in d["tags"]:
                st["tags"][t] += 1

    # Finalize sorted site list
    sites_out = []
    for st in sorted(site_stats.values(), key=lambda x: (-x["totalMinutes"], -x["diveCount"])):
        primary_water = st["waterTypes"].most_common(1)[0][0] if st["waterTypes"] else "unknown"
        top_tags = [t for t, _ in st["tags"].most_common(4)]
        sites_out.append(
            {
                "id": st["id"],
                "name": st["name"],
                "lat": st["lat"],
                "lng": st["lng"],
                "country": st["country"],
                "description": st["description"],
                "diveCount": st["diveCount"],
                "totalMinutes": round(st["totalMinutes"], 1),
                "maxDepthM": st["maxDepthM"],
                "minTempC": st["minTempC"],
                "waterType": primary_water,
                "firstDate": st["firstDate"],
                "lastDate": st["lastDate"],
                "topTags": top_tags,
            }
        )

    # Load optional curated shipwreck metadata (sinking date, length, type, coords, image, link)
    wreck_meta: dict[str, dict] = {}
    if DEFAULT_WRECK_META.exists():
        raw_meta = json.loads(DEFAULT_WRECK_META.read_text(encoding="utf-8"))
        for k, v in raw_meta.items():
            if not k.startswith("_") and isinstance(v, dict):
                wreck_meta[k.lower()] = v

    # Finalize sorted Great Lakes shipwrecks list
    shipwrecks_out = []
    for ws in sorted(wreck_stats.values(), key=lambda x: (-x["diveCount"], -x["totalMinutes"], x["name"])):
        meta = wreck_meta.get(ws["name"].lower(), {})
        entry = {
            "name": ws["name"],
            "lake": ws["lakes"].most_common(1)[0][0] if ws["lakes"] else "Great Lakes",
            "port": ws["ports"].most_common(1)[0][0] if ws["ports"] else "",
            "diveCount": ws["diveCount"],
            "totalMinutes": round(ws["totalMinutes"], 1),
            "totalHours": round(ws["totalMinutes"] / 60.0, 2),
            "maxDepthM": ws["maxDepthM"],
            "minTempC": ws["minTempC"],
            "firstDate": ws["firstDate"],
            "lastDate": ws["lastDate"],
        }
        for field in ("sunkDate", "sunkLabel", "lengthFt", "vesselType", "coords", "image", "learnMoreUrl"):
            if meta.get(field) not in (None, ""):
                entry[field] = meta[field]
        shipwrecks_out.append(entry)

    # Finalize gas consumption breakdown
    gas_categories = {}
    for cat in ("air", "nitrox", "O2", "trimix"):
        tot_l = gas_liters_total[cat]
        meas_l = gas_liters_measured[cat]
        est_l = gas_liters_estimated[cat]
        gas_categories[cat] = {
            "cuft": round(tot_l / LITERS_PER_CUFT, 1),
            "liters": round(tot_l, 0),
            "measuredCuft": round(meas_l / LITERS_PER_CUFT, 1),
            "estimatedCuft": round(est_l / LITERS_PER_CUFT, 1),
            "hours": round(gas_minutes[cat] / 60.0, 1),
            "dives": gas_dive_counts[cat],
        }

    total_gas_l = sum(gas_liters_total.values())
    gas_consumption = {
        "totalCuft": round(total_gas_l / LITERS_PER_CUFT, 1),
        "totalLiters": round(total_gas_l, 0),
        "totalHeliumCuft": round(helium_liters_total / LITERS_PER_CUFT, 1),
        "totalHeliumLiters": round(helium_liters_total, 0),
        "measuredHeliumCuft": round(helium_liters_measured / LITERS_PER_CUFT, 1),
        "estimatedHeliumCuft": round(helium_liters_estimated / LITERS_PER_CUFT, 1),
        "medianSacLpm": round(median_sac_lpm, 2),
        "medianSacCuftMin": round(median_sac_lpm / LITERS_PER_CUFT, 2),
        "categories": gas_categories,
    }

    all_dates = [d["date"] for d in dives_compact if d["date"]]
    all_depths = [d["maxDepthM"] for d in dives_compact if d["maxDepthM"] is not None]
    all_temps = [d["minTempC"] for d in dives_compact if d["minTempC"] is not None]
    total_minutes = round(sum(d["durationMin"] for d in dives_compact), 1)
    countries = sorted({s["country"] for s in sites_out if s["country"]})

    return {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "summary": {
            "totalDives": len(dives_compact),
            "totalMinutes": total_minutes,
            "totalHours": round(total_minutes / 60.0, 1),
            "siteCount": len(sites_out),
            "countryCount": len(countries),
            "countries": countries,
            "maxDepthM": max(all_depths) if all_depths else None,
            "minTempC": min(all_temps) if all_temps else None,
            "totalHeliumCuft": gas_consumption["totalHeliumCuft"],
            "firstDiveDate": min(all_dates) if all_dates else None,
            "lastDiveDate": max(all_dates) if all_dates else None,
        },
        "gasConsumption": gas_consumption,
        "shipwrecks": shipwrecks_out,
        "sites": sites_out,
        "dives": dives_compact,
    }


def find_default_input() -> Path | None:
    """Return the most recently modified .ssrf file in context/, if present."""
    if not DEFAULT_INPUT_DIR.exists():
        return None
    candidates = sorted(
        DEFAULT_INPUT_DIR.glob("*.ssrf"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    return candidates[0] if candidates else None


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Process a Subsurface (.ssrf) dive log for the Phillips Diving website."
    )
    parser.add_argument(
        "input_file",
        nargs="?",
        default=None,
        help="Path to Subsurface .ssrf file (default: latest *.ssrf file in context/)",
    )
    parser.add_argument(
        "--json-out",
        default=str(DEFAULT_JSON_OUT),
        help="Output path for JSON data file",
    )
    parser.add_argument(
        "--js-out",
        default=str(DEFAULT_JS_OUT),
        help="Output path for browser-ready JS data bundle",
    )
    args = parser.parse_args()

    input_path = Path(args.input_file) if args.input_file else find_default_input()
    if input_path is None:
        raise SystemExit(
            "Error: No .ssrf file found in context/. Pass a path explicitly:\n"
            "  python3 tools/process_divelog.py /path/to/divelog.ssrf"
        )
    if not input_path.exists():
        raise SystemExit(f"Error: Input file not found: {input_path}")

    data = parse_ssrf(input_path)

    json_out = Path(args.json_out)
    js_out = Path(args.js_out)
    json_out.parent.mkdir(parents=True, exist_ok=True)
    js_out.parent.mkdir(parents=True, exist_ok=True)

    json_text = json.dumps(data, indent=2)
    json_out.write_text(json_text + "\n", encoding="utf-8")

    # Compact JS assignment so the page works identically on GitHub Pages AND local file:// opens
    compact_json = json.dumps(data, separators=(",", ":"))
    js_out.write_text(
        "// Auto-generated by tools/process_divelog.py — do not edit by hand.\n"
        f"window.PHILLIPS_DIVE_DATA = {compact_json};\n",
        encoding="utf-8",
    )

    s = data["summary"]
    g = data["gasConsumption"]
    water_hours = defaultdict(float)
    day_hours = sum(d["dayMin"] for d in data["dives"]) / 60.0
    night_hours = sum(d["nightMin"] for d in data["dives"]) / 60.0
    for d in data["dives"]:
        water_hours[d["waterType"]] += d["durationMin"] / 60.0

    print(f"Processed: {input_path}")
    print(f"  Valid dives:     {s['totalDives']}")
    print(f"  Underwater time: {s['totalHours']} hrs ({s['totalMinutes']} min)")
    print(f"  Mapped sites:    {s['siteCount']} across {s['countryCount']} countries/territories")
    print(f"  Max depth:       {s['maxDepthM']} m ({s['maxDepthM'] * 3.28084:.1f} ft)")
    print(f"  Min water temp:  {s['minTempC']} °C ({s['minTempC'] * 9 / 5 + 32:.1f} °F)")
    print(
        f"  Fresh vs Salt:   {water_hours['freshwater']:.1f}h freshwater / "
        f"{water_hours['saltwater']:.1f}h saltwater"
        + (f" / {water_hours['unknown']:.1f}h unknown" if water_hours["unknown"] else "")
    )
    print(f"  Day vs Night:    {day_hours:.1f}h day (7am-7pm) / {night_hours:.1f}h night (7pm-7am)")
    print(
        f"  Gas consumed:    {g['totalCuft']:.1f} cuft total "
        f"(Air {g['categories']['air']['cuft']:.0f} / "
        f"Nitrox {g['categories']['nitrox']['cuft']:.0f} / "
        f"O2 {g['categories']['O2']['cuft']:.0f} / "
        f"Trimix {g['categories']['trimix']['cuft']:.0f})"
    )
    print(
        f"  Total Helium:    {g['totalHeliumCuft']:.1f} cuft "
        f"({g['measuredHeliumCuft']:.1f} measured + {g['estimatedHeliumCuft']:.1f} est.)"
    )
    wrecks = data["shipwrecks"]
    wreck_dives = sum(w["diveCount"] for w in wrecks)
    wreck_hours = sum(w["totalMinutes"] for w in wrecks) / 60.0
    print(f"  GL Shipwrecks:   {len(wrecks)} wrecks ({wreck_dives} dives, {wreck_hours:.1f} hrs)")
    print(f"Wrote {json_out} and {js_out}")


if __name__ == "__main__":
    main()
