"use strict";

// Evita que otra web muestre MiDi dentro de la suya (clickjacking): alguien podría
// superponer botones invisibles y hacer que la persona toque algo sin saberlo.
// GitHub Pages no permite enviar la cabecera frame-ancestors, así que se controla acá.
// Si algún sitio propio necesita mostrar el mapa incrustado, agregá su origen a PERMITIDOS,
// por ejemplo "https://midi.ar".
(() => {
  if (window.top === window.self) return;
  const PERMITIDOS = [];
  let origen = "";
  try { origen = (location.ancestorOrigins && location.ancestorOrigins[0]) || new URL(document.referrer).origin; } catch { /* sin origen */ }
  if (origen && PERMITIDOS.includes(origen)) return;

  // Oculta la página y ofrece abrirla en su propia pestaña.
  document.documentElement.style.visibility = "hidden";
  document.addEventListener("DOMContentLoaded", () => {
    const enlace = document.createElement("a");
    enlace.href = location.href;
    enlace.target = "_top";
    enlace.rel = "noopener";
    enlace.textContent = "Abrir el Mapa Creativo de Misiones";
    enlace.style.cssText = "display:inline-block;margin:24px;padding:12px 18px;border-radius:10px;background:#181146;color:#fff;font:600 16px/1.3 system-ui,sans-serif;text-decoration:none";
    document.body.replaceChildren(enlace);
    document.documentElement.style.visibility = "visible";
  });
})();
