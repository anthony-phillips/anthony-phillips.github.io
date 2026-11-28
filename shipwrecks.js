/**
 * Phillips Diving LLC — Great Lakes Shipwrecks Logbook
 * Consumes pre-processed shipwreck data from data/dive-stats.js (window.PHILLIPS_DIVE_DATA)
 * with fallback fetch to data/dive-stats.json.
 */
(() => {
  const M_TO_FT = 3.28084;
  const TECH_DEPTH_M = 39.624; // 130 ft
  const cToF = (c) => (c * 9) / 5 + 32;

  const state = {
    data: null,
    unit: "imperial", // "imperial" | "metric"
    view: "cards",    // "cards" | "table"
    lake: "all",
    sort: "dives",
    search: "",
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
        `Compiled automatically from dive tags on Great Lakes sites in my Subsurface dive log ` +
        `(updated through ${formatReadableDate(s.lastDiveDate)}).`;
    }
  }

  function renderLakeFilters() {
    const container = document.getElementById("lake-filters");
    if (!container) return;

    const wrecks = state.data.shipwrecks || [];
    const counts = new Map();
    wrecks.forEach((w) => {
      counts.set(w.lake, (counts.get(w.lake) || 0) + 1);
    });

    const lakes = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
    const pills = [
      { key: "all", label: `All Wrecks (${wrecks.length})` },
      ...lakes.map(([lake, cnt]) => ({ key: lake, label: `${lake} (${cnt})` })),
    ];

    container.innerHTML = pills
      .map(
        (p) =>
          `<button type="button" class="pill-btn${state.lake === p.key ? " is-active" : ""}" data-lake="${escapeHtml(p.key)}">${escapeHtml(p.label)}</button>`
      )
      .join("");

    container.querySelectorAll("[data-lake]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lake = btn.getAttribute("data-lake");
        container.querySelectorAll("[data-lake]").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        renderWrecks();
      });
    });
  }

  function getFilteredAndSortedWrecks() {
    const q = state.search.trim().toLowerCase();
    const list = (state.data.shipwrecks || []).filter((w) => {
      if (state.lake !== "all" && w.lake !== state.lake) return false;
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.port.toLowerCase().includes(q) ||
        w.lake.toLowerCase().includes(q)
      );
    });

    list.sort((a, b) => {
      switch (state.sort) {
        case "time":
          return b.totalMinutes - a.totalMinutes || b.diveCount - a.diveCount;
        case "temp": {
          const ta = a.minTempC ?? 999;
          const tb = b.minTempC ?? 999;
          return ta - tb || b.diveCount - a.diveCount;
        }
        case "depth": {
          const da = a.maxDepthM ?? -1;
          const db = b.maxDepthM ?? -1;
          return db - da || b.diveCount - a.diveCount;
        }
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

  function renderWrecks() {
    const wrecks = getFilteredAndSortedWrecks();
    const allWrecks = state.data.shipwrecks || [];
    const maxMinutes = Math.max(...allWrecks.map((w) => w.totalMinutes), 60);

    const summaryEl = document.getElementById("wreck-results-summary");
    const gridEl = document.getElementById("wreck-grid");
    const tableWrapEl = document.getElementById("wreck-table-wrap");
    const tableBodyEl = document.getElementById("wreck-table-body");
    const emptyEl = document.getElementById("wreck-empty");

    if (summaryEl) {
      const shownDives = wrecks.reduce((s, w) => s + w.diveCount, 0);
      const shownHours = wrecks.reduce((s, w) => s + w.totalMinutes, 0) / 60;
      summaryEl.textContent =
        wrecks.length === allWrecks.length
          ? `Showing all ${wrecks.length} Great Lakes shipwrecks (${shownDives} dives · ${shownHours.toFixed(1)} hrs underwater).`
          : `Showing ${wrecks.length} of ${allWrecks.length} shipwrecks (${shownDives} dives · ${shownHours.toFixed(1)} hrs underwater).`;
    }

    const isEmpty = wrecks.length === 0;
    if (emptyEl) emptyEl.hidden = !isEmpty;

    if (gridEl) {
      gridEl.hidden = isEmpty || state.view !== "cards";
      gridEl.innerHTML = wrecks
        .map((w) => {
          const isTech = w.maxDepthM != null && w.maxDepthM >= TECH_DEPTH_M;
          const isCold = w.minTempC != null && w.minTempC < 4.5; // < ~40F
          const barPct = Math.max(8, Math.round((w.totalMinutes / maxMinutes) * 100));

          return `
            <article class="card card--interactive wreck-card">
              <div class="wreck-card__top">
                <div>
                  <h3>${escapeHtml(w.name)}</h3>
                  <div class="wreck-card__location">
                    ${escapeHtml(w.port)}${w.port && w.lake ? " · " : ""}${escapeHtml(w.lake)}
                  </div>
                </div>
                ${isTech ? '<span class="wreck-badge wreck-badge--tech">Tech</span>' : ""}
              </div>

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
                <div class="wreck-bar" aria-hidden="true">
                  <span style="width:${barPct}%"></span>
                </div>
                <span class="wreck-years">${formatDateRange(w.firstDate, w.lastDate)}</span>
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
          return `
            <tr>
              <td>
                <div class="wreck-table__name">
                  <strong>${escapeHtml(w.name)}</strong>
                  ${isTech ? '<span class="wreck-badge wreck-badge--tech">Tech</span>' : ""}
                </div>
              </td>
              <td>${escapeHtml(w.port)}${w.port && w.lake ? " · " : ""}<span class="muted">${escapeHtml(w.lake)}</span></td>
              <td class="num"><strong>${w.diveCount}</strong></td>
              <td class="num">${formatDuration(w.totalMinutes)}</td>
              <td class="num">${formatTemp(w.minTempC)}</td>
              <td class="num">${formatDepth(w.maxDepthM)}</td>
              <td class="num muted">${formatDateRange(w.firstDate, w.lastDate)}</td>
            </tr>
          `;
        })
        .join("");
    }
  }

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
        renderWrecks();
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

    bindControls();
    renderKPIs();
    renderLakeFilters();
    renderWrecks();
  });
})();
