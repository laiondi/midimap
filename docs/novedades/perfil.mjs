// Perfil social: los datos de la ficha del mapa y todo lo que la persona publicó en el Feed.
// Lo usan la página del Feed (?perfil=) y MiDi Conecta (al recorrer, en conexiones y en Mi perfil).
// Uso: const perfil = createProfile({ client, root, ficha, mapUrl, initial, top, actions, bottom });
//   initial: datos de la ficha que ya se tienen (se pintan antes de que lleguen los números).
//   top / actions / bottom: HTML extra (por ejemplo, los botones de match de Conecta).
import { categories, towns } from '../conecta/labels.mjs?v=2.8.0';
import { createFeed, videoCard } from './feed.mjs?v=2.9.47';
import { videoPlatform } from './video.mjs?v=2.9.47';

const html = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initialsOf = (name) => name?.trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase() || 'MiDi';
const count = (n) => Number(n || 0).toLocaleString('es-AR');
const photoCache = new Map();

export function createProfile({ client, root, ficha, mapUrl = '../', initial = null, top = '', actions = '', bottom = '', onProfile = null, mapButton = true, mapNewTab = false }) {
  const state = { data: initial ? { ...initial } : null, posts: null, view: 'grid', error: '' };
  let list = null, alive = true;
  root.classList.add('social-profile');

  function header() {
    const p = state.data || {};
    const place = [categories[p.categoria] || '', towns[p.localidad] || ''].filter(Boolean).join(' · ');
    const known = state.posts !== null || typeof p.publicaciones === 'number';
    const posts = typeof p.publicaciones === 'number' ? p.publicaciones : state.posts?.length;
    return `${top}
      <div class="social-head">
        <span class="social-avatar" data-photo="${html(p.foto_ruta || '')}"><span>${html(initialsOf(p.nombre))}</span></span>
        <dl class="social-stats">
          <div><dt>publicaciones</dt><dd>${known ? count(posts) : '–'}</dd></div>
          <div><dt>«me gusta»</dt><dd>${typeof p.megusta === 'number' ? count(p.megusta) : '–'}</dd></div>
        </dl>
      </div>
      <div class="social-info">
        <h2>${html(p.nombre || 'Perfil')}</h2>
        ${place ? `<p class="social-place">${html(place)}</p>` : ''}
        ${p.basica ? '<span class="social-chip">Perfil en construcción</span>' : (p.descripcion ? `<p class="social-bio">${html(p.descripcion)}</p>` : '')}
      </div>
      <div class="social-actions">
        ${mapButton ? `<a class="social-button is-main" href="${html(mapUrl)}#perfil=${html(ficha)}"${mapNewTab ? ' target="_blank" rel="noopener"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>Ver ficha en el mapa</a>` : ''}
        ${actions}
      </div>`;
  }

  function tile(p, index) {
    const tone = `tone-${index % 5}`;
    const likes = `<span class="social-likes"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.4C1.5 7.8 3.6 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.5 3.3 4.3 6.6-1.8 4.8-9.3 9.4-9.3 9.4z"/></svg>${count(p.megusta)}</span>`;
    const label = p.texto.length > 80 ? p.texto.slice(0, 80).trimEnd() + '…' : p.texto;
    const video = videoPlatform(p.video_url) ? '<span class="social-video-mark" aria-label="Tiene video"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></span>' : '';
    const inner = p.imagen_ruta
      ? `<span class="social-tile-photo" data-photo="${html(p.imagen_ruta)}"></span>`
      : `<span class="social-tile-text">${html(label)}</span>`;
    return `<button type="button" class="social-tile ${p.imagen_ruta ? 'has-image' : tone}${p.pendiente ? ' is-pending' : ''}" data-social-post="${html(p.id)}" aria-label="${html('Abrir publicación: ' + label)}">${inner}${video}${likes}</button>`;
  }

  function body() {
    if (state.error) return `<p class="social-empty">${html(state.error)}</p>`;
    if (state.posts === null) return '<p class="social-empty">Cargando publicaciones…</p>';
    if (!state.posts.length) return '<p class="social-empty">Todavía no publicó nada en el Feed.</p>';
    return `<div class="social-grid"${state.view === 'grid' ? '' : ' hidden'}>${state.posts.map(tile).join('')}</div><div class="social-list" data-social="list"${state.view === 'list' ? '' : ' hidden'}></div>`;
  }

  function paint() {
    if (!alive) return;
    const keep = root.querySelector('[data-social="list"]');
    root.innerHTML = `<div class="social-top">${header()}</div>
      <nav class="social-tabs" aria-label="Vista de publicaciones">
        <button type="button" data-social-view="grid" aria-pressed="${state.view === 'grid'}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="3.5" width="7" height="7"/><rect x="13.5" y="3.5" width="7" height="7"/><rect x="3.5" y="13.5" width="7" height="7"/><rect x="13.5" y="13.5" width="7" height="7"/></svg>Publicaciones</button>
        <button type="button" data-social-view="list" aria-pressed="${state.view === 'list'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>Lista</button>
      </nav>
      <div class="social-body">${body()}</div>${bottom}`;
    // La lista (con «me gusta», reportes y borrar) se arma una sola vez y se conserva.
    const slot = root.querySelector('[data-social="list"]');
    if (slot && keep && list) slot.replaceWith(keep), keep.hidden = state.view !== 'list';
    void paintPhotos();
  }

  async function paintPhotos() {
    const targets = [...root.querySelectorAll('.social-top [data-photo], .social-grid [data-photo]')].filter((el) => el.dataset.photo);
    const missing = [...new Set(targets.map((el) => el.dataset.photo))].filter((p) => !photoCache.has(p));
    if (missing.length) {
      try {
        const { data } = await client.storage.from('fotos-fichas').createSignedUrls(missing, 3600);
        for (const row of data || []) if (row.signedUrl) photoCache.set(row.path, row.signedUrl);
      } catch { /* sin foto se ven las iniciales o el color */ }
    }
    for (const el of targets) {
      if (!el.isConnected || el.querySelector('img')) continue;
      const url = photoCache.get(el.dataset.photo);
      if (!url) continue;
      const img = document.createElement('img');
      img.src = url; img.alt = ''; img.loading = 'lazy'; img.decoding = 'async'; img.draggable = false;
      img.addEventListener('error', () => img.remove(), { once: true });
      el.append(img); el.classList.add('has-photo');
    }
  }

  async function openList(postId = null) {
    state.view = 'list'; paint();
    const slot = root.querySelector('[data-social="list"]');
    if (!slot) return;
    if (!list) { list = createFeed({ client, root: slot, mapUrl, ficha, composer: false, onProfile }); await list.refresh(); }
    if (postId && !list.show(postId)) slot.scrollIntoView({ block: 'start' });
  }

  root.addEventListener('click', (event) => {
    const view = event.target.closest('[data-social-view]');
    if (view) { if (view.dataset.socialView === 'list') void openList(); else { state.view = 'grid'; paint(); } return; }
    const post = event.target.closest('[data-social-post]');
    if (post) void openList(post.dataset.socialPost);
  });

  async function load() {
    paint();
    const [profile, posts] = await Promise.all([
      client.rpc('perfil_social', { p_ficha: ficha }),
      client.rpc('muro', { p_antes: null, p_ficha: ficha, p_limite: 60 }),
    ]);
    if (!alive) return;
    if (profile.error || posts.error) { state.error = 'No se pudo cargar el perfil. Revisá la conexión.'; state.posts = state.posts || []; paint(); return; }
    if (!profile.data && !initial) { state.error = 'Este perfil ya no está en el mapa.'; state.posts = []; paint(); return; }
    state.data = { ...(state.data || {}), ...(profile.data || {}) };
    state.posts = posts.data || [];
    paint();
  }

  void load();
  return { destroy: () => { alive = false; }, reload: () => { list = null; state.posts = null; return load(); }, data: () => state.data };
}

export { videoCard };
