document.addEventListener("DOMContentLoaded", () => {
  const toggle = document.querySelector(".menu-toggle");
  const nav = document.querySelector(".nav-links");

  if (!toggle || !nav) return;

  toggle.addEventListener("click", () => {
    const isOpen = nav.classList.toggle("is-open");
    toggle.setAttribute("aria-expanded", String(isOpen));
  });

  nav.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      nav.classList.remove("is-open");
      toggle.setAttribute("aria-expanded", "false");
    });
  });
});

/**
 * 60fps continuous cursor-anchored smooth wheel & trackpad pinch zoom for Leaflet maps.
 * Uses Leaflet's native _moveStart / _move / _moveEnd gesture lifecycle (just like
 * mobile touch-pinch) so existing tiles smoothly CSS-scale at 60fps without graying out,
 * then crisp new tiles fade in once the zoom gesture settles.
 */
window.enableSmoothWheelZoom = function enableSmoothWheelZoom(map) {
  if (!map || typeof window.L === "undefined") return;

  const container = map.getContainer();
  let targetZoom = map.getZoom();
  let cursorPt = null;
  let anchorLatLng = null;
  let rafId = null;
  let settleTimer = null;
  let isGestureActive = false;

  const finishGesture = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    if (isGestureActive) {
      isGestureActive = false;
      if (typeof map._moveEnd === "function") {
        map._moveEnd(true);
      }
    }
    anchorLatLng = null;
  };

  map.on("dragstart", finishGesture);

  const applyFrame = (zoom) => {
    const half = map.getSize().divideBy(2);
    const centerProj = map.project(anchorLatLng, zoom).subtract(cursorPt).add(half);
    const newCenter = map.unproject(centerProj, zoom);
    if (typeof map._move === "function") {
      map._move(newCenter, zoom);
    } else {
      map.setView(newCenter, zoom, { animate: false });
    }
  };

  const step = () => {
    rafId = null;
    if (!cursorPt || !anchorLatLng) {
      finishGesture();
      return;
    }

    const currentZoom = map.getZoom();
    const diff = targetZoom - currentZoom;

    if (Math.abs(diff) < 0.004) {
      applyFrame(targetZoom);
      // Keep scaled tiles alive briefly in case the user continues pinching/scrolling
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = window.setTimeout(finishGesture, 90);
      return;
    }

    const nextZoom = currentZoom + diff * 0.35;
    applyFrame(nextZoom);
    rafId = requestAnimationFrame(step);
  };

  container.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();

      let deltaY = e.deltaY;
      if (e.deltaMode === 1) deltaY *= 16;
      else if (e.deltaMode === 2) deltaY *= 100;
      if (!deltaY) return;

      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }

      if (!isGestureActive) {
        if (typeof map._stop === "function") map._stop();
        if (typeof map._moveStart === "function") map._moveStart(true, false);
        isGestureActive = true;
        targetZoom = map.getZoom();
      }

      // Trackpad pinch (ctrlKey) sends much smaller deltaY values than mouse/scroll wheel
      const zoomChange = e.ctrlKey
        ? Math.max(-0.5, Math.min(0.5, -deltaY * 0.015))
        : Math.max(-0.4, Math.min(0.4, -deltaY * 0.0032));

      const minZ = typeof map.getMinZoom() === "number" ? map.getMinZoom() : 2;
      const maxZ = typeof map.getMaxZoom() === "number" ? map.getMaxZoom() : 19;

      targetZoom = Math.max(minZ, Math.min(maxZ, targetZoom + zoomChange));
      cursorPt = map.mouseEventToContainerPoint(e);
      anchorLatLng = map.containerPointToLatLng(cursorPt);

      if (!rafId) {
        rafId = requestAnimationFrame(step);
      }
    },
    { passive: false }
  );
};

