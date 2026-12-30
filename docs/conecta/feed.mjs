import '../basic-profile.js?v=2.9.48';
import { icon, avatar, emailOf, photoPainter } from './ui.mjs?v=2.10.0';
// Publicaciones de Red Conecta. Conserva validación, consentimiento y moderación.
// Uso: const feed = createFeed({ client, root, mapUrl }); feed.refresh();
// Opciones: ficha (solo las publicaciones de esa ficha), composer (false = sin formulario),
// onProfile(id) (abre el perfil sin salir de la página; si no está, el nombre lleva a ?perfil=).
import { categories, towns } from './labels.mjs?v=2.10.0';
import { normalizeVideo, videoPlatform } from './video.mjs?v=2.10.0';

const html = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initialsOf = (name) => name?.trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join('').toUpperCase() || 'MiDi';
const CONSENT = 'imagenes-2026-12-01';
const CONSENT_VERSION = '2026-12-01';

function ago(iso) {
  const minutes = Math.max(0, (Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'recién';
  if (minutes < 60) return `hace ${Math.round(minutes)} min`;
  const hours = minutes / 60;
  if (hours < 24) return `hace ${Math.round(hours)} h`;
  const days = Math.round(hours / 24);
  if (days < 7) return days === 1 ? 'ayer' : `hace ${days} días`;
  return new Date(iso).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
}

async function toJpeg(file) {
  if (file.size > 12_000_000 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw Error('Elegí una imagen JPG, PNG o WebP de hasta 12 MB.');
  let image;
  try { image = await createImageBitmap(file); } catch { throw Error('El archivo no se pudo leer como imagen.'); }
  try {
    const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.83));
    if (!blob || blob.size > 1_500_000) throw Error('Elegí una imagen más liviana.');
    return blob;
  } finally { image.close(); }
}

async function errorText(error, fallback) {
  const payload = await error?.context?.json?.().catch(() => null);
  return payload?.error || error?.message || fallback;
}

export function videoCard(url) {
  const platform = videoPlatform(url);
  if (!platform) return '';
  return `<a class="feed-video" href="${html(url)}" target="_blank" rel="noopener noreferrer">
    <span class="feed-video-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"/></svg></span>
    <span><strong>Ver video</strong><small>Se abre en ${html(platform)}</small></span></a>`;
}

export function createFeed({ client, root, mapUrl = '../', ficha = null, composer = true, onProfile = null, onLogin = () => {}, onFollow = null, onChange = () => {}, profileHref = (id) => `./?perfil=${encodeURIComponent(id)}` }) {
  const state = { posts: [], me: null, loading: false, more: false, busy: false, message: '', error: false, image: null, preview: '', reporting: null };
  const photos = photoPainter(client, root), events = new AbortController();
  let epoch = 0, imageEpoch = 0, alive = true;
  state.following = false;

  root.classList.add('feed');
  root.innerHTML = '<div class="feed-composer" data-feed="composer"></div><p class="feed-message" data-feed="message" role="status" hidden></p><div class="feed-heading" data-feed="heading"></div><div class="feed-list" data-feed="list" aria-live="polite"></div><div class="feed-more" data-feed="more"></div>';
  const $ = (name) => root.querySelector(`[data-feed="${name}"]`);

  const say = (text = '', error = false) => { state.message = text; state.error = error; const box = $('message'); box.textContent = text; box.hidden = !text; box.classList.toggle('is-error', error); };

  function paintComposer() {
    const box = $('composer');
    const me = state.me;
    if (!me || !composer) { box.innerHTML = ''; return; }
    if (!me.puede) {
      const text = {
        sin_sesion: `<strong>Tu comunidad creativa</strong><span>Compartí proyectos y seguí a los perfiles que te inspiran.</span><a class="feed-button" href="${html(mapUrl)}?sumate">Sumarme al mapa</a><button class="feed-link" type="button" data-feed-login>Ya tengo cuenta</button>`,
        sin_ficha: `<strong>Para publicar, sumate al mapa</strong><span>Con tu nombre, localidad y rubro ya podés compartir novedades.</span><a class="feed-button" href="${html(mapUrl)}">Ir al mapa</a>`,
        restringida: '<strong>Tu cuenta no puede publicar.</strong><span>Si creés que es un error, escribí a MiDi.</span>',
      }[me.motivo];
      box.innerHTML = text ? `<div class="feed-invite">${text}</div>` : '';
      return;
    }
    const old = $('form');
    const draft = old ? { texto: old.texto.value, video: old.video?.value || '', videoOpen: !$('video').hidden } : null;
    const deadline = globalThis.MidiBasicProfile.notice(state.deadline);
    box.innerHTML = `${deadline ? `<p class="basic-profile-notice" data-kind="${deadline.kind}">${html(deadline.text)} <a class="feed-link" href="${html(mapUrl)}?ingresar">Completar mi ficha</a></p>` : ''}<form class="feed-form" data-feed="form">
      <div class="feed-form-head"><a class="composer-profile" href="${html(profileHref(me.ficha))}" data-feed-profile="${html(me.ficha)}">${avatar(me.nombre, me.foto_ruta)}<span><strong>${html(me.nombre)}</strong><span>${html(categories[me.categoria] || '')}</span><span>${html(towns[me.localidad] || '')}</span>${emailOf(me.correo_publico) ? `<span>${html(me.correo_publico)}</span>` : ''}</span></a></div>
      <label class="sr-only" for="feed-text">¿Qué querés compartir?</label>
      <textarea id="feed-text" name="texto" maxlength="500" rows="3" placeholder="¿Qué querés compartir?" required></textarea>
      <div class="feed-preview" data-feed="preview" hidden></div>
      <div class="feed-video-field" data-feed="video" hidden><label for="feed-video">Link del video <small>YouTube, Vimeo o Instagram</small></label><input id="feed-video" name="video" type="url" inputmode="url" maxlength="300" placeholder="https://youtu.be/…" autocomplete="off"></div>
      <label class="feed-consent" data-feed="consent" hidden><input type="checkbox" name="consent"> <span>Autorizo el análisis automático de mis imágenes antes de publicarlas. Se pide una sola vez.</span></label>
      <div class="feed-form-actions">
        <label class="feed-attach"><input type="file" accept="image/jpeg,image/png,image/webp" data-feed="file">${icon("photo")}<span>Foto</span></label>
        <button type="button" class="feed-attach" data-feed-add-video>${icon("video")}<span>Video</span></button>
        <span class="feed-count" data-feed="count">0/500</span>
        <button class="feed-button" type="submit">Publicar</button>
      </div>
    </form>`;
    if (draft) { $('form').texto.value = draft.texto; $('form').video.value = draft.video; $('video').hidden = !draft.videoOpen; $('count').textContent = `${draft.texto.length}/500`; }
    if (state.preview) { $('preview').innerHTML = `<img src="${state.preview}" alt="Vista previa de la imagen"><button class="feed-link" type="button" data-feed-remove-image>Quitar imagen</button>`; $('preview').hidden = false; $('consent').hidden = state.imagesOk; }
    void paintPhotos();
  }

  function postCard(p) {
    const category = categories[p.categoria] || '';
    const town = towns[p.localidad] || '';
    const canDelete = p.mia || state.me?.modera;
    const canReport = state.me && state.me.motivo !== 'sin_sesion' && !p.mia;
    const reporting = state.reporting === p.id;
    return `<article class="feed-post${p.pendiente ? ' is-pending' : ''}" data-post="${html(p.id)}">
      <header class="feed-post-head">
        <a class="feed-author" href="${html(profileHref(p.ficha))}" data-feed-profile="${html(p.ficha)}">${avatar(p.nombre, p.foto_ruta)}<span><strong>${html(p.nombre)}</strong><small>${html([category, town].filter(Boolean).join(' · '))}</small></span></a>
        <time datetime="${html(p.creada)}">${html(ago(p.creada))}</time>
        ${!p.mia && state.me?.puede ? `<button class="feed-follow${p.lo_sigo ? ' is-on' : ''}" type="button" data-feed-follow="${html(p.ficha)}" aria-pressed="${Boolean(p.lo_sigo)}" aria-label="${html((p.lo_sigo ? 'Dejar de seguir a ' : 'Seguir a ') + p.nombre)}">${icon(p.lo_sigo ? 'check' : 'plus')}</button>` : ''}
      </header>
      ${p.pendiente ? '<p class="feed-pending">En revisión: por ahora solo vos ves esta publicación. MiDi está revisando la imagen.</p>' : ''}
      <p class="feed-text">${html(p.texto)}</p>
      ${p.imagen_ruta ? `<div class="feed-image" data-photo="${html(p.imagen_ruta)}"></div>` : ''}
      ${p.video_url ? videoCard(p.video_url) : ''}
      <footer class="feed-post-foot">
        <button type="button" class="feed-like${p.me_gusta ? ' is-on' : ''}" data-feed-like="${html(p.id)}" aria-pressed="${p.me_gusta ? 'true' : 'false'}" aria-label="Me gusta"${state.me?.motivo === 'gestion' ? ' disabled title="Gestión modera las publicaciones"' : ''}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-9.3-9.4C1.5 7.8 3.6 4.5 7 4.5c2 0 3.6 1.1 5 3 1.4-1.9 3-3 5-3 3.4 0 5.5 3.3 4.3 6.6-1.8 4.8-9.3 9.4-9.3 9.4z"/></svg>
          <span>${Number(p.megusta || 0)}</span>
        </button>
        <a class="feed-link" href="${html(mapUrl)}#perfil=${html(p.ficha)}&desde=feed">Ver ficha</a>
        <span class="feed-spacer"></span>
        ${canReport ? `<button type="button" class="feed-link" data-feed-report="${html(p.id)}">Reportar</button>` : ''}
        ${canDelete ? `<button type="button" class="feed-link is-danger" data-feed-delete="${html(p.id)}">Borrar</button>` : ''}
      </footer>
      ${reporting ? `<form class="feed-report" data-feed-report-form="${html(p.id)}"><label for="feed-report-${html(p.id)}">¿Qué tiene de inadecuado?</label><textarea id="feed-report-${html(p.id)}" minlength="5" maxlength="800" rows="2" required></textarea><div><button class="feed-button" type="submit">Enviar a MiDi</button><button class="feed-link" type="button" data-feed-report-cancel>Cancelar</button></div></form>` : ''}
    </article>`;
  }

  function paintList() {
    const list = $('list');
    $('heading').innerHTML = ficha ? '' : `<div><p class="eyebrow">En qué estamos creando</p><h2>Feed de la comunidad</h2></div><div class="feed-switch" role="group" aria-label="Publicaciones del feed"><button type="button" data-feed-scope="all" aria-pressed="${!state.following}">Comunidad</button>${state.me?.motivo === 'gestion' ? '' : `<button type="button" data-feed-scope="following" aria-pressed="${state.following}">Siguiendo</button>`}</div>`;
    if (state.loading && !state.posts.length) list.innerHTML = '<p class="feed-empty">Cargando publicaciones…</p>';
    else if (!state.posts.length && state.following) list.innerHTML = '<div class="feed-empty"><strong>Tu red empieza con un seguimiento.</strong><span>Seguí perfiles desde Comunidad para ver sus publicaciones acá.</span></div>';
    else if (!state.posts.length) list.innerHTML = ficha ? '<div class="feed-empty"><strong>Todavía no publicó nada.</strong></div>' : '<div class="feed-empty"><strong>Todavía no hay publicaciones.</strong><span>Compartí el primer proyecto de la comunidad.</span></div>';
    else list.innerHTML = state.posts.map(postCard).join('');
    $('more').innerHTML = state.more ? `<button type="button" class="feed-button is-secondary" data-feed-more${state.loading ? ' disabled' : ''}>${state.loading ? 'Cargando…' : 'Ver más'}</button>` : '';
    void paintPhotos();
  }

  const paintPhotos = () => photos.paint();

  async function load(append = false) {
    const current = ++epoch;
    state.loading = true; paintList();
    try {
      const before = append ? state.posts.at(-1)?.creada : null;
      const [{ data: rows, error }, me, deadline] = await Promise.all([
        client.rpc('muro_red', { p_antes: before, p_ultimo: append ? state.posts.at(-1)?.id : null, p_ficha: ficha, p_siguiendo: state.following, p_limite: 20 }),
        append ? Promise.resolve({ data: state.me }) : client.auth.getSession().then(({ data }) => data.session ? client.rpc('mi_muro') : { data: { puede: false, motivo: 'sin_sesion' } }),
        append ? Promise.resolve({ data: null }) : client.auth.getSession().then(({ data }) => data.session ? client.rpc('plazo_ficha_basica') : { data: null }),
      ]);
      if (!alive || current !== epoch) return;
      if (error || me.error) throw error || me.error;
      if (!append) { state.me = me.data || { puede: false, motivo: 'sin_sesion' }; state.deadline = globalThis.MidiBasicProfile.received(deadline.data); paintComposer(); }
      state.posts = append ? [...new Map([...state.posts, ...(rows || [])].map(p => [p.id, p])).values()] : (rows || []);
      say();
      state.more = (rows || []).length === 20;
    } catch (error) {
      if (current === epoch) say(error?.code === 'PGRST202' ? 'Red Conecta necesita la actualización de la base de datos. Avisale a MiDi.' : await errorText(error, 'No se pudieron cargar las publicaciones.'), true);
    } finally {
      if (alive && current === epoch) { state.loading = false; paintList(); }
    }
  }

  async function setImage(file) {
    const request = ++imageEpoch;
    if (!alive) return;
    const preview = $('preview');
    if (!file) { state.processing = false; state.image = null; if (state.preview) URL.revokeObjectURL(state.preview); state.preview = ''; preview.hidden = true; preview.innerHTML = ''; $('consent').hidden = true; const button = $('form')?.querySelector('button[type=submit]'); if (button) button.disabled = state.busy; return; }
    state.processing = true; state.image = null;
    if (state.preview) URL.revokeObjectURL(state.preview); state.preview = ''; preview.innerHTML = ''; preview.hidden = true;
    const submit = $('form')?.querySelector('button[type=submit]'); if (submit) submit.disabled = true;
    // La autorización se pide una sola vez por cuenta.
    if (state.imagesOk === undefined) {
      try {
        const { data } = await client.rpc('mi_consentimiento', { p_documento: 'imagenes', p_version: CONSENT_VERSION });
        state.imagesOk = data === true;
      } catch { state.imagesOk = false; }
    }
    try {
      const image = await toJpeg(file);
      if (!alive || request !== imageEpoch) return;
      state.image = image;
      state.preview && URL.revokeObjectURL(state.preview);
      state.preview = URL.createObjectURL(state.image);
      preview.innerHTML = `<img src="${state.preview}" alt="Vista previa de la imagen"><button type="button" class="feed-link" data-feed-remove-image>Quitar imagen</button>`;
      preview.hidden = false;
      $('consent').hidden = state.imagesOk;
      say(state.imagesOk ? 'La imagen se analiza automáticamente antes de publicarse.' : '');
    } catch (error) {
      if (alive && request === imageEpoch) { state.image = null; say(error.message, true); }
    } finally {
      if (alive && request === imageEpoch) { state.processing = false; const button = $('form')?.querySelector('button[type=submit]'); if (button) button.disabled = state.busy; }
    }
  }

  async function publish(form) {
    if (state.busy || state.processing || !alive) return;
    const texto = form.texto.value.trim();
    if (!texto) return say('Escribí algo para publicar.', true);
    if (state.image && !state.imagesOk && !form.consent.checked) return say('Para publicar con imagen, marcá la autorización del análisis. Se pide una sola vez.', true);
    const videoText = form.video?.value.trim() || '';
    const video = videoText ? normalizeVideo(videoText) : null;
    if (videoText && !video) return say('El link del video tiene que ser de YouTube, Vimeo o Instagram.', true);
    state.busy = true; form.querySelector('button[type=submit]').disabled = true; say('Publicando…');
    try {
      let imagen = null;
      if (state.image) {
        if (!state.imagesOk) {
          const { error: consentError } = await client.rpc('registrar_consentimiento', { p_documento: 'imagenes', p_version: CONSENT_VERSION });
          if (!alive) return;
          if (consentError) throw Error('No se pudo guardar la autorización. Probá de nuevo.');
          state.imagesOk = true; $('consent').hidden = true;
        }
        const { data, error } = await client.functions.invoke('subir-foto', {
          body: state.image, headers: { 'Content-Type': 'image/jpeg', 'x-midi-imagen': 'muro', 'x-midi-consentimiento': CONSENT },
        });
        if (!alive) return;
        if (error) throw Error(await errorText(error, 'No se pudo subir la imagen.'));
        imagen = data?.path;
      }
      if (!alive) return;
      const { error } = await client.functions.invoke('novedades', { body: { accion: 'publicar', texto, imagen, video } });
      if (!alive) return;
      if (error) throw Error(await errorText(error, 'No se pudo publicar.'));
      form.reset(); await setImage(null); $('count').textContent = '0/500'; $('video').hidden = true;
      await load();
      say('¡Publicado! Si la imagen necesita revisión, por ahora solo vos vas a verla.'); onChange();
    } catch (error) {
      if (alive) say(error.message, true);
    } finally {
      state.busy = false;
      const button = root.querySelector('.feed-form button[type=submit]');
      if (alive && button) button.disabled = false;
    }
  }

  root.addEventListener('input', (event) => {
    if (event.target.name === 'texto') $('count').textContent = `${event.target.value.length}/500`;
  }, { signal: events.signal });
  root.addEventListener('change', (event) => {
    if (event.target.matches('[data-feed="file"]')) void setImage(event.target.files?.[0] || null);
  }, { signal: events.signal });
  root.addEventListener('submit', (event) => {
    event.preventDefault();
    if (event.target.matches('[data-feed="form"]')) void publish(event.target);
    const reportForm = event.target.closest('[data-feed-report-form]');
    if (reportForm) void report(reportForm.dataset.feedReportForm, reportForm.querySelector('textarea').value.trim());
  }, { signal: events.signal });
  root.addEventListener('click', (event) => {
    if (event.target.closest('[data-feed-login]')) return onLogin();
    const scope = event.target.closest('[data-feed-scope]');
    if (scope) { if (scope.dataset.feedScope === 'following' && !state.me?.puede) { say('Ingresá con tu ficha para ver a quienes seguís.', true); onLogin(); return; } state.following = scope.dataset.feedScope === 'following'; state.posts = []; void load(); return; }
    const follow = event.target.closest('[data-feed-follow]');
    if (follow && onFollow) { const post = state.posts.find(p => p.ficha === follow.dataset.feedFollow); if (post) void onFollow(post.ficha, !post.lo_sigo); return; }
    const author = event.target.closest('[data-feed-profile]');
    if (author && onProfile) { event.preventDefault(); onProfile(author.dataset.feedProfile); return; }
    if (event.target.closest('[data-feed-add-video]')) { const box = $('video'); box.hidden = !box.hidden; if (!box.hidden) box.querySelector('input').focus(); return; }
    const like = event.target.closest('[data-feed-like]');
    if (like) return void toggleLike(like.dataset.feedLike);
    const del = event.target.closest('[data-feed-delete]');
    if (del) return void remove(del.dataset.feedDelete);
    const rep = event.target.closest('[data-feed-report]');
    if (rep) { state.reporting = rep.dataset.feedReport; paintList(); root.querySelector('[data-feed-report-form] textarea')?.focus(); return; }
    if (event.target.closest('[data-feed-report-cancel]')) { state.reporting = null; paintList(); return; }
    if (event.target.closest('[data-feed-remove-image]')) { const input = $('file'); if (input) input.value = ''; void setImage(null); return; }
    if (event.target.closest('[data-feed-more]') && !state.loading) void load(true);
  }, { signal: events.signal });

  async function toggleLike(id) {
    if (!state.me?.puede) { say('Necesitás ingresar con tu ficha para marcar «me gusta».', true); onLogin(); return; }
    const post = state.posts.find((p) => p.id === id);
    if (!post) return;
    try {
      const { data, error } = await client.rpc('alternar_megusta', { p_id: id });
      if (!alive) return;
      if (error) throw error;
      post.me_gusta = data.me_gusta; post.megusta = data.megusta; paintList();
    } catch (error) { if (alive) say(await errorText(error, 'No se pudo marcar «me gusta».'), true); }
  }

  async function remove(id) {
    if (!confirm('¿Borrar esta publicación? No se puede deshacer.')) return;
    try {
      const { error } = await client.functions.invoke('novedades', { body: { accion: 'borrar', id } });
      if (!alive) return;
      if (error) throw Error(await errorText(error, 'No se pudo borrar.'));
      state.posts = state.posts.filter((p) => p.id !== id); paintList(); say('Publicación borrada.'); onChange();
    } catch (error) { if (alive) say(error.message, true); }
  }

  async function report(id, motivo) {
    const post = state.posts.find((p) => p.id === id);
    if (!post) return;
    if (motivo.length < 5) return say('Contanos el motivo en al menos 5 caracteres.', true);
    try {
      const { error } = await client.rpc('reportar_contenido', { p_ficha: post.ficha, p_motivo: `Publicación del muro: «${post.texto.slice(0, 120)}». Motivo: ${motivo}` });
      if (!alive) return;
      if (error) throw error;
      state.reporting = null; paintList(); say('Gracias. MiDi va a revisar la publicación.');
    } catch (error) { if (alive) say(await errorText(error, 'No se pudo enviar el reporte.'), true); }
  }

  // Una visita al Feed por pestaña y por día (anónima).
  function countVisit() {
    try {
      const today = new Date().toISOString().slice(0, 10);
      if (sessionStorage.getItem('midi.feed.visita') === today) return;
      sessionStorage.setItem('midi.feed.visita', today);
    } catch { /* sin almacenamiento: se cuenta igual */ }
    client.rpc('registrar_metrica', { p_evento: 'feed_visita', p_ficha: null }).then(() => {}, () => {});
  }

  return {
    destroy: () => { alive = false; epoch++; imageEpoch++; events.abort(); photos.destroy(); if (state.preview) URL.revokeObjectURL(state.preview); },
    setFollow: (id, following) => { for (const p of state.posts) if (p.ficha === id) p.lo_sigo = following; if (state.following && !following) state.posts = state.posts.filter(p => p.ficha !== id); paintList(); },
    hasDraft: () => Boolean($('form')?.texto.value.trim() || state.image || $('form')?.video.value.trim()),
    refresh: () => { if (!ficha) countVisit(); state.imagesOk = undefined; return load(false); },
    // Lleva a una publicación de la lista (desde la grilla del perfil).
    open: async (id) => { while (alive && !state.posts.some(p => p.id === id) && state.more && !state.loading) { const length = state.posts.length; await load(true); if (state.posts.length === length) break; } if (!alive) return; const el = root.querySelector(`[data-post="${CSS.escape(id)}"]`); el?.scrollIntoView({ block: 'center', behavior: 'instant' }); },
    show: (id) => { const el = root.querySelector(`[data-post="${CSS.escape(id)}"]`); if (el) { el.scrollIntoView({ block: 'start' }); el.classList.add('is-highlight'); setTimeout(() => el.classList.remove('is-highlight'), 1600); } return !!el; },
  };
}
