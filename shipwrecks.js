/**
 * Phillips Diving LLC — Great Lakes Shipwrecks Interactive Map & Logbook
 * Split-screen Option B map (ports + offshore wreck pins) synced with cards/table,
 * optional Pattern B images, vessel historical specs, and 3dshipwrecks.org links.
 */
(() => {
  const M_TO_FT = 3.28084;
  const FT_TO_M = 0.3048;
  const TECH_DEPTH_M = 39.624; // 130 ft
  const cToF = (c) => (c * 9) / 5 + 32;

  const state = {
    data: null,
    portsByName: new Map(),
    unit: "imperial", // "imperial" | "metric"
    view: "cards",    // "cards" | "table"
    port: "all",
    sort: "dives",
    search: "",
    mapExpanded: false,
    selectedWreck: null,
    hoveredWreck: null,
    map: null,
    portMarkers: new Map(),
    wreckMarkers: new Map(),
    spokesLayer: null,
    allBounds: null,
  };

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatDepth(meters) {
    if (meters == null) return "—";
    return state.unit === "imperial"
      ? `${Math.round(meters * M_TO_FT)} ft`
      : `${meters.toFixed(1)} m`;
  }

  function formatLength(feet) {
    if (feet == null) return null;
    return state.unit === "imperial"
      ? `${Math.round(feet)} ft`
      : `${Math.round(feet * FT_TO_M)} m`;
  }

  function formatTemp(celsius) {
    if (celsius == null) return "—";
    return state.unit === "imperial"
      ? `${Math.round(cToF(celsius))}°F`
      : `${celsius.toFixed(1)}°C`;
  }

  function formatDuration(minutes) {
    if (minutes < 60) {
      return `${Math.round(minutes)} min`;
    }
    const hrs = Math.floor(minutes / 60);
    const mins = Math.round(minutes % 60);
    if (mins === 60) return `${hrs + 1}h 0m`;
    return `${hrs}h ${mins}m`;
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

  function getPortCountryCode(portName) {
    const site = state.portsByName.get(portName);
    const raw = (site && site.country ? site.country : "").trim().toLowerCase();
    if (raw === "canada") return "CAN";
    if (raw === "usa" || raw === "united states") return "USA";
    return site && site.country ? site.country : "";
  }

  function formatPortWithCountry(portName) {
    if (!portName) return "";
    const code = getPortCountryCode(portName);
    return code ? `${portName}, ${code}` : portName;
  }

  function formatVesselFacts(w) {
    const parts = [];
    if (w.vesselType) parts.push(w.vesselType);
    const len = formatLength(w.lengthFt);
    if (len) parts.push(len);
    if (w.sunkLabel) parts.push(`Sunk ${w.sunkLabel}`);
    return parts.join(" · ");
  }

  function getWreckCoords(wreck) {
    if (Array.isArray(wreck.coords) && wreck.coords.length >= 2) {
      return wreck.coords;
    }
    const portSite = state.portsByName.get(wreck.port);
    return portSite ? [portSite.lat, portSite.lng] : null;
  }

  // =========================================================================
  // KPIs & Port Filter Bar
  // =========================================================================
  function renderKPIs() {
    const wrecks = state.data.shipwrecks || [];
    const totalDives = wrecks.reduce((acc, w) => acc + w.diveCount, 0);
    const totalMinutes = wrecks.reduce((acc, w) => acc + w.totalMinutes, 0);
    const temps = wrecks.map((w) => w.minTempC).filter((t) => t != null);
    const coldestC = temps.length ? Math.min(...temps) : null;

    const elCount = document.getElementById("wreck-kpi-count");
    const elDives = document.getElementById("wreck-kpi-dives");
    const elTime = document.getElementById("wreck-kpi-time");
    const elColdest = document.getElementById("wreck-kpi-coldest");
    const elFootnote = document.getElementById("wreck-footnote");

    if (elCount) elCount.textContent = `${wrecks.length} wrecks`;
    if (elDives) elDives.textContent = `${totalDives} dives`;
    if (elTime) elTime.textContent = `${(totalMinutes / 60).toFixed(1)} hrs`;
    if (elColdest) elColdest.textContent = formatTemp(coldestC);

    if (elFootnote && state.data.summary) {
      const s = state.data.summary;
      elFootnote.textContent =
        `Compiled from dive tags on Great Lakes sites in my Subsurface dive log ` +
        `(updated through ${formatReadableDate(s.lastDiveDate)}). Map markers represent approximate offshore areas.`;
    }
  }

  function renderPortFilters() {
    const container = document.getElementById("port-filters");
    if (!container) return;

    const wrecks = state.data.shipwrecks || [];
    const counts = new Map();
    wrecks.forEach((w) => {
      if (w.port) counts.set(w.port, (counts.get(w.port) || 0) + 1);
    });

    const ports = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    container.innerHTML =
      `<span class="port-bar__label">Port:</span>` +
      `<button type="button" class="pill-btn${state.port === "all" ? " is-active" : ""}" data-port="all">All Ports (${wrecks.length})</button>` +
      ports
        .map(
          ([port, cnt]) =>
            `<button type="button" class="pill-btn${state.port === port ? " is-active" : ""}" data-port="${escapeHtml(port)}">${escapeHtml(formatPortWithCountry(port))} (${cnt})</button>`
        )
        .join("");

    container.querySelectorAll("[data-port]").forEach((btn) => {
      btn.addEventListener("click", () => selectPort(btn.getAttribute("data-port")));
    });
  }

  function selectPort(portName) {
    state.port = portName === state.port && portName !== "all" ? "all" : portName;
    state.selectedWreck = null;
    state.hoveredWreck = null;
    if (state.map) state.map.closePopup();
    renderPortFilters();
    renderWrecks();
    updateMapVisuals(true);
  }

  // =========================================================================
  // Filtering & Sorting
  // =========================================================================
  function getFilteredAndSortedWrecks() {
    const q = state.search.trim().toLowerCase();
    const list = (state.data.shipwrecks || []).filter((w) => {
      if (state.port !== "all" && w.port !== state.port) return false;
      if (!q) return true;
      const countryCode = getPortCountryCode(w.port);
      const portSite = state.portsByName.get(w.port);
      return (
        w.name.toLowerCase().includes(q) ||
        (w.port && w.port.toLowerCase().includes(q)) ||
        (w.lake && w.lake.toLowerCase().includes(q)) ||
        (countryCode && countryCode.toLowerCase().includes(q)) ||
        (portSite && portSite.country && portSite.country.toLowerCase().includes(q)) ||
        (w.vesselType && w.vesselType.toLowerCase().includes(q)) ||
        (w.sunkLabel && w.sunkLabel.toLowerCase().includes(q))
      );
    });

    list.sort((a, b) => {
      switch (state.sort) {
        case "time":
          return b.totalMinutes - a.totalMinutes || b.diveCount - a.diveCount;
        case "temp":
          return (a.minTempC ?? 999) - (b.minTempC ?? 999) || b.diveCount - a.diveCount;
        case "depth":
          return (b.maxDepthM ?? -1) - (a.maxDepthM ?? -1) || b.diveCount - a.diveCount;
        case "length":
          return (b.lengthFt ?? -1) - (a.lengthFt ?? -1) || b.diveCount - a.diveCount;
        case "oldest":
          return (a.sunkDate || "9999").localeCompare(b.sunkDate || "9999") || a.name.localeCompare(b.name);
        case "recent":
          return (b.lastDate || "").localeCompare(a.lastDate || "") || b.diveCount - a.diveCount;
        case "name":
          return a.name.localeCompare(b.name);
        case "dives":
        default:
          return b.diveCount - a.diveCount || b.totalMinutes - a.totalMinutes || a.name.localeCompare(b.name);
      }
    });

    return list;
  }

  function flyToWreckAndOpenPopup(entry) {
    if (!entry || !state.map) return;
    const coords = getWreckCoords(entry.wreck);
    if (!coords) return;

    const map = state.map;
    const targetZoom = Math.max(map.getZoom(), 10);
    // Shift map center slightly north so the pin sits lower and the full popup
    // (including banner image when present) is centered cleanly inside the map.
    const mapHeight = map.getSize().y || 460;
    const offsetPx = entry.wreck.image
      ? Math.min(145, Math.round(mapHeight * 0.3))
      : Math.min(85, Math.round(mapHeight * 0.18));
    const projected = map.project(coords, targetZoom);
    const centerLatLng = map.unproject(L.point(projected.x, projected.y - offsetPx), targetZoom);
    const targetName = entry.wreck.name;

    const openIfSelected = () => {
      if (state.selectedWreck === targetName) {
        entry.marker.openPopup();
      }
    };

    const alreadyClose =
      map.getZoom() === targetZoom && map.getCenter().distanceTo(centerLatLng) < 250;
    if (alreadyClose) {
      openIfSelected();
      return;
    }

    map.once("moveend", openIfSelected);
    map.flyTo(centerLatLng, targetZoom, { duration: 0.65 });
  }

  // =========================================================================
  // Interactive Leaflet Map (Option B: Ports + Offshore Wrecks)
  // =========================================================================
  function buildWreckPopup(w) {
    const isTech = w.maxDepthM != null && w.maxDepthM >= TECH_DEPTH_M;
    const facts = formatVesselFacts(w);
    const thumbHtml = w.image
      ? `<div class="popup-thumb"><img src="${escapeHtml(w.image)}" alt="${escapeHtml(w.name)}"></div>`
      : "";
    const linkHtml = w.learnMoreUrl
      ? `<a class="popup-link" href="${escapeHtml(w.learnMoreUrl)}" target="_blank" rel="noopener noreferrer">View 3D Model on 3DShipwrecks ↗</a>`
      : "";

    return `
      <div class="dive-popup">
        ${thumbHtml}
        <div class="dive-popup__head">
          <h4>${escapeHtml(w.name)}</h4>
          <span class="popup-pill ${isTech ? "popup-pill--salt" : "popup-pill--fresh"}">${isTech ? "Tech" : "Sport"}</span>
        </div>
        <div class="dive-popup__sub">${escapeHtml(formatPortWithCountry(w.port))} · ${escapeHtml(w.lake)}</div>
        ${facts ? `<div class="dive-popup__facts">${escapeHtml(facts)}</div>` : ""}
        <div class="dive-popup__stats">
          <div><strong>${w.diveCount}</strong><span>Dives</span></div>
          <div><strong>${formatDuration(w.totalMinutes)}</strong><span>Time</span></div>
          <div><strong>${formatDepth(w.maxDepthM)}</strong><span>Max Depth</span></div>
          <div><strong>${formatTemp(w.minTempC)}</strong><span>Min Temp</span></div>
        </div>
        ${linkHtml}
      </div>
    `;
  }

  function initMap() {
    const mapEl = document.getElementById("wreck-map");
    if (!mapEl) return;

    if (typeof window.L === "undefined") {
      mapEl.innerHTML =
        `<div class="map-fallback">Interactive map requires an internet connection to load Leaflet tiles. All shipwreck stats remain browsable alongside.</div>`;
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

    state.spokesLayer = L.layerGroup().addTo(map);
    const boundsPts = [];

    // Track which wreck popup was open BEFORE Leaflet's preclick auto-closes it
    let openWreckBeforeClick = null;
    map.on("preclick", () => {
      openWreckBeforeClick = null;
      state.wreckMarkers.forEach(({ marker, wreck }) => {
        if (marker.isPopupOpen()) {
          openWreckBeforeClick = wreck.name;
        }
      });
    });

    // 1. Offshore Wreck Pins
    (state.data.shipwrecks || []).forEach((w) => {
      const coords = getWreckCoords(w);
      if (!coords) return;
      const isTech = w.maxDepthM != null && w.maxDepthM >= TECH_DEPTH_M;
      const radius = Math.min(12, Math.max(6, 5 + Math.sqrt(w.diveCount) * 1.8));

      const marker = L.circleMarker(coords, {
        radius,
        color: "#ffffff",
        weight: 2,
        fillColor: isTech ? "#c41e3a" : "#166a87",
        fillOpacity: 0.9,
      }).addTo(map);

      marker.bindTooltip(
        `<strong>${escapeHtml(w.name)}</strong> · ${w.diveCount} ${w.diveCount === 1 ? "dive" : "dives"} · ${formatDepth(w.maxDepthM)}`,
        { direction: "top", offset: [0, -radius] }
      );
      marker.bindPopup(buildWreckPopup(w), {
        maxWidth: 290,
        autoPanPaddingTopLeft: L.point(24, 58),
        autoPanPaddingBottomRight: L.point(24, 24),
      });
      marker.off("click");
      marker.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        const wasAlreadySelected = openWreckBeforeClick === w.name || state.selectedWreck === w.name;
        openWreckBeforeClick = null;
        if (wasAlreadySelected) {
          marker.closePopup();
          selectWreckCard(null);
          updateMapVisuals(true);
        } else {
          selectWreckCard(w.name);
          flyToWreckAndOpenPopup(state.wreckMarkers.get(w.name));
        }
      });
      marker.on("popupclose", () => {
        if (state.selectedWreck === w.name) {
          selectWreckCard(null);
        }
      });

      state.wreckMarkers.set(w.name, { marker, wreck: w, baseRadius: radius, isTech });
      boundsPts.push(coords);
    });

    // 2. Port Anchor Markers
    const wrecksByPort = new Map();
    (state.data.shipwrecks || []).forEach((w) => {
      if (!w.port) return;
      if (!wrecksByPort.has(w.port)) wrecksByPort.set(w.port, []);
      wrecksByPort.get(w.port).push(w);
    });

    wrecksByPort.forEach((portWrecks, portName) => {
      const site = state.portsByName.get(portName);
      if (!site) return;

      const anchorIcon = L.divIcon({
        className: "",
        html: `<div class="port-marker" data-port-pin="${escapeHtml(portName)}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="5" r="3"></circle>
            <line x1="12" y1="22" x2="12" y2="8"></line>
            <path d="M5 12H2a10 10 0 0 0 20 0h-3"></path>
          </svg>
        </div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });

      const marker = L.marker([site.lat, site.lng], { icon: anchorIcon, zIndexOffset: 500 }).addTo(map);
      marker.bindTooltip(
        `<strong>${escapeHtml(formatPortWithCountry(portName))}</strong> · ${portWrecks.length} ${portWrecks.length === 1 ? "wreck" : "wrecks"} (click to filter)`,
        { direction: "top", offset: [0, -14] }
      );
      marker.on("click", () => selectPort(portName));

      state.portMarkers.set(portName, { marker, site, wrecks: portWrecks });
      boundsPts.push([site.lat, site.lng]);
    });

    state.map = map;
    state.allBounds = boundsPts.length ? L.latLngBounds(boundsPts) : null;
    if (state.allBounds) {
      map.fitBounds(state.allBounds, { padding: [32, 32] });
    }
  }

  function updateMapVisuals(shouldZoom = false) {
    if (!state.map) return;

    const visibleSet = new Set(getFilteredAndSortedWrecks().map((w) => w.name));
    state.spokesLayer.clearLayers();

    state.portMarkers.forEach(({ marker }, portName) => {
      const el = marker.getElement();
      if (!el) return;
      const badge = el.querySelector(".port-marker");
      if (badge) {
        badge.classList.toggle("is-selected", state.port === portName);
      }
    });

    const focusPts = [];
    const selectedPortInfo = state.port !== "all" ? state.portMarkers.get(state.port) : null;
    if (selectedPortInfo) {
      focusPts.push([selectedPortInfo.site.lat, selectedPortInfo.site.lng]);
    }

    state.wreckMarkers.forEach(({ marker, wreck, baseRadius, isTech }) => {
      const isVisible = visibleSet.has(wreck.name);
      const isHl = state.selectedWreck === wreck.name || state.hoveredWreck === wreck.name;

      marker.setPopupContent(buildWreckPopup(wreck));
      marker.setTooltipContent(
        `<strong>${escapeHtml(wreck.name)}</strong> · ${wreck.diveCount} ${wreck.diveCount === 1 ? "dive" : "dives"} · ${formatDepth(wreck.maxDepthM)}`
      );

      marker.setStyle({
        radius: isHl ? baseRadius + 4 : baseRadius,
        fillOpacity: isVisible ? (isHl ? 1 : 0.88) : 0.14,
        opacity: isVisible ? 1 : 0.2,
        weight: isHl ? 3 : 2,
        color: isHl ? "#0b1f3a" : "#ffffff",
        fillColor: isTech ? "#c41e3a" : "#166a87",
      });

      if (isHl) marker.bringToFront();

      if (isVisible && selectedPortInfo && wreck.port === state.port) {
        const coords = getWreckCoords(wreck);
        if (coords) {
          focusPts.push(coords);
          L.polyline([[selectedPortInfo.site.lat, selectedPortInfo.site.lng], coords], {
            color: isTech ? "#c41e3a" : "#166a87",
            weight: isHl ? 2.5 : 1.5,
            opacity: isHl ? 0.85 : 0.42,
            dashArray: "5 5",
          }).addTo(state.spokesLayer);
        }
      }
    });

    if (shouldZoom) {
      if (focusPts.length >= 2) {
        state.map.flyToBounds(L.latLngBounds(focusPts), { padding: [46, 46], maxZoom: 11, duration: 0.75 });
      } else if (focusPts.length === 1) {
        state.map.flyTo(focusPts[0], 10, { duration: 0.75 });
      } else if (state.allBounds) {
        state.map.flyToBounds(state.allBounds, { padding: [32, 32], duration: 0.75 });
      }
    }
  }

  function selectWreckCard(wreckName) {
    state.selectedWreck = wreckName;
    document.querySelectorAll("[data-wreck-name]").forEach((el) => {
      const match = wreckName !== null && el.getAttribute("data-wreck-name") === wreckName;
      el.classList.toggle("is-highlighted", match);
    });
    updateMapVisuals(false);
  }

  function toggleWreckSelection(wreckName) {
    // Clicking an already-selected list item deselects it from both the list and the map
    if (state.selectedWreck === wreckName) {
      state.selectedWreck = null;
      state.hoveredWreck = null;
      document.querySelectorAll("[data-wreck-name]").forEach((el) => {
        el.classList.remove("is-highlighted");
      });
      if (state.map) state.map.closePopup();
      updateMapVisuals(true);
      return;
    }

    const entry = state.wreckMarkers.get(wreckName);
    selectWreckCard(wreckName);
    if (!entry || !state.map) return;

    if (state.mapExpanded || window.innerWidth <= 1080) {
      const mapEl = document.getElementById("wreck-map");
      if (mapEl) mapEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    flyToWreckAndOpenPopup(entry);
  }

  // =========================================================================
  // Cards & Table Rendering (Pattern B optional images + Vessel Specs + Links)
  // =========================================================================
  function renderWrecks() {
    const wrecks = getFilteredAndSortedWrecks();
    const allWrecks = state.data.shipwrecks || [];

    const summaryEl = document.getElementById("wreck-results-summary");
    const gridEl = document.getElementById("wreck-grid");
    const tableWrapEl = document.getElementById("wreck-table-wrap");
    const tableBodyEl = document.getElementById("wreck-table-body");
    const emptyEl = document.getElementById("wreck-empty");

    if (summaryEl) {
      const shownDives = wrecks.reduce((s, w) => s + w.diveCount, 0);
      const shownHours = wrecks.reduce((s, w) => s + w.totalMinutes, 0) / 60;
      const portCount = state.portMarkers.size || new Set(allWrecks.map((w) => w.port).filter(Boolean)).size;
      summaryEl.textContent =
        state.port === "all" && !state.search.trim()
          ? `Showing all ${wrecks.length} Great Lakes shipwrecks across ${portCount} ports (${shownDives} dives · ${shownHours.toFixed(1)} hrs underwater).`
          : `Showing ${wrecks.length} of ${allWrecks.length} shipwrecks (${shownDives} dives · ${shownHours.toFixed(1)} hrs underwater).`;
    }

    const isEmpty = wrecks.length === 0;
    if (emptyEl) emptyEl.hidden = !isEmpty;

    if (gridEl) {
      gridEl.hidden = isEmpty || state.view !== "cards";
      gridEl.innerHTML = wrecks
        .map((w) => {
          const isTech = w.maxDepthM != null && w.maxDepthM >= TECH_DEPTH_M;
          const isCold = w.minTempC != null && w.minTempC < 4.5;
          const facts = formatVesselFacts(w);
          const bannerHtml = w.image
            ? `<div class="wreck-card__banner"><img src="${escapeHtml(w.image)}" alt="${escapeHtml(w.name)}" loading="lazy"></div>`
            : "";
          const learnMoreHtml = w.learnMoreUrl
            ? `<a class="wreck-ext-link" href="${escapeHtml(w.learnMoreUrl)}" target="_blank" rel="noopener noreferrer">3D Model <span aria-hidden="true">↗</span></a>`
            : "";

          return `
            <article class="card card--interactive wreck-card${w.image ? " wreck-card--has-image" : ""}${state.selectedWreck === w.name ? " is-highlighted" : ""}" data-wreck-name="${escapeHtml(w.name)}">
              ${bannerHtml}
              <div class="wreck-card__inner">
                <div class="wreck-card__top">
                  <div>
                    <h3>${escapeHtml(w.name)}</h3>
                    <div class="wreck-card__location">
                      ${escapeHtml(formatPortWithCountry(w.port))}${w.port && w.lake ? " · " : ""}${escapeHtml(w.lake)}
                    </div>
                  </div>
                  ${isTech ? '<span class="wreck-badge wreck-badge--tech">Tech</span>' : ""}
                </div>

                ${facts ? `<div class="wreck-facts">${escapeHtml(facts)}</div>` : ""}

                <div class="wreck-metrics">
                  <div class="wreck-metric">
                    <span class="wreck-metric__val">${w.diveCount}</span>
                    <span class="wreck-metric__lbl">${w.diveCount === 1 ? "Dive" : "Dives"}</span>
                  </div>
                  <div class="wreck-metric">
                    <span class="wreck-metric__val">${formatDuration(w.totalMinutes)}</span>
                    <span class="wreck-metric__lbl">Time Spent</span>
                  </div>
                  <div class="wreck-metric${isCold ? " wreck-metric--cold" : ""}">
                    <span class="wreck-metric__val">${formatTemp(w.minTempC)}</span>
                    <span class="wreck-metric__lbl">Min Temp</span>
                  </div>
                  <div class="wreck-metric">
                    <span class="wreck-metric__val">${formatDepth(w.maxDepthM)}</span>
                    <span class="wreck-metric__lbl">Max Depth</span>
                  </div>
                </div>

                <div class="wreck-card__foot">
                  <span class="wreck-years">Dived ${formatDateRange(w.firstDate, w.lastDate)}</span>
                  ${learnMoreHtml}
                </div>
              </div>
            </article>
          `;
        })
        .join("");
    }

    if (tableWrapEl && tableBodyEl) {
      tableWrapEl.hidden = isEmpty || state.view !== "table";
      tableBodyEl.innerHTML = wrecks
        .map((w) => {
          const isTech = w.maxDepthM != null && w.maxDepthM >= TECH_DEPTH_M;
          const facts = formatVesselFacts(w);
          const linkCell = w.learnMoreUrl
            ? `<a class="wreck-ext-link" href="${escapeHtml(w.learnMoreUrl)}" target="_blank" rel="noopener noreferrer">View ↗</a>`
            : `<span class="muted">—</span>`;
          return `
            <tr data-wreck-name="${escapeHtml(w.name)}" class="${state.selectedWreck === w.name ? "is-highlighted" : ""}">
              <td>
                <div class="wreck-table__name">
                  <strong>${escapeHtml(w.name)}</strong>
                  ${isTech ? '<span class="wreck-badge wreck-badge--tech">Tech</span>' : ""}
                </div>
                ${facts ? `<div class="wreck-table__facts">${escapeHtml(facts)}</div>` : ""}
              </td>
              <td>${escapeHtml(formatPortWithCountry(w.port))}${w.port && w.lake ? " · " : ""}<span class="muted">${escapeHtml(w.lake)}</span></td>
              <td class="num"><strong>${w.diveCount}</strong></td>
              <td class="num">${formatDuration(w.totalMinutes)}</td>
              <td class="num">${formatTemp(w.minTempC)}</td>
              <td class="num">${formatDepth(w.maxDepthM)}</td>
              <td class="num">${linkCell}</td>
            </tr>
          `;
        })
        .join("");
    }

    // Wire hover & click interactions (without hijacking external 3D Model links)
    document.querySelectorAll("[data-wreck-name]").forEach((el) => {
      const name = el.getAttribute("data-wreck-name");
      el.addEventListener("mouseenter", () => {
        state.hoveredWreck = name;
        updateMapVisuals(false);
      });
      el.addEventListener("mouseleave", () => {
        if (state.hoveredWreck === name) {
          state.hoveredWreck = null;
          updateMapVisuals(false);
        }
      });
      el.addEventListener("click", (e) => {
        if (e.target.closest("a")) return;
        toggleWreckSelection(name);
      });
    });
  }

  // =========================================================================
  // Event Binding & Bootstrapping
  // =========================================================================
  function bindControls() {
    const expandBtn = document.getElementById("map-expand-btn");
    const splitEl = document.getElementById("wreck-split");
    if (expandBtn && splitEl) {
      expandBtn.addEventListener("click", () => {
        state.mapExpanded = !state.mapExpanded;
        splitEl.classList.toggle("is-expanded", state.mapExpanded);
        expandBtn.classList.toggle("is-expanded", state.mapExpanded);
        expandBtn.setAttribute("aria-pressed", String(state.mapExpanded));
        expandBtn.setAttribute(
          "aria-label",
          state.mapExpanded ? "Return map to split-screen view" : "Expand map to full width"
        );
        const label = expandBtn.querySelector(".map-expand-btn__label");
        if (label) {
          label.textContent = state.mapExpanded ? "Split View" : "Expand Map";
        }
        if (state.map) {
          window.setTimeout(() => {
            state.map.invalidateSize();
            updateMapVisuals(true);
          }, 80);
        }
      });
    }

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
        renderWrecks();
        updateMapVisuals(false);
      });
    });

    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-view");
        if (next === state.view) return;
        state.view = next;
        document.querySelectorAll("[data-view]").forEach((b) => {
          const active = b.getAttribute("data-view") === next;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        renderWrecks();
      });
    });

    const searchInput = document.getElementById("wreck-search");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        state.search = e.target.value;
        renderWrecks();
        updateMapVisuals(false);
      });
    }

    const sortSelect = document.getElementById("wreck-sort");
    if (sortSelect) {
      sortSelect.addEventListener("change", (e) => {
        state.sort = e.target.value;
        renderWrecks();
      });
    }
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
      const summaryEl = document.getElementById("wreck-results-summary");
      if (summaryEl) {
        summaryEl.textContent = "Unable to load shipwreck data. Run python3 tools/process_divelog.py to generate it.";
      }
      return;
    }

    (state.data.sites || []).forEach((s) => state.portsByName.set(s.name, s));

    bindControls();
    renderKPIs();
    initMap();

    // Support deep-linking from "Where I've Been" port popups (e.g. ?port=Port%20Sanilac)
    const requestedPort = new URLSearchParams(window.location.search).get("port");
    let hasInitialPortFilter = false;
    if (requestedPort) {
      const targetLower = requestedPort.trim().toLowerCase();
      for (const portName of state.portMarkers.keys()) {
        if (portName.toLowerCase() === targetLower) {
          state.port = portName;
          hasInitialPortFilter = true;
          break;
        }
      }
    }

    renderPortFilters();
    renderWrecks();
    updateMapVisuals(hasInitialPortFilter);
  });
})();
