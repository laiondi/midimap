import { categories, towns } from './labels.mjs?v=2.10.0';
import { createFeed } from './feed.mjs?v=2.10.0';
import { videoPlatform } from './video.mjs?v=2.10.0';
import { html, avatar, emailOf, icon, photoPainter } from './ui.mjs?v=2.10.0';
const count = n => Number(n || 0).toLocaleString('es-AR');

export function createProfile({ client, root, ficha, me = null, mapUrl = '../', onProfile, onLogin, onFollow, onReport, onChange = () => {} }) {
  const state = { data: null, posts: [], loading: true, more: false, error: '', view: 'grid' };
  const photos = photoPainter(client, root), events = new AbortController();
  let alive = true, epoch = 0, list = null;
  root.classList.add('social-profile');

  function header() {
    const p = state.data;
    const mine = Boolean(p.es_mio);
    const mail = emailOf(p.correo_publico);
    return `<div class="social-top"><div class="social-head">${avatar(p.nombre, p.foto_ruta, 'social-avatar')}
      <dl class="social-stats"><div><dd>${count(p.publicaciones)}</dd><dt>${p.publicaciones === 1 ? 'Publicación' : 'Publicaciones'}</dt></div><div><dd>${count(p.seguidores)}</dd><dt>${p.seguidores === 1 ? 'Seguidor' : 'Seguidores'}</dt></div></dl></div>
      <div class="social-info"><h2>${html(p.nombre)}</h2><p>${html(categories[p.categoria] || '')}</p><p>${html(towns[p.localidad] || '')}${p.localidad ? ', Misiones' : ''}</p>
      ${mail ? `<a class="social-email" href="mailto:${html(mail)}">${html(mail)}</a>` : ''}
      ${p.basica ? '<span class="social-chip">Perfil en construcción</span>' : p.descripcion ? `<p class="social-bio">${html(p.descripcion)}</p>` : ''}</div>
      ${!mine && me?.puede ? `<button class="button primary follow-profile${p.lo_sigo ? ' is-following' : ''}" type="button" data-profile-follow aria-pressed="${Boolean(p.lo_sigo)}">${icon(p.lo_sigo ? 'check' : 'plus')}<span>${p.lo_sigo ? 'Siguiendo' : 'Seguir'}</span></button>` : !mine && me?.motivo !== 'gestion' ? '<button class="button primary follow-profile" type="button" data-profile-login>Ingresá para seguir</button>' : ''}
      <div class="social-actions">${mine ? `<a class="button secondary" href="${html(mapUrl)}?mificha">Editar mi ficha</a>` : `<a class="feed-link" href="${html(mapUrl)}#perfil=${html(ficha)}&desde=feed">Ver ficha en el mapa</a>`}
        ${!mine && me?.puede ? '<button class="feed-link" type="button" data-profile-report>Reportar o bloquear</button>' : ''}</div></div>`;
  }
  function tile(p) {
    const label = String(p.texto || '').slice(0, 100);
    return `<button class="social-tile${p.imagen_ruta ? ' has-image' : ' has-text'}" type="button" data-social-post="${html(p.id)}" aria-label="${html('Abrir publicación: ' + label)}">
      ${p.imagen_ruta ? `<span class="social-tile-photo" data-photo="${html(p.imagen_ruta)}"></span>` : `<span class="social-tile-text">${html(label)}</span>`}
      ${videoPlatform(p.video_url) ? `<span class="social-video-mark">${icon('video')}<span class="sr-only">Con video</span></span>` : ''}
      ${p.pendiente ? '<span class="social-pending">En revisión</span>' : ''}</button>`;
  }
  function paint() {
    if (!alive) return;
    const keep = root.querySelector('[data-profile-list]');
    if (!state.data) {
      root.innerHTML = `<div class="empty"><h2>${state.loading ? 'Cargando perfil…' : 'Perfil no disponible'}</h2><p>${html(state.error || 'Este perfil puede haberse retirado del mapa.')}</p>${state.error ? '<button class="button secondary" data-profile-retry type="button">Reintentar</button>' : ''}</div>`;
      return;
    }
    root.innerHTML = `${header()}<section class="social-publications" aria-label="Publicaciones del perfil"><div class="social-grid-heading"><h3>Publicaciones</h3><div class="social-tabs" role="group" aria-label="Vista de publicaciones"><button type="button" data-social-view="grid" aria-pressed="${state.view === 'grid'}" aria-label="Ver cuadrícula">${icon('grid')}</button><button type="button" data-social-view="list" aria-pressed="${state.view === 'list'}" aria-label="Ver lista">${icon('list')}</button></div></div>
      <p class="feed-message is-error" role="alert"${state.error ? '' : ' hidden'}>${html(state.error)}</p>
      <div class="social-grid"${state.view === 'grid' ? '' : ' hidden'}>${state.posts.map(tile).join('')}</div>
      ${!state.posts.length && !state.loading ? `<div class="feed-empty"><strong>${state.data.es_mio ? 'Tus proyectos empiezan acá.' : 'Todavía no hay publicaciones.'}</strong><span>${state.data.es_mio ? 'Compartí una foto, una idea o un video desde Inicio.' : 'Volvé más adelante para ver qué comparte.'}</span></div>` : ''}
      <div class="social-more"${state.view === 'grid' && state.more ? '' : ' hidden'}><button class="button secondary" type="button" data-profile-more${state.loading ? ' disabled' : ''}>${state.loading ? 'Cargando…' : 'Ver más publicaciones'}</button></div>
      <div data-profile-list${state.view === 'list' ? '' : ' hidden'}></div></section>`;
    if (keep && list) { keep.hidden = state.view !== 'list'; root.querySelector('[data-profile-list]').replaceWith(keep); }
    void photos.paint();
  }
  async function load(append = false) {
    const request = ++epoch; state.loading = true; paint();
    try {
      const cursor = append ? state.posts.at(-1) : null;
      const [profile, posts] = await Promise.all([
        append ? { data: state.data } : client.rpc('perfil_social', { p_ficha: ficha }),
        client.rpc('muro_red', { p_antes: cursor?.creada || null, p_ultimo: cursor?.id || null, p_ficha: ficha, p_siguiendo: false, p_limite: 30 })
      ]);
      if (!alive || request !== epoch) return;
      if (profile.error || posts.error) throw profile.error || posts.error;
      state.data = profile.data;
      state.posts = append ? [...new Map([...state.posts, ...(posts.data || [])].map(p => [p.id, p])).values()] : (posts.data || []);
      state.more = (posts.data || []).length === 30; state.error = '';
    } catch { if (alive && request === epoch) state.error = 'No se pudo cargar el perfil. Revisá la conexión y reintentá.'; }
    finally { if (alive && request === epoch) { state.loading = false; paint(); } }
  }
  async function openList(postId = null) {
    state.view = 'list'; paint();
    if (!list) {
      list = createFeed({ client, root: root.querySelector('[data-profile-list]'), ficha, mapUrl, composer: false, onProfile, onLogin, onFollow, onChange });
      await list.refresh();
    }
    if (postId && alive) await list.open(postId);
  }
  root.addEventListener('click', event => {
    if (event.target.closest('[data-profile-retry]')) void load();
    if (event.target.closest('[data-profile-more]') && !state.loading) void load(true);
    if (event.target.closest('[data-profile-follow]') && onFollow) void onFollow(ficha, !state.data.lo_sigo);
    if (event.target.closest('[data-profile-login]')) onLogin?.();
    if (event.target.closest('[data-profile-report]')) onReport?.(state.data);
    const view = event.target.closest('[data-social-view]');
    if (view) { if (view.dataset.socialView === 'list') void openList(); else { state.view = 'grid'; paint(); } }
    const post = event.target.closest('[data-social-post]'); if (post) void openList(post.dataset.socialPost);
  }, { signal: events.signal });
  void load();
  return {
    destroy() { alive = false; epoch++; events.abort(); photos.destroy(); list?.destroy(); },
    setFollow(id, following, followers) { if (id === ficha && state.data) { state.data.lo_sigo = following; state.data.seguidores = followers; paint(); } list?.setFollow(id, following); },
    reload() { list?.destroy(); list = null; return load(); }
  };
}
