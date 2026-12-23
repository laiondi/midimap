"use strict";

// Solo presenta el plazo: la base y su Cron deciden cuándo vence una ficha.
(() => {
  const day = 24 * 60 * 60 * 1000;
  const received = (data, now = Date.now()) => data ? { ...data, receivedAt: now } : null;
  function notice(data, now = Date.now()) {
    if (data?.eliminada) return { kind: "expired", text: "Tu ficha básica se eliminó porque vencieron los 7 días para completarla. Tu cuenta sigue activa: podés crear una ficha completa y enviarla a revisión." };
    const end = Date.parse(data?.vence);
    if (!Number.isFinite(end)) return null;
    if (data.en_revision) return { kind: "review", text: "Tu ficha ya está en revisión. No se eliminará mientras esperás la respuesta de MiDi. Si te piden correcciones o retirás el envío, tendrás 7 días para volver a enviarla." };
    const server = Date.parse(data.ahora);
    const current = Number.isFinite(server) ? server + now - (data.receivedAt ?? now) : now;
    const left = end - current;
    if (left <= 0) return { kind: "expired", text: "Venció el plazo de tu ficha básica. Se eliminará en la próxima limpieza automática, junto con sus publicaciones y archivos. Tu cuenta se conserva." };
    const days = Math.ceil(left / day);
    const limit = new Intl.DateTimeFormat("es-AR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(end));
    return { kind: days <= 1 ? "urgent" : "active", text: `Tu ficha básica vence el ${limit}. ${days === 1 ? "Te queda menos de un día" : `Te quedan ${days} días`} para completarla y enviarla a revisión. Si no la enviás, se eliminarán la ficha, sus publicaciones y sus archivos; tu cuenta seguirá activa. Guardar el borrador no renueva el plazo.` };
  }
  function paint(element, data) {
    if (!element) return;
    const value = notice(data);
    element.hidden = !value;
    element.textContent = value?.text || "";
    if (value) element.dataset.kind = value.kind;
    else delete element.dataset.kind;
  }
  globalThis.MidiBasicProfile = Object.freeze({ received, notice, paint });
})();
