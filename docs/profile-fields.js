"use strict";
(() => {
  const clean = value => String(value ?? "").trim().replace(/\s+/g, " ");
  const toolKey = value => clean(value).toLocaleLowerCase("es-AR").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]/g, "");
  function tools(values) {
    if (!Array.isArray(values) || values.length > 20) throw Error("Podés agregar hasta 20 herramientas o máquinas.");
    const result = [], seen = new Set();
    for (const value of values) {
      if (typeof value !== "string" || /[<>\u0000-\u001f\u007f]/.test(value)) throw Error("Revisá el nombre de la herramienta o máquina.");
      const name = clean(value), key = toolKey(name);
      if (name.length < 2 || name.length > 80 || !key) throw Error("Cada herramienta debe tener entre 2 y 80 caracteres.");
      if (!seen.has(key)) { seen.add(key); result.push(name); }
    }
    return result;
  }
  const point = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && lat >= -28.4 && lat <= -25.3 && lon >= -56.3 && lon <= -53.3;
  globalThis.MidiProfileFields = Object.freeze({ tools, toolKey, point });
})();
