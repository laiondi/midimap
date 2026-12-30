import { html, avatar, photoPainter } from './ui.mjs?v=2.10.0';

export function createNotifications({ client, onProfile }) {
  const button = document.getElementById('red-notifications-button');
  const badge = document.getElementById('red-notifications-count');
  const dialog = document.getElementById('notifications-dialog');
  const list = document.getElementById('notifications-list');
  const status = document.getElementById('notifications-status');
  const events = new AbortController(), photos = photoPainter(client, list);
  let alive = true, epoch = 0, pending = 0, rows = [];
  button.hidden = false;
  function paintBadge() {
    badge.hidden = pending === 0; badge.textContent = pending > 99 ? '99+' : String(pending);
    button.setAttribute('aria-label', pending ? `Notificaciones, ${pending} sin leer` : 'Notificaciones');
  }
  function paint() {
    list.innerHTML = rows.length ? rows.map(n => `<button class="notification-item${n.leida_en ? '' : ' is-unread'}" type="button" data-notification-profile="${html(n.actor)}">
      ${avatar(n.nombre, n.foto_ruta)}<span><strong>${html(n.nombre)}</strong> comenzó a seguirte.<small>${html(new Date(n.creada).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' }))} · Ver perfil</small></span>${n.leida_en ? '' : '<i aria-label="Sin leer"></i>'}</button>`).join('') : '<div class="notification-empty"><strong>Todavía no hay avisos.</strong><p>Cuando alguien te siga, lo vas a encontrar acá.</p></div>';
    void photos.paint();
  }
  async function refresh(markRead = false) {
    if (!alive || !navigator.onLine) return;
    const request = ++epoch;
    if (dialog.open) { status.hidden = false; status.textContent = 'Actualizando…'; }
    try {
      const { data, error } = await client.rpc('notificaciones_red', { p_limite: 50 });
      if (!alive || request !== epoch) return;
      if (error) throw error;
      pending = Number(data?.pendientes || 0); rows = data?.items || []; paintBadge(); paint();
      const ids = rows.filter(n => !n.leida_en).map(n => n.id);
      if (markRead && dialog.open && ids.length) {
        const marked = await client.rpc('marcar_notificaciones_red', { p_ids: ids });
        if (!alive || request !== epoch) return;
        if (marked.error) throw marked.error;
        pending = Math.max(0, pending - Number(marked.data || 0));
        rows = rows.map(n => ids.includes(n.id) ? { ...n, leida_en: new Date().toISOString() } : n);
        paintBadge(); paint();
      }
      status.hidden = true; status.textContent = '';
    } catch {
      if (!alive || request !== epoch) return;
      status.hidden = false; status.textContent = 'No se pudieron actualizar los avisos. Probá con Actualizar.';
    }
  }
  button.addEventListener('click', () => { dialog.showModal(); paint(); void refresh(true); }, { signal: events.signal });
  document.getElementById('notifications-refresh').addEventListener('click', () => { void refresh(true); }, { signal: events.signal });
  list.addEventListener('click', event => {
    const profile = event.target.closest('[data-notification-profile]');
    if (profile) { dialog.close(); onProfile(profile.dataset.notificationProfile); }
  }, { signal: events.signal });
  const poll = () => { if (!document.hidden && navigator.onLine) void refresh(dialog.open); };
  const timer = setInterval(poll, 30000);
  window.addEventListener('focus', poll, { signal: events.signal });
  window.addEventListener('online', poll, { signal: events.signal });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); }, { signal: events.signal });
  void refresh();
  return {
    refresh,
    destroy() { alive = false; epoch++; clearInterval(timer); events.abort(); photos.destroy(); button.hidden = true; badge.hidden = true; list.replaceChildren(); status.hidden = true; if (dialog.open) dialog.close(); }
  };
}
