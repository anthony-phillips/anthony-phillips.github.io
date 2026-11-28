/**
 * Phillips Diving LLC — "Where I've Been" Map & Dive Condition Visualizations
 * Consumes pre-processed Subsurface data from data/dive-stats.js (window.PHILLIPS_DIVE_DATA)
 * with fallback fetch to data/dive-stats.json.
 */
(() => {
  const M_TO_FT = 3.28084;
  const cToF = (c) => (c * 9) / 5 + 32;

  const state = {
    data: null,
    unit: "imperial", // "imperial" | "metric"
    metric: "hours",  // "hours" | "dives"
    siteFilter: "all",
    activeRegion: "all",
    map: null,
    markersById: new Map(),
    wreckCountsByPort: new Map(),
    allBounds: null,
    charts: {},
  };

  const REGION_VIEWS = {
    "great-lakes": { center: [42.6, -84.2], zoom: 6 },
    "florida-caribbean": { center: [20.5, -75.2], zoom: 5 },
    cenotes: { center: [20.34, -87.38], zoom: 11 },
  };

  const COLORS = {
    fresh: "#166a87",
    salt: "#c41e3a",
    day: "#e59a24",
    night: "#0b1f3a",
    grid: "rgba(15, 23, 42, 0.08)",
    tick: "#475569",
  };

  function formatDepth(meters) {
    if (meters == null) return "—";
    if (state.unit === "imperial") {
      return `${Math.round(meters * M_TO_FT)} ft`;
    }
    return `${meters.toFixed(1)} m`;
  }

  function formatTemp(celsius) {
    if (celsius == null) return "—";
    if (state.unit === "imperial") {
      return `${Math.round(cToF(celsius))}°F`;
    }
    return `${celsius.toFixed(1)}°C`;
  }

  function formatDateRange(firstDate, lastDate) {
    if (!firstDate) return "";
    const y1 = firstDate.slice(0, 4);
    const y2 = (lastDate || firstDate).slice(0, 4);
    return y1 === y2 ? y1 : `${y1} – ${y2}`;
  }

  function formatReadableDate(isoDate) {
    if (!isoDate) return "";
    const [y, m, d] = isoDate.split("-").map(Number);
    const dt = new Date(y, (m || 1) - 1, d || 1);
    return dt.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // =========================================================================
  // KPI Summary Strip
  // =========================================================================
  function renderKPIs() {
    const s = state.data.summary;
    const elHours = document.getElementById("kpi-hours");
    const elDives = document.getElementById("kpi-dives");
    const elSites = document.getElementById("kpi-sites");
    const elCountries = document.getElementById("kpi-countries");
    const elDepth = document.getElementById("kpi-depth");
    const elTemp = document.getElementById("kpi-temp");
    const elDirCount = document.getElementById("directory-count");
    const elFootnote = document.getElementById("log-footnote");

    if (elHours) elHours.textContent = `${s.totalHours.toFixed(1)} hrs`;
    if (elDives) elDives.textContent = `Across ${s.totalDives} logged dives`;
    if (elSites) elSites.textContent = `${s.siteCount} sites`;
    if (elCountries) elCountries.textContent = `${s.countryCount} countries & territories`;
    if (elDepth) elDepth.textContent = formatDepth(s.maxDepthM);
    if (elTemp) elTemp.textContent = formatTemp(s.minTempC);
    if (elDirCount) elDirCount.textContent = `${s.siteCount} sites`;

    if (elFootnote) {
      const g = state.data.gasConsumption;
      const sacNote = g
        ? ` Gas consumption uses actual tank pressure deltas where recorded and depth-integrated SAC (dive SAC or median ${g.medianSacCuftMin} cuft/min) across gas switches for un-transmitted cylinders.`
        : "";
      elFootnote.textContent =
        `Data processed from Subsurface dive log (${s.totalDives} valid dives from ` +
        `${formatReadableDate(s.firstDiveDate)} to ${formatReadableDate(s.lastDiveDate)}). ` +
        `Day vs. Night splits exact underwater minutes across the 7:00 AM and 7:00 PM boundaries.${sacNote}`;
    }
  }

  // =========================================================================
  // Interactive Leaflet Map
  // =========================================================================
  function buildPopupHtml(site) {
    const badgeClass = site.waterType === "saltwater" ? "popup-pill--salt" : "popup-pill--fresh";
    const waterLabel = site.waterType === "saltwater" ? "Saltwater" : "Freshwater";
    const tagsHtml = site.topTags && site.topTags.length
      ? `<div class="popup-tags">${site.topTags.map((t) => `<span>${escapeHtml(t)}</span>`).join("")}</div>`
      : "";
    const wreckCount = state.wreckCountsByPort.get(site.name) || 0;
    const wreckLinkHtml = wreckCount > 0
      ? `<a class="popup-link" href="shipwrecks.html?port=${encodeURIComponent(site.name)}#shipwreck-map">Explore ${wreckCount} ${wreckCount === 1 ? "wreck" : "wrecks"} from ${escapeHtml(site.name)} &rarr;</a>`
      : "";

    return `
      <div class="dive-popup">
        <div class="dive-popup__head">
          <h4>${escapeHtml(site.name)}</h4>
          <span class="popup-pill ${badgeClass}">${waterLabel}</span>
        </div>
        ${site.country ? `<div class="dive-popup__sub">${escapeHtml(site.country)} · ${formatDateRange(site.firstDate, site.lastDate)}</div>` : ""}
        ${site.description ? `<p class="dive-popup__desc">${escapeHtml(site.description)}</p>` : ""}
        <div class="dive-popup__stats">
          <div><strong>${site.diveCount}</strong><span>Dives</span></div>
          <div><strong>${(site.totalMinutes / 60).toFixed(1)}h</strong><span>Underwater</span></div>
          <div><strong>${formatDepth(site.maxDepthM)}</strong><span>Max Depth</span></div>
          <div><strong>${formatTemp(site.minTempC)}</strong><span>Min Temp</span></div>
        </div>
        ${tagsHtml}
        ${wreckLinkHtml}
      </div>
    `;
  }

  function initMap() {
    const mapEl = document.getElementById("dive-map");
    if (!mapEl) return;

    if (typeof window.L === "undefined") {
      mapEl.innerHTML =
        `<div class="map-fallback">Interactive map requires an internet connection to load Leaflet map tiles. All dive site stats are still browsable below.</div>`;
      return;
    }

    const map = L.map(mapEl, {
      scrollWheelZoom: false,
      zoomSnap: 0,
      zoomDelta: 0.5,
      worldCopyJump: true,
    });
    if (typeof window.enableSmoothWheelZoom === "function") {
      window.enableSmoothWheelZoom(map);
    }

    L.tileLayer(
      "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=cb1_5h75_1_4242eeac4cf009b4c3fb6d72",
      {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
        subdomains: "abcd",
        maxZoom: 20,
        keepBuffer: 4,
        updateWhenZooming: false,
      }
    ).addTo(map);

    const bounds = [];
    const maxMinutes = Math.max(...state.data.sites.map((s) => s.totalMinutes), 60);

    // Track which site popup was open BEFORE Leaflet's preclick auto-closes it
    let openSiteBeforeClick = null;
    map.on("preclick", () => {
      openSiteBeforeClick = null;
      state.markersById.forEach(({ marker, site }) => {
        if (marker.isPopupOpen()) {
          openSiteBeforeClick = site.id;
        }
      });
    });

    // Draw smaller markers last so small sites near big ones stay clickable
    const sitesSorted = [...state.data.sites].sort((a, b) => b.totalMinutes - a.totalMinutes);

    sitesSorted.forEach((site) => {
      const ratio = Math.sqrt(site.totalMinutes / maxMinutes);
      const radius = Math.round(7 + ratio * 15);
      const isSalt = site.waterType === "saltwater";

      const marker = L.circleMarker([site.lat, site.lng], {
        radius,
        color: "#ffffff",
        weight: 2,
        fillColor: isSalt ? COLORS.salt : COLORS.fresh,
        fillOpacity: 0.86,
      }).addTo(map);

      marker.bindTooltip(
        `<strong>${escapeHtml(site.name)}</strong> · ${(site.totalMinutes / 60).toFixed(1)} hrs (${site.diveCount} ${site.diveCount === 1 ? "dive" : "dives"})`,
        { direction: "top", offset: [0, -radius] }
      );
      marker.bindPopup(buildPopupHtml(site), {
        maxWidth: 290,
        autoPanPaddingTopLeft: L.point(24, 36),
        autoPanPaddingBottomRight: L.point(24, 24),
      });
      marker.off("click");
      marker.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        const wasOpen = openSiteBeforeClick === site.id || marker.isPopupOpen();
        openSiteBeforeClick = null;
        if (wasOpen) {
          marker.closePopup();
          focusRegion(state.activeRegion);
        } else {
          flyToSiteAndOpenPopup(site, marker);
        }
      });

      state.markersById.set(site.id, { marker, site });
      bounds.push([site.lat, site.lng]);
    });

    state.map = map;
    state.allBounds = bounds.length ? L.latLngBounds(bounds) : null;
    if (state.allBounds) {
      map.fitBounds(state.allBounds, { padding: [36, 36] });
    }
  }

  function refreshMapPopups() {
    state.markersById.forEach(({ marker, site }) => {
      marker.setPopupContent(buildPopupHtml(site));
    });
  }

  function flyToSiteAndOpenPopup(site, marker) {
    if (!state.map) return;
    const map = state.map;
    const targetZoom = Math.max(map.getZoom(), 10);
    const projected = map.project([site.lat, site.lng], targetZoom);
    const centerLatLng = map.unproject(L.point(projected.x, projected.y - 80), targetZoom);
    if (map.getZoom() === targetZoom && map.getCenter().distanceTo(centerLatLng) < 250) {
      marker.openPopup();
      return;
    }
    map.once("moveend", () => marker.openPopup());
    map.flyTo(centerLatLng, targetZoom, { duration: 0.7 });
  }

  function focusRegion(regionKey) {
    state.activeRegion = regionKey || "all";
    if (!state.map) return;
    if (state.activeRegion === "all" && state.allBounds) {
      state.map.flyToBounds(state.allBounds, { padding: [36, 36], duration: 0.8 });
      return;
    }
    const view = REGION_VIEWS[state.activeRegion];
    if (view) {
      state.map.flyTo(view.center, view.zoom, { duration: 0.8 });
    }
  }

  // =========================================================================
  // Site Directory
  // =========================================================================
  function renderSiteDirectory() {
    const container = document.getElementById("site-directory");
    if (!container) return;

    const sites = state.data.sites.filter((s) =>
      state.siteFilter === "all" ? true : s.waterType === state.siteFilter
    );

    container.innerHTML = sites
      .map((site) => {
        const isSalt = site.waterType === "saltwater";
        const badgeClass = isSalt ? "site-chip--salt" : "site-chip--fresh";
        const waterLabel = isSalt ? "Salt" : "Fresh";
        return `
          <button type="button" class="site-row" data-site-id="${escapeHtml(site.id)}">
            <div class="site-row__main">
              <div class="site-row__title">
                <span class="site-name">${escapeHtml(site.name)}</span>
                <span class="site-chip ${badgeClass}">${waterLabel}</span>
              </div>
              <span class="site-meta">${escapeHtml(site.country || "Great Lakes")} · ${formatDateRange(site.firstDate, site.lastDate)}</span>
            </div>
            <div class="site-row__metrics">
              <span><strong>${(site.totalMinutes / 60).toFixed(1)} hrs</strong><em>${site.diveCount} ${site.diveCount === 1 ? "dive" : "dives"}</em></span>
              <span><strong>${formatDepth(site.maxDepthM)}</strong><em>Max</em></span>
              <span><strong>${formatTemp(site.minTempC)}</strong><em>Min</em></span>
            </div>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".site-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-site-id");
        const entry = state.markersById.get(id);
        if (!entry || !state.map) return;

        const mapEl = document.getElementById("dive-map");
        if (mapEl) {
          mapEl.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        flyToSiteAndOpenPopup(entry.site, entry.marker);
      });
    });
  }

  // =========================================================================
  // Condition Charts (Chart.js)
  // =========================================================================
  function upsertChart(key, canvasId, config) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    if (typeof window.Chart === "undefined") {
      canvas.parentElement.innerHTML =
        `<div class="map-fallback">Charts require Chart.js from CDN.</div>`;
      return;
    }
    if (state.charts[key]) {
      state.charts[key].destroy();
    }
    state.charts[key] = new Chart(canvas, config);
  }

  function renderTemperatureChart() {
    const dives = state.data.dives;
    const isImp = state.unit === "imperial";
    const isHours = state.metric === "hours";

    const bins = isImp
      ? [
          { label: "< 40°F", min: -99, max: 40, color: "#0b3b75" },
          { label: "40–49°F", min: 40, max: 50, color: "#145d8f" },
          { label: "50–59°F", min: 50, max: 60, color: "#1f85a6" },
          { label: "60–69°F", min: 60, max: 70, color: "#2ea79b" },
          { label: "70–79°F", min: 70, max: 80, color: "#e59a24" },
          { label: "80°F+", min: 80, max: 999, color: "#c41e3a" },
        ]
      : [
          { label: "< 5°C", min: -99, max: 5, color: "#0b3b75" },
          { label: "5–9°C", min: 5, max: 10, color: "#145d8f" },
          { label: "10–14°C", min: 10, max: 15, color: "#1f85a6" },
          { label: "15–19°C", min: 15, max: 20, color: "#2ea79b" },
          { label: "20–24°C", min: 20, max: 25, color: "#e59a24" },
          { label: "25°C+", min: 25, max: 999, color: "#c41e3a" },
        ];

    const hoursArr = bins.map(() => 0);
    const countsArr = bins.map(() => 0);
    let coldMinutes = 0;
    let totalMinutes = 0;

    dives.forEach((d) => {
      if (d.minTempC == null) return;
      const val = isImp ? cToF(d.minTempC) : d.minTempC;
      totalMinutes += d.durationMin;
      if (d.minTempC < 10) coldMinutes += d.durationMin;

      const idx = bins.findIndex((b) => val >= b.min && val < b.max);
      if (idx !== -1) {
        hoursArr[idx] += d.durationMin / 60;
        countsArr[idx] += 1;
      }
    });

    const coldPct = totalMinutes ? Math.round((coldMinutes / totalMinutes) * 100) : 0;
    const coldThresh = isImp ? "50°F" : "10°C";
    const insightEl = document.getElementById("temp-insight");
    if (insightEl) {
      insightEl.textContent = `${coldPct}% of underwater time (${(coldMinutes / 60).toFixed(1)} hrs) was logged in cold water under ${coldThresh}.`;
    }

    const values = isHours ? hoursArr.map((h) => Number(h.toFixed(1))) : countsArr;

    upsertChart("temp", "chart-temp", {
      type: "bar",
      data: {
        labels: bins.map((b) => b.label),
        datasets: [
          {
            label: isHours ? "Underwater Hours" : "Dives",
            data: values,
            backgroundColor: bins.map((b) => b.color),
            borderRadius: 6,
            maxBarThickness: 46,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                return `${hoursArr[i].toFixed(1)} hrs (${countsArr[i]} dives)`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: COLORS.tick, font: { family: "Plus Jakarta Sans", weight: "600", size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: COLORS.grid },
            ticks: { color: COLORS.tick },
            title: {
              display: true,
              text: isHours ? "Hours Underwater" : "Number of Dives",
              color: COLORS.tick,
              font: { family: "Inter", size: 11, weight: "600" },
            },
          },
        },
      },
    });
  }

  function renderDepthChart() {
    const dives = state.data.dives;
    const isImp = state.unit === "imperial";
    const isHours = state.metric === "hours";

    const bins = isImp
      ? [
          { label: "0–29 ft", min: 0, max: 30, color: "#4db6c7" },
          { label: "30–59 ft", min: 30, max: 60, color: "#1f85a6" },
          { label: "60–99 ft", min: 60, max: 100, color: "#166a87" },
          { label: "100–129 ft", min: 100, max: 130, color: "#123f6e" },
          { label: "130–159 ft", min: 130, max: 160, color: "#0b1f3a" },
          { label: "160+ ft", min: 160, max: 9999, color: "#c41e3a" },
        ]
      : [
          { label: "0–9 m", min: 0, max: 10, color: "#4db6c7" },
          { label: "10–19 m", min: 10, max: 20, color: "#1f85a6" },
          { label: "20–29 m", min: 20, max: 30, color: "#166a87" },
          { label: "30–39 m", min: 30, max: 40, color: "#123f6e" },
          { label: "40–49 m", min: 40, max: 50, color: "#0b1f3a" },
          { label: "50+ m", min: 50, max: 9999, color: "#c41e3a" },
        ];

    const hoursArr = bins.map(() => 0);
    const countsArr = bins.map(() => 0);
    let techMinutes = 0;
    let techCount = 0;

    dives.forEach((d) => {
      if (d.maxDepthM == null) return;
      const val = isImp ? d.maxDepthM * M_TO_FT : d.maxDepthM;
      if (d.maxDepthM >= 39.624) {
        techMinutes += d.durationMin;
        techCount += 1;
      }

      const idx = bins.findIndex((b) => val >= b.min && val < b.max);
      if (idx !== -1) {
        hoursArr[idx] += d.durationMin / 60;
        countsArr[idx] += 1;
      }
    });

    const techThresh = isImp ? "130 ft" : "40 m";
    const insightEl = document.getElementById("depth-insight");
    if (insightEl) {
      insightEl.textContent = `${(techMinutes / 60).toFixed(1)} hrs across ${techCount} technical dives deeper than ${techThresh} (max ${formatDepth(state.data.summary.maxDepthM)}).`;
    }

    const values = isHours ? hoursArr.map((h) => Number(h.toFixed(1))) : countsArr;

    upsertChart("depth", "chart-depth", {
      type: "bar",
      data: {
        labels: bins.map((b) => b.label),
        datasets: [
          {
            label: isHours ? "Underwater Hours" : "Dives",
            data: values,
            backgroundColor: bins.map((b) => b.color),
            borderRadius: 6,
            maxBarThickness: 46,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                return `${hoursArr[i].toFixed(1)} hrs (${countsArr[i]} dives)`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: COLORS.tick, font: { family: "Plus Jakarta Sans", weight: "600", size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: COLORS.grid },
            ticks: { color: COLORS.tick },
            title: {
              display: true,
              text: isHours ? "Hours Underwater" : "Number of Dives",
              color: COLORS.tick,
              font: { family: "Inter", size: 11, weight: "600" },
            },
          },
        },
      },
    });
  }

  function renderWaterTypeChart() {
    const dives = state.data.dives;
    const isHours = state.metric === "hours";

    let freshMin = 0, saltMin = 0;
    let freshCnt = 0, saltCnt = 0;

    dives.forEach((d) => {
      if (d.waterType === "saltwater") {
        saltMin += d.durationMin;
        saltCnt += 1;
      } else {
        freshMin += d.durationMin;
        freshCnt += 1;
      }
    });

    const freshHrs = freshMin / 60;
    const saltHrs = saltMin / 60;
    const totalVal = isHours ? freshHrs + saltHrs : freshCnt + saltCnt;
    const freshPct = totalVal ? ((isHours ? freshHrs : freshCnt) / totalVal) * 100 : 0;
    const saltPct = totalVal ? ((isHours ? saltHrs : saltCnt) / totalVal) * 100 : 0;

    const insightEl = document.getElementById("water-insight");
    if (insightEl) {
      insightEl.textContent = `${freshPct.toFixed(1)}% of underwater time is spent in freshwater lakes, quarries, mines, and cenotes.`;
    }

    const breakdownEl = document.getElementById("water-breakdown");
    if (breakdownEl) {
      breakdownEl.innerHTML = `
        <div class="donut-stat">
          <span class="donut-swatch" style="background:${COLORS.fresh}"></span>
          <div>
            <strong>Freshwater</strong>
            <div class="donut-numbers">${freshHrs.toFixed(1)} hrs · ${freshCnt} dives</div>
          </div>
          <span class="donut-pct">${freshPct.toFixed(1)}%</span>
        </div>
        <div class="donut-stat">
          <span class="donut-swatch" style="background:${COLORS.salt}"></span>
          <div>
            <strong>Saltwater</strong>
            <div class="donut-numbers">${saltHrs.toFixed(1)} hrs · ${saltCnt} dives</div>
          </div>
          <span class="donut-pct">${saltPct.toFixed(1)}%</span>
        </div>
      `;
    }

    upsertChart("water", "chart-water", {
      type: "doughnut",
      data: {
        labels: ["Freshwater", "Saltwater"],
        datasets: [
          {
            data: isHours
              ? [Number(freshHrs.toFixed(1)), Number(saltHrs.toFixed(1))]
              : [freshCnt, saltCnt],
            backgroundColor: [COLORS.fresh, COLORS.salt],
            borderColor: "#ffffff",
            borderWidth: 3,
            hoverOffset: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "64%",
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                return i === 0
                  ? `Freshwater: ${freshHrs.toFixed(1)} hrs (${freshCnt} dives)`
                  : `Saltwater: ${saltHrs.toFixed(1)} hrs (${saltCnt} dives)`;
              },
            },
          },
        },
      },
    });
  }

  function renderDayNightChart() {
    const dives = state.data.dives;
    const isHours = state.metric === "hours";

    let dayMin = 0, nightMin = 0;
    let dayCnt = 0, nightCnt = 0;

    dives.forEach((d) => {
      dayMin += d.dayMin || 0;
      nightMin += d.nightMin || 0;
      if ((d.nightMin || 0) >= (d.dayMin || 0)) {
        nightCnt += 1;
      } else {
        dayCnt += 1;
      }
    });

    const dayHrs = dayMin / 60;
    const nightHrs = nightMin / 60;
    const totalVal = isHours ? dayHrs + nightHrs : dayCnt + nightCnt;
    const dayPct = totalVal ? ((isHours ? dayHrs : dayCnt) / totalVal) * 100 : 0;
    const nightPct = totalVal ? ((isHours ? nightHrs : nightCnt) / totalVal) * 100 : 0;

    const insightEl = document.getElementById("daynight-insight");
    if (insightEl) {
      insightEl.textContent = `${nightHrs.toFixed(1)} hrs (${nightPct.toFixed(1)}%) of underwater time logged at night.`;
    }

    const breakdownEl = document.getElementById("daynight-breakdown");
    if (breakdownEl) {
      breakdownEl.innerHTML = `
        <div class="donut-stat">
          <span class="donut-swatch" style="background:${COLORS.day}"></span>
          <div>
            <strong>Day</strong>
            <div class="donut-numbers">${dayHrs.toFixed(1)} hrs · ${dayCnt} dives</div>
          </div>
          <span class="donut-pct">${dayPct.toFixed(1)}%</span>
        </div>
        <div class="donut-stat">
          <span class="donut-swatch" style="background:${COLORS.night}"></span>
          <div>
            <strong>Night</strong>
            <div class="donut-numbers">${nightHrs.toFixed(1)} hrs · ${nightCnt} dives</div>
          </div>
          <span class="donut-pct">${nightPct.toFixed(1)}%</span>
        </div>
      `;
    }

    upsertChart("daynight", "chart-daynight", {
      type: "doughnut",
      data: {
        labels: ["Day", "Night"],
        datasets: [
          {
            data: isHours
              ? [Number(dayHrs.toFixed(1)), Number(nightHrs.toFixed(1))]
              : [dayCnt, nightCnt],
            backgroundColor: [COLORS.day, COLORS.night],
            borderColor: "#ffffff",
            borderWidth: 3,
            hoverOffset: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "64%",
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                return i === 0
                  ? `Day: ${dayHrs.toFixed(1)} hrs (${dayCnt} dives)`
                  : `Night: ${nightHrs.toFixed(1)} hrs (${nightCnt} dives)`;
              },
            },
          },
        },
      },
    });
  }

  function renderYearChart() {
    const dives = state.data.dives;
    const isHours = state.metric === "hours";
    const years = Array.from(new Set(dives.map((d) => d.date.slice(0, 4)).filter(Boolean))).sort();

    const freshByYear = years.map(() => ({ min: 0, cnt: 0 }));
    const saltByYear = years.map(() => ({ min: 0, cnt: 0 }));

    dives.forEach((d) => {
      const idx = years.indexOf(d.date.slice(0, 4));
      if (idx === -1) return;
      if (d.waterType === "saltwater") {
        saltByYear[idx].min += d.durationMin;
        saltByYear[idx].cnt += 1;
      } else {
        freshByYear[idx].min += d.durationMin;
        freshByYear[idx].cnt += 1;
      }
    });

    upsertChart("year", "chart-year", {
      type: "bar",
      data: {
        labels: years,
        datasets: [
          {
            label: "Freshwater",
            data: freshByYear.map((v) => (isHours ? Number((v.min / 60).toFixed(1)) : v.cnt)),
            backgroundColor: COLORS.fresh,
            borderRadius: 5,
            maxBarThickness: 54,
          },
          {
            label: "Saltwater",
            data: saltByYear.map((v) => (isHours ? Number((v.min / 60).toFixed(1)) : v.cnt)),
            backgroundColor: COLORS.salt,
            borderRadius: 5,
            maxBarThickness: 54,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: "top",
            align: "end",
            labels: {
              boxWidth: 12,
              boxHeight: 12,
              usePointStyle: true,
              pointStyle: "circle",
              color: COLORS.tick,
              font: { family: "Plus Jakarta Sans", weight: "600", size: 12 },
            },
          },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                const bucket = ctx.datasetIndex === 0 ? freshByYear[i] : saltByYear[i];
                return `${ctx.dataset.label}: ${(bucket.min / 60).toFixed(1)} hrs (${bucket.cnt} dives)`;
              },
            },
          },
        },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            ticks: { color: COLORS.tick, font: { family: "Plus Jakarta Sans", weight: "700", size: 12 } },
          },
          y: {
            stacked: true,
            beginAtZero: true,
            grid: { color: COLORS.grid },
            ticks: { color: COLORS.tick },
            title: {
              display: true,
              text: isHours ? "Hours Underwater" : "Number of Dives",
              color: COLORS.tick,
              font: { family: "Inter", size: 11, weight: "600" },
            },
          },
        },
      },
    });
  }

  function renderDurationChart() {
    const dives = state.data.dives;
    const isHours = state.metric === "hours";

    const bins = [
      { label: "20–29 min", min: 20, max: 30, color: "#4db6c7" },
      { label: "30–44 min", min: 30, max: 45, color: "#1f85a6" },
      { label: "45–59 min", min: 45, max: 60, color: "#166a87" },
      { label: "60–74 min", min: 60, max: 75, color: "#123f6e" },
      { label: "75–89 min", min: 75, max: 90, color: "#0b1f3a" },
      { label: "90+ min", min: 90, max: 9999, color: "#c41e3a" },
    ];

    const hoursArr = bins.map(() => 0);
    const countsArr = bins.map(() => 0);
    let maxDurMin = 0;

    dives.forEach((d) => {
      if (d.durationMin < 20) return;
      if (d.durationMin > maxDurMin) maxDurMin = d.durationMin;

      const idx = bins.findIndex((b) => d.durationMin >= b.min && d.durationMin < b.max);
      if (idx !== -1) {
        hoursArr[idx] += d.durationMin / 60;
        countsArr[idx] += 1;
      }
    });

    const insightEl = document.getElementById("duration-insight");
    if (insightEl) {
      insightEl.textContent = `Longest logged dive: ${Math.round(maxDurMin)} min.`;
    }

    const values = isHours ? hoursArr.map((h) => Number(h.toFixed(1))) : countsArr;

    upsertChart("duration", "chart-duration", {
      type: "bar",
      data: {
        labels: bins.map((b) => b.label),
        datasets: [
          {
            label: isHours ? "Underwater Hours" : "Dives",
            data: values,
            backgroundColor: bins.map((b) => b.color),
            borderRadius: 6,
            maxBarThickness: 46,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const i = ctx.dataIndex;
                return `${hoursArr[i].toFixed(1)} hrs (${countsArr[i]} dives)`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: COLORS.tick, font: { family: "Plus Jakarta Sans", weight: "600", size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: COLORS.grid },
            ticks: { color: COLORS.tick },
            title: {
              display: true,
              text: isHours ? "Hours Underwater" : "Number of Dives",
              color: COLORS.tick,
              font: { family: "Inter", size: 11, weight: "600" },
            },
          },
        },
      },
    });
  }

  function renderGasChart() {
    const gas = state.data.gasConsumption;
    if (!gas || !gas.categories) return;

    const isImp = state.unit === "imperial";
    const entries = [
      { key: "air", label: "Air", color: "#166a87", stats: gas.categories.air },
      { key: "nitrox", label: "Nitrox", color: "#2ea79b", stats: gas.categories.nitrox },
      { key: "O2", label: "100% O2", color: "#e59a24", stats: gas.categories.O2 },
      { key: "trimix", label: "Trimix", color: "#c41e3a", stats: gas.categories.trimix },
    ];

    const totalVol = isImp ? gas.totalCuft : gas.totalLiters;
    const unitLabel = isImp ? "cuft" : "L";

    const insightEl = document.getElementById("gas-insight");
    if (insightEl) {
      insightEl.textContent = `${Math.round(totalVol).toLocaleString("en-US")} ${unitLabel} total across Air, Nitrox, 100% O2, and Trimix.`;
    }

    const heValEl = document.getElementById("helium-value");
    const heDetailEl = document.getElementById("helium-detail");
    if (heValEl) {
      heValEl.textContent = `${Math.round(gas.totalHeliumCuft).toLocaleString("en-US")} cuft`;
    }
    if (heDetailEl) {
      const trimixDives = gas.categories.trimix ? gas.categories.trimix.dives : 0;
      heDetailEl.textContent = isImp
        ? `${gas.totalHeliumCuft.toFixed(1)} cuft across ${trimixDives} trimix dives`
        : `${gas.totalHeliumCuft.toFixed(1)} cuft (${Math.round(gas.totalHeliumLiters).toLocaleString("en-US")} L) across ${trimixDives} trimix dives`;
    }

    const breakdownEl = document.getElementById("gas-breakdown");
    if (breakdownEl) {
      breakdownEl.innerHTML = entries
        .map((e) => {
          const vol = isImp ? e.stats.cuft : e.stats.liters;
          const pct = totalVol ? (vol / totalVol) * 100 : 0;
          return `
            <div class="donut-stat donut-stat--compact">
              <span class="donut-swatch" style="background:${e.color}"></span>
              <div>
                <strong>${e.label}</strong>
                <div class="donut-numbers">${Math.round(vol).toLocaleString("en-US")} ${unitLabel} · ${e.stats.dives} dives</div>
              </div>
              <span class="donut-pct">${pct.toFixed(1)}%</span>
            </div>
          `;
        })
        .join("");
    }

    upsertChart("gas", "chart-gas", {
      type: "doughnut",
      data: {
        labels: entries.map((e) => e.label),
        datasets: [
          {
            data: entries.map((e) => (isImp ? e.stats.cuft : e.stats.liters)),
            backgroundColor: entries.map((e) => e.color),
            borderColor: "#ffffff",
            borderWidth: 3,
            hoverOffset: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "62%",
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: (ctx) => {
                const e = entries[ctx.dataIndex];
                const vol = isImp ? e.stats.cuft : e.stats.liters;
                const pct = totalVol ? ((vol / totalVol) * 100).toFixed(1) : "0.0";
                return `${e.label}: ${Math.round(vol).toLocaleString("en-US")} ${unitLabel} (${pct}%) · ${e.stats.hours} hrs`;
              },
            },
          },
        },
      },
    });
  }

  function renderAllCharts() {
    renderTemperatureChart();
    renderDepthChart();
    renderDurationChart();
    renderGasChart();
    renderWaterTypeChart();
    renderDayNightChart();
    renderYearChart();
  }

  // =========================================================================
  // Event Binding & Bootstrapping
  // =========================================================================
  function bindControls() {
    document.querySelectorAll("[data-unit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-unit");
        if (next === state.unit) return;
        state.unit = next;
        document.querySelectorAll("[data-unit]").forEach((b) => {
          const active = b.getAttribute("data-unit") === next;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderKPIs();
        refreshMapPopups();
        renderSiteDirectory();
        renderTemperatureChart();
        renderDepthChart();
        renderGasChart();
      });
    });

    document.querySelectorAll("[data-metric]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-metric");
        if (next === state.metric) return;
        state.metric = next;
        document.querySelectorAll("[data-metric]").forEach((b) => {
          const active = b.getAttribute("data-metric") === next;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderAllCharts();
      });
    });

    document.querySelectorAll("[data-region]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-region]").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        focusRegion(btn.getAttribute("data-region"));
      });
    });

    document.querySelectorAll("[data-site-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.siteFilter = btn.getAttribute("data-site-filter");
        document.querySelectorAll("[data-site-filter]").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        renderSiteDirectory();
      });
    });
  }

  async function loadData() {
    if (window.PHILLIPS_DIVE_DATA) {
      return window.PHILLIPS_DIVE_DATA;
    }
    const resp = await fetch("data/dive-stats.json");
    if (!resp.ok) throw new Error("Failed to load dive-stats.json");
    return resp.json();
  }

  document.addEventListener("DOMContentLoaded", async () => {
    try {
      state.data = await loadData();
    } catch (err) {
      console.error(err);
      const mapEl = document.getElementById("dive-map");
      if (mapEl) {
        mapEl.innerHTML = `<div class="map-fallback">Unable to load dive log data. Run <code>python3 tools/process_divelog.py</code> to generate it.</div>`;
      }
      return;
    }

    (state.data.shipwrecks || []).forEach((w) => {
      if (w.port) {
        state.wreckCountsByPort.set(w.port, (state.wreckCountsByPort.get(w.port) || 0) + 1);
      }
    });

    bindControls();
    renderKPIs();
    initMap();
    renderSiteDirectory();
    renderAllCharts();
  });
})();
