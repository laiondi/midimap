"use strict";

// Intro del mapa (beta): un globo que gira y, al acercarse, viaja hasta Misiones
// y se funde con el mapa de siempre. Usa MapLibre 5 con proyección de globo.
// No se muestra si la persona pidió reducir el movimiento, si llega con un enlace
// a una ficha o si el navegador no puede dibujar WebGL.
(() => {
  const panel = document.getElementById("map-panel");
  if (!panel || !window.maplibregl || typeof mapData === "undefined") return;
  if (location.hash || /[?&](sumate|ingresar)\b/.test(location.search) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // Las cuentas de Gestión entran sin la intro (se recuerda en este navegador al ingresar).
  try { if (localStorage.getItem("midi.gestion") === "1") return; } catch { /* sin almacenamiento: se muestra */ }
  try {
    const probe = document.createElement("canvas");
    if (!(probe.getContext("webgl2") || probe.getContext("webgl"))) return;
  } catch {
    return;
  }

  const MISIONES = [-54.65, -26.85];
  // Globo en color (océano azul violáceo y tierra verde MiDi) que se aclara durante el viaje
  // hasta los tonos del mapa, para que la llegada no sea un salto.
  const COLORS = { ink: "#181146", pink: "#f57097", gold: "#ffc02b" };
  const byZoom = (globeColor, mapColor) => ["interpolate", ["linear"], ["zoom"], 2.5, globeColor, 5.5, mapColor];
  const LAND = byZoom("#3f9e6e", "#f7f6f2");
  const WATER = byZoom("#3a4fa3", "#e0e2ed");
  const BORDER = byZoom("#d6f0e2", "#565fa6");
  const province = mapData.provinces.features.find((feature) => feature.properties.iso_3166_2 === "AR-N");
  const neighbours = { type: "FeatureCollection", features: mapData.provinces.features.filter((feature) => feature !== province) };
  const mobile = window.matchMedia("(max-width: 700px)").matches;
  const coarse = window.matchMedia("(pointer: coarse)").matches;

  const intro = document.createElement("div");
  intro.className = "globe-intro";
  intro.innerHTML = `
    <div class="globe-intro-sky" aria-hidden="true">
      <svg class="globe-deco globe-deco-bolt" viewBox="0 0 24 36"><path d="M15 1 3 20h8l-3 15L21 14h-8l2-13Z"/></svg>
      <svg class="globe-deco globe-deco-heart" viewBox="0 0 24 22"><path d="M12 21S1 14.3 1 7a5.5 5.5 0 0 1 11-1.6A5.5 5.5 0 0 1 23 7c0 7.3-11 14-11 14Z"/></svg>
      <svg class="globe-deco globe-deco-pill" viewBox="0 0 24 44"><rect x="2" y="2" width="20" height="40" rx="10" transform="rotate(35 12 22)"/></svg>
      <span class="globe-deco globe-deco-dot dot-a"></span><span class="globe-deco globe-deco-dot dot-b"></span><span class="globe-deco globe-deco-dot dot-c"></span>
    </div>
    <div class="globe-intro-map" aria-hidden="true"></div>
    <div class="globe-shade" aria-hidden="true"></div>
    <div class="globe-moon" aria-hidden="true"><div class="globe-moon-x"><div class="globe-moon-y">
      <svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="19" fill="#565fa6"/><path d="M5 20c4-6 9-9 15-9s11 3 15 9c-4 6-9 9-15 9S9 26 5 20Z" fill="#fff"/><circle cx="20" cy="20" r="6" fill="#f08a24"/></svg>
    </div></div></div>
    <div class="globe-intro-copy">
      <p class="globe-intro-eyebrow">Mapa creativo de Misiones</p>
      <h2>Diseño y producción, desde el corazón de la selva</h2>
      <button type="button" class="button primary globe-intro-go">Explorar Misiones</button>
      <p class="globe-intro-hint">${coarse ? "o pellizcá el globo para acercarte" : "o hacé zoom sobre el globo"}</p>
    </div>
    <button type="button" class="globe-intro-skip">Saltar</button>`;
  (panel.closest(".explorer") || panel).append(intro);

  // Estrellas: la mayoría blancas y algunas con los colores de MiDi.
  const sky = intro.querySelector(".globe-intro-sky");
  const starColors = ["#fffefa", "#fffefa", "#fffefa", "#fffefa", "#ffc02b", "#f57097", "#29abe1", "#1ea367"];
  const stars = document.createDocumentFragment();
  for (let i = 0; i < (mobile ? 55 : 110); i += 1) {
    const star = document.createElement("span");
    const size = Math.random() < 0.12 ? 2.4 : Math.random() < 0.5 ? 1.6 : 1;
    star.className = "globe-star";
    star.style.cssText = `left:${(Math.random() * 100).toFixed(2)}%;top:${(Math.random() * 100).toFixed(2)}%;width:${size}px;height:${size}px;background:${starColors[Math.floor(Math.random() * starColors.length)]};--o:${(0.35 + Math.random() * 0.6).toFixed(2)};--t:${(3 + Math.random() * 5).toFixed(1)}s;--d:${(-Math.random() * 8).toFixed(1)}s`;
    stars.append(star);
  }
  const shooting = document.createElement("span");
  shooting.className = "globe-shooting";
  const shootingTwo = document.createElement("span");
  shootingTwo.className = "globe-shooting is-second";
  stars.append(shooting, shootingTwo);
  sky.prepend(stars);

  let globe;
  let rotating = true;
  let leaving = false;
  let lastFrame = 0;

  const finish = () => {
    if (!intro.isConnected) return;
    intro.classList.add("is-leaving");
    setTimeout(() => {
      try { globe?.remove(); } catch { /* el contexto WebGL ya no existe */ }
      intro.remove();
    }, 700);
  };

  const fly = () => {
    if (leaving) return;
    leaving = true;
    rotating = false;
    intro.classList.add("is-flying");
    if (!globe) return finish();
    // Termina donde está el mapa de abajo (Leaflet usa un nivel de zoom más que MapLibre).
    let target = { center: MISIONES, zoom: mobile ? 5.6 : 6.2 };
    try {
      if (typeof map !== "undefined" && map?.getCenter) {
        const c = map.getCenter();
        target = { center: [c.lng, c.lat], zoom: map.getZoom() - 1 };
      }
    } catch { /* se usa el destino por defecto */ }
    // El volumen acompaña al globo mientras crece y se apaga a medida que se acerca.
    const trackShade = () => {
      placeShade();
      shade.style.opacity = String(Math.min(1, Math.max(0, (3 - globe.getZoom()) / 1.1)));
    };
    globe.on("move", trackShade);
    globe.flyTo({ ...target, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 4200, curve: 1.5, essential: true });
    globe.once("moveend", finish);
    setTimeout(finish, 6500); // por si el viaje se interrumpe
  };

  intro.querySelector(".globe-intro-go").addEventListener("click", fly);
  intro.querySelector(".globe-intro-skip").addEventListener("click", () => {
    leaving = true;
    rotating = false;
    finish();
  });
  intro.addEventListener("wheel", (event) => {
    if (event.deltaY < 0 || event.ctrlKey) { event.preventDefault(); fly(); }
  }, { passive: false });
  intro.addEventListener("touchstart", (event) => { if (event.touches.length > 1) fly(); }, { passive: true });
  intro.addEventListener("dblclick", fly);

  const style = {
    version: 8,
    projection: { type: "globe" },
    sources: {
      openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
      region: { type: "geojson", data: neighbours },
      misiones: { type: "geojson", data: province },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": LAND } },
      { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water", paint: { "fill-color": WATER } },
      { id: "countries", type: "line", source: "openmaptiles", "source-layer": "boundary",
        filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
        paint: { "line-color": BORDER, "line-width": 0.8, "line-opacity": 0.6 } },
      { id: "region", type: "line", source: "region", minzoom: 3,
        paint: { "line-color": BORDER, "line-width": 0.6, "line-opacity": 0.4 } },
      { id: "misiones-fill", type: "fill", source: "misiones", paint: { "fill-color": byZoom(COLORS.pink, "#565fa6"), "fill-opacity": ["interpolate", ["linear"], ["zoom"], 2.5, 0.85, 5.5, 0.09] } },
      { id: "misiones-line", type: "line", source: "misiones", paint: { "line-color": byZoom(COLORS.ink, "#565fa6"), "line-width": ["interpolate", ["linear"], ["zoom"], 2.5, 2, 5.5, 2.8] } },
    ],
  };

  try {
    maplibregl.setWorkerUrl(new URL("assets/vendor/maplibre/maplibre-gl-csp-worker.js", document.baseURI).href);
    globe = new maplibregl.Map({
      container: intro.querySelector(".globe-intro-map"),
      style,
      center: [MISIONES[0] + 70, -12],
      zoom: mobile ? 0.9 : 1.6,
      interactive: false,
      attributionControl: false,
      pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    });
  } catch {
    intro.remove();
    return;
  }
  globe.getCanvas().addEventListener("webglcontextlost", finish, { once: true });
  // Corre el globo para que no quede debajo del texto.
  globe.setPadding(mobile ? { top: 0, bottom: 200, left: 0, right: 0 } : { top: 0, bottom: 0, left: 360, right: 0 });

  const pin = document.createElement("div");
  pin.className = "globe-pin";
  pin.innerHTML = '<span class="globe-pin-pulse"></span><span class="globe-pin-dot"></span><span class="globe-pin-label">Misiones</span>';
  new maplibregl.Marker({ element: pin, anchor: "center" }).setLngLat(MISIONES).addTo(globe);

  const spin = (time) => {
    if (!intro.isConnected) return;
    if (rotating && !document.hidden) {
      const delta = lastFrame ? Math.min(time - lastFrame, 50) : 16;
      const center = globe.getCenter();
      globe.setCenter([center.lng - delta * 0.004, center.lat]);
    }
    lastFrame = time;
    requestAnimationFrame(spin);
  };
  // Luz y sombra sobre el globo: se mide su radio en pantalla para dibujar el volumen encima.
  const shade = intro.querySelector(".globe-shade");
  const placeShade = () => {
    try {
      // El globo se ve en perspectiva: el borde es el punto que más se aleja del centro
      // al avanzar sobre un círculo máximo hacia el este.
      const center = globe.getCenter();
      const middle = globe.project(center);
      const lat = center.lat * Math.PI / 180;
      let radius = 0;
      for (let degrees = 1; degrees < 120; degrees += 1) {
        const d = degrees * Math.PI / 180;
        const pointLat = Math.asin(Math.sin(lat) * Math.cos(d));
        const pointLng = center.lng + Math.atan2(Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(pointLat)) * 180 / Math.PI;
        const point = globe.project([pointLng, pointLat * 180 / Math.PI]);
        const distance = Math.hypot(point.x - middle.x, point.y - middle.y);
        if (!(distance > radius)) break;
        radius = distance;
      }
      if (!radius) return;
      shade.style.width = shade.style.height = `${2 * radius}px`;
      shade.style.left = `${middle.x - radius}px`;
      shade.style.top = `${middle.y - radius}px`;
    } catch { /* sin volumen si no se puede medir */ }
  };
  // Se recalcula cuando el globo termina de ajustar su tamaño, no antes.
  globe.on("resize", () => { if (!leaving) placeShade(); });

  // Se muestra apenas el estilo está listo, sin esperar los datos del mundo.
  globe.once("style.load", () => {
    placeShade();
    intro.classList.add("is-ready");
    requestAnimationFrame(spin);
  });
  // Si el globo no termina de cargar, se muestra el mapa normal.
  setTimeout(() => { if (!intro.classList.contains("is-ready")) finish(); }, 10000);
})();
