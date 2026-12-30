import { escapeHtml } from './core.mjs?v=2.10.0';
export { escapeHtml as html };
export const initialsOf = name => String(name || 'MiDi').trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
export const emailOf = value => typeof value === 'string' && value.length <= 254 && /^[a-z0-9_+%.-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value) ? value : '';
const paths = {
  home: '<path d="m3 10 9-7 9 7v10H5V10M9 20v-7h6v7"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v2"/>',
  map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3ZM9 3v15m6-12v15"/>',
  photo: '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m4 17 5-5 4 4 3-3 5 5"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', check: '<path d="m5 12 4 4L19 6"/>',
  heart: '<path d="M12 20.5s-7.5-4.6-9.3-9.4C1.5 7.8 3.6 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.5 3.3 4.3 6.6-1.8 4.8-9.3 9.4-9.3 9.4Z"/>',
  arrow: '<path d="M20 12H4m6-6-6 6 6 6"/>', refresh: '<path d="M20 7v5h-5M4 17v-5h5M19 12a7 7 0 0 0-12-5M5 12a7 7 0 0 0 12 5"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>', grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h16"/>'
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.plus}</svg>`;
export function avatar(name, path, cls = '') {
  return `<span class="avatar ${cls}" data-photo="${escapeHtml(path || '')}"><span>${escapeHtml(initialsOf(name))}</span></span>`;
}
// URLs firmadas privadas, con vencimiento; nunca se guardan en localStorage ni en el SW.
export function photoPainter(client, root) {
  const cache = new Map(); let alive = true, epoch = 0;
  return {
    async paint() {
      const current = ++epoch;
      const targets = [...root.querySelectorAll('[data-photo]')].filter(el => el.dataset.photo);
      const missing = [...new Set(targets.map(el => el.dataset.photo))].filter(p => !cache.has(p) || cache.get(p).expires < Date.now());
      if (missing.length) {
        try {
          const { data } = await client.storage.from('fotos-fichas').createSignedUrls(missing, 1200);
          if (!alive || current !== epoch) return;
          for (const row of data || []) if (row.signedUrl && /^https:\/\//.test(row.signedUrl)) cache.set(row.path, { url: row.signedUrl, expires: Date.now() + 18 * 60000 });
        } catch { /* Las iniciales y los textos siguen disponibles. */ }
      }
      if (!alive || current !== epoch) return;
      for (const el of targets) {
        if (!el.isConnected || el.querySelector('img')) continue;
        const url = cache.get(el.dataset.photo)?.url; if (!url) continue;
        const img = document.createElement('img'); img.src = url; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
        img.addEventListener('error', () => { img.remove(); el.classList.remove('has-photo'); if (!el.classList.contains('avatar')) { el.classList.add('photo-unavailable'); const label = document.createElement('span'); label.textContent = 'Imagen no disponible'; el.append(label); } }, { once: true });
        el.append(img); el.classList.add('has-photo');
      }
    },
    destroy() { alive = false; epoch++; cache.clear(); }
  };
}
