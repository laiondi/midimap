"use strict";

// Verificación anti-bots (Cloudflare Turnstile) para pedir el código de ingreso.
// La clave del sitio es pública. La clave secreta está solo en Supabase
// (Authentication → Attack Protection), que valida cada verificación.
// El script de Cloudflare se carga recién cuando aparece el formulario de ingreso.
(() => {
  const SITE_KEY = "0x4AAAAAAGw3KqIL4IS1Fpda";
  const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  const widgets = new Map();
  let loading = null;

  function load() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT;
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(Error("Turnstile no disponible")));
      script.onerror = () => { loading = null; reject(Error("No se pudo cargar la verificación.")); };
      document.head.append(script);
    });
    return loading;
  }

  // Dibuja la verificación dentro del contenedor (una sola vez por contenedor).
  async function render(container) {
    if (!container || widgets.has(container)) return;
    widgets.set(container, null);
    try {
      const turnstile = await load();
      const id = turnstile.render(container, {
        sitekey: SITE_KEY, theme: "light", language: "es", size: "flexible", appearance: "interaction-only",
        "error-callback": () => { container.dataset.captchaError = "true"; },
      });
      widgets.set(container, id);
    } catch {
      widgets.delete(container);
      container.textContent = "No se pudo cargar la verificación anti-bots. Revisá tu conexión y recargá la página.";
    }
  }

  // Devuelve el comprobante de la verificación, o explica qué falta.
  async function token(container) {
    await render(container);
    const id = widgets.get(container);
    const value = id != null && window.turnstile ? window.turnstile.getResponse(id) : "";
    if (!value) throw Error("Esperá a que se complete la verificación anti-bots y volvé a intentar.");
    return value;
  }

  // Cada comprobante sirve una sola vez: se renueva después de usarlo.
  function reset(container) {
    const id = widgets.get(container);
    if (id != null && window.turnstile) window.turnstile.reset(id);
  }

  window.MidiCaptcha = Object.freeze({ render, token, reset });
})();
