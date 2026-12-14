"use strict";

/* El estilo se sirve desde este sitio; solo los datos geográficos vienen de OpenFreeMap. */
window.MidiMapStyle = Object.freeze({
  attach(map, { onReady, onFallback } = {}) {
    if (!window.maplibregl || !window.MaplibreGLLeaflet?.maplibreGL) return false;
    let layer;
    let timer;
    let disposed = false;
    const fallback = () => {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      // Quitar el renderizador fuera de su propio evento para evitar una carrera.
      setTimeout(() => {
        if (layer && map.hasLayer(layer)) map.removeLayer(layer);
        onFallback?.();
      }, 0);
    };
    try {
      maplibregl.setWorkerUrl(new URL("assets/vendor/maplibre/maplibre-gl-csp-worker.js", document.baseURI).href);
      const pane = map.getPane("vectorBase") || map.createPane("vectorBase");
      pane.style.zIndex = "210";
      pane.style.pointerEvents = "none";
      pane.setAttribute("aria-hidden", "true");
      layer = MaplibreGLLeaflet.maplibreGL({
        style: new URL("assets/maps/midi-claro.json?v=2.9.2", document.baseURI).href,
        pane: "vectorBase", interactive: false, attributionControl: false,
        renderWorldCopies: false, maxPitch: 0,
      });
      // Leaflet también debe poder retirar una capa cuya creación de WebGL falló.
      const remove = layer.onRemove;
      layer.onRemove = function (host) {
        if (this.getMaplibreMap()) remove?.call(this, host);
        else this.getContainer?.()?.remove();
      };
      layer.addTo(map);
      const renderer = layer.getMaplibreMap();
      renderer.on("error", fallback);
      renderer.once("load", () => {
        if (disposed) return;
        clearTimeout(timer);
        onReady?.();
      });
      renderer.getCanvas().addEventListener("webglcontextlost", fallback, { once: true });
      timer = setTimeout(fallback, 12000);
      return true;
    } catch {
      fallback();
      return false;
    }
  },
});
