"use strict";

// Verificación anti-bots (Cloudflare Turnstile) para pedir el código de ingreso.
// La clave del sitio es pública. La clave secreta está solo en Supabase
// (Authentication → Attack Protection), que valida cada verificación.
// El script de Cloudflare se carga recién cuando aparece el formulario de ingreso.
(() => {
  const SITE_KEY = "0x4AAAAAAGw3KqIL4IS1Fpda";
  const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  const WAIT_MS = 15000;
  const widgets = new Map(); // contenedor → { id, token, error, waiters }
  let loading = null;

  function load() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT;
      script.async = true;
      script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(Error("Turnstile no disponible")));
      script.onerror = () => { loading = null; reject(Error("No se pudo cargar la verificación anti-bots. Revisá tu conexión y recargá la página.")); };
      document.head.append(script);
    });
    return loading;
  }

  function settle(state) {
    for (const waiter of state.waiters.splice(0)) waiter();
  }

  // Dibuja la verificación dentro del contenedor (una sola vez por contenedor).
  async function render(container) {
    if (!container || widgets.has(container)) return widgets.get(container)?.ready;
    const state = { id: null, token: "", error: "", waiters: [] };
    state.ready = (async () => {
      try {
        const turnstile = await load();
        state.id = turnstile.render(container, {
          sitekey: SITE_KEY, theme: "light", language: "es", size: "flexible", appearance: "interaction-only",
          callback: (token) => { state.token = token; state.error = ""; settle(state); },
          "expired-callback": () => { state.token = ""; },
          "error-callback": (code) => {
            state.error = String(code || "desconocido");
            settle(state);
            return true; // el error se muestra en el formulario, no en la consola
          },
        });
      } catch (error) {
        state.error = error.message;
        container.textContent = error.message;
        settle(state);
      }
    })();
    widgets.set(container, state);
    return state.ready;
  }

  // Devuelve el comprobante. Si la verificación todavía está en curso, la espera unos segundos.
  async function token(container) {
    await render(container);
    const state = widgets.get(container);
    if (!state.token && !state.error) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, WAIT_MS);
        state.waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
    if (state.token) return state.token;
    if (state.error && /^[0-9]/.test(state.error)) {
      throw Error(`La verificación anti-bots no se pudo completar (código ${state.error}). Recargá la página y probá de nuevo.`);
    }
    if (state.error) throw Error(state.error);
    throw Error("La verificación anti-bots está tardando. Esperá unos segundos y volvé a tocar el botón.");
  }

  // Cada comprobante sirve una sola vez: se renueva después de usarlo.
  function reset(container) {
    const state = widgets.get(container);
    if (!state || state.id == null || !window.turnstile) return;
    state.token = "";
    state.error = "";
    window.turnstile.reset(state.id);
  }

  window.MidiCaptcha = Object.freeze({ render, token, reset });
})();
