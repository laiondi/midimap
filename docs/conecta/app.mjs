import '../basic-profile.js?v=2.9.48';
import { validConfig, messageOf } from './core.mjs?v=2.10.0';
import { html } from './ui.mjs?v=2.10.0';
import { createFeed } from './feed.mjs?v=2.10.0';
import { createProfile } from './profile.mjs?v=2.10.0';
import { createNotifications } from './notifications.mjs?v=2.10.0';
const $ = id => document.getElementById(id);
const uuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value || '');
const state = { session: null, me: null, ready: false, deadline: null, email: '', reported: null, route: null };
let notices = null, noticesKey = null;
let client = null, feed = null, profile = null, profileKey = null, sessionEpoch = 0, authBusy = false;
const following = new Set();
function message(text = '', error = false, id = 'message') {
  const el = $(id); el.textContent = text; el.hidden = !text; el.classList.toggle('error', error); el.setAttribute('role', error ? 'alert' : 'status');
}
async function rpc(name, args) {
  if (!client) throw Error('Red Conecta no está disponible en este momento.');
  if (!navigator.onLine) throw Error('Necesitás conexión para completar esta acción.');
  const { data, error } = await client.rpc(name, args); if (error) throw error; return data;
}
function readRoute() {
  const params = new URLSearchParams(location.search), id = params.get('perfil');
  return uuid(id) ? { view: 'profile', id } : { view: params.get('vista') === 'perfil' ? 'profile' : 'home', id: null };
}
function navigate(view, id = null, replace = false) {
  const url = new URL(location.href); url.search = ''; url.hash = '';
  if (id) url.searchParams.set('perfil', id); else if (view === 'profile') url.searchParams.set('vista', 'perfil');
  history[replace ? 'replaceState' : 'pushState'](null, '', url.pathname + url.search);
  renderRoute(); window.scrollTo({ top: 0, behavior: 'instant' }); $('view-title').focus({ preventScroll: true });
}
function openLogin() {
  if (state.session) { navigate('profile'); return; }
  if (!$('login-dialog').open) $('login-dialog').showModal();
  if (globalThis.MidiCaptcha) void MidiCaptcha.render($('conecta-captcha'));
  ($('code-form').hidden ? $('email') : $('code')).focus();
}
function clearPrivateUI() {
  notices?.destroy(); notices = null; noticesKey = null;
  feed?.destroy(); feed = null; profile?.destroy(); profile = null; profileKey = null;
  $('community-feed').replaceChildren(); $('social-profile').replaceChildren();
  state.me = null; state.deadline = null; state.reported = null; following.clear();
  for (const id of ['report-dialog', 'account-settings-dialog']) if ($(id).open) $(id).close();
}
function adoptSession(session) {
  if (state.session?.user.id !== session?.user.id) { clearPrivateUI(); sessionEpoch++; }
  state.session = session || null;
}
function paintAccount() {
  $('account').textContent = state.session ? 'Mi cuenta' : 'Ingresar';
  $('session-email').textContent = state.session?.user.email || '';
  const admin = state.me?.motivo === 'gestion';
  $('edit-map-profile').hidden = admin; $('manage-map').hidden = !admin;
  document.querySelector('[data-view="profile"]').hidden = admin;
  $('offline').hidden = navigator.onLine;
}
function ensureFeed() {
  if (feed || !client) return;
  feed = createFeed({ client, root: $('community-feed'), mapUrl: '../', onProfile: id => navigate('profile', id), onLogin: openLogin, onFollow: follow, onChange: () => { profile?.destroy(); profile = null; profileKey = null; } });
  void feed.refresh();
}
function renderRoute() {
  state.route = readRoute(); paintAccount();
  $('loading').hidden = state.ready; $('setup').hidden = !state.ready || Boolean(client); $('workspace').hidden = !state.ready || !client;
  if (!state.ready || !client) return;
  const keyForNotices = state.me?.puede ? state.me.ficha : null;
  if (keyForNotices !== noticesKey) { notices?.destroy(); notices = null; noticesKey = keyForNotices; }
  if (keyForNotices && !notices) notices = createNotifications({ client, onProfile: id => navigate('profile', id) });
  ensureFeed();
  const home = state.route.view === 'home';
  $('home-view').hidden = !home; $('profile-view').hidden = home;
  const mine = !state.route.id || state.route.id === state.me?.ficha;
  $('view-title').textContent = home ? 'Inicio' : mine ? 'Mi perfil' : 'Perfil';
  $('view-title').setAttribute('tabindex', '-1');
  $('view-eyebrow').textContent = home ? 'Una comunidad, muchas ideas' : mine ? 'Tu ficha, tu identidad' : 'La comunidad de MiDi';
  for (const button of document.querySelectorAll('[data-view]')) {
    const active = home ? button.dataset.view === 'home' : mine && button.dataset.view === 'profile';
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  $('back-home').hidden = mine;
  globalThis.MidiBasicProfile.paint($('basic-deadline'), !home && mine ? state.deadline : null);
  if (home) return;
  const id = state.route.id || state.me?.ficha;
  if (!id) {
    profile?.destroy(); profile = null; profileKey = null;
    const admin = state.me?.motivo === 'gestion';
    $('social-profile').innerHTML = `<div class="empty"><h2>${admin ? 'Gestioná la comunidad desde el mapa.' : state.session ? 'Tu perfil empieza en el mapa.' : 'Entrá con tu cuenta del mapa.'}</h2><p>${admin ? 'Desde Gestión podés revisar fichas, ofertas laborales y reportes. Las publicaciones también se moderan desde Inicio.' : state.session ? 'Creá o completá tu ficha para publicar y seguir a otros perfiles.' : 'Tu ficha y tus publicaciones van a aparecer acá.'}</p>${state.session ? `<a class="button primary" href="../${admin ? '' : '?mificha'}">${admin ? 'Abrir Gestión' : 'Ir a mi ficha'}</a>` : '<button class="button primary" type="button" data-login>Ingresar</button><a class="feed-link" href="../?sumate">Sumarme al mapa</a>'}</div>`;
    return;
  }
  const key = `${id}:${state.session?.user.id || ''}`;
  if (key !== profileKey || !profile) {
    profile?.destroy(); $('social-profile').replaceChildren(); profileKey = key;
    const root = document.createElement('div'); $('social-profile').append(root);
    profile = createProfile({ client, root, ficha: id, me: state.me, onProfile: next => navigate('profile', next), onLogin: openLogin, onFollow: follow, onReport: openReport, onChange: () => { void profile?.reload(); } });
  }
}
async function refreshSession() {
  if (!client) { state.ready = true; renderRoute(); return; }
  const request = ++sessionEpoch;
  try {
    const { data, error } = await client.auth.getSession(); if (error) throw error;
    if (request !== sessionEpoch) return;
    const previous = state.session?.user.id; adoptSession(data.session);
    const current = sessionEpoch, id = state.session?.user.id;
    const [me, deadline] = id ? await Promise.all([rpc('mi_muro'), rpc('plazo_ficha_basica').catch(() => null)]) : [{ puede: false, motivo: 'sin_sesion' }, null];
    if (current !== sessionEpoch || id !== state.session?.user.id) return;
    const changed = JSON.stringify(me) !== JSON.stringify(state.me);
    state.me = me; state.deadline = globalThis.MidiBasicProfile.received(deadline); state.ready = true;
    if (changed && feed) { feed.destroy(); feed = null; profile?.destroy(); profile = null; profileKey = null; }
    if (id && previous !== id && $('login-dialog').open) $('login-dialog').close();
    renderRoute();
  } catch (error) {
    state.ready = true; renderRoute(); message(messageOf(error), true);
  }
}
async function follow(id, next) {
  if (!state.me?.puede) { openLogin(); return; }
  if (following.has(id)) return;
  const user = state.session?.user.id; following.add(id); markFollowBusy(id, true);
  try {
    const result = await rpc('seguir_ficha', { p_destino: id, p_seguir: next });
    if (state.session?.user.id !== user) return;
    feed?.setFollow(id, result.siguiendo); profile?.setFollow(id, result.siguiendo, result.seguidores);
    message(next ? 'Ahora seguís este perfil.' : 'Dejaste de seguir este perfil.');
  } catch (error) { if (state.session?.user.id === user) message(messageOf(error), true); }
  finally { following.delete(id); markFollowBusy(id, false); }
}
function markFollowBusy(id, busy) {
  for (const el of document.querySelectorAll('[data-feed-follow], [data-profile-follow]')) {
    if (el.dataset.feedFollow === id || (el.hasAttribute('data-profile-follow') && (state.route?.id || state.me?.ficha) === id)) { el.disabled = busy; el.setAttribute('aria-busy', String(busy)); }
  }
}
function openReport(p) {
  if (!state.me?.puede) return openLogin();
  state.reported = p; $('report-name').textContent = p.nombre; $('report-form').reset(); message('', false, 'report-error'); $('report-dialog').showModal();
}
async function report(blockOnly) {
  const p = state.reported; if (!p) return;
  if (blockOnly && !confirm(`¿Bloquear a ${p.nombre}? No van a ver sus publicaciones ni perfiles entre sí en Red Conecta.`)) return;
  const user = state.session?.user.id;
  const buttons = [...$('report-dialog').querySelectorAll('button')]; buttons.forEach(b => b.disabled = true);
  try {
    if (!blockOnly) await rpc('reportar_ficha', { p_destino: p.id, p_motivo: $('reason').value.trim() });
    if (state.session?.user.id !== user) return;
    await rpc('bloquear_ficha', { p_destino: p.id });
    if (state.session?.user.id !== user) return;
    $('report-dialog').close(); state.reported = null; profile?.destroy(); profile = null; profileKey = null;
    navigate('home'); await feed?.refresh(); message(blockOnly ? 'Perfil bloqueado.' : 'Reporte enviado a MiDi. El perfil quedó bloqueado.');
  } catch (error) { message(messageOf(error), true, 'report-error'); }
  finally { buttons.forEach(b => b.disabled = false); }
}
async function authAction(action) {
  if (authBusy) return; authBusy = true; message('', false, 'login-error');
  const buttons = [...$('login-dialog').querySelectorAll('button[type="submit"]')]; buttons.forEach(b => b.disabled = true);
  try { await action(); } catch (error) { message(messageOf(error), true, 'login-error'); }
  finally { authBusy = false; buttons.forEach(b => b.disabled = false); }
}
$('email-form').addEventListener('submit', event => {
  event.preventDefault(); state.email = $('email').value.trim();
  void authAction(async () => {
    const captcha = $('conecta-captcha'); let result;
    try { result = await client.auth.signInWithOtp({ email: state.email, options: { shouldCreateUser: false, captchaToken: globalThis.MidiCaptcha ? await MidiCaptcha.token(captcha) : undefined } }); }
    finally { globalThis.MidiCaptcha?.reset(captcha); }
    if (result.error) throw result.error;
    $('email-form').hidden = true; $('code-form').hidden = false; $('code-destination').textContent = `Enviamos un código a ${state.email}. Revisá también el correo no deseado.`; $('code').focus();
  });
});
$('code-form').addEventListener('submit', event => {
  event.preventDefault(); void authAction(async () => {
    const { error } = await client.auth.verifyOtp({ email: state.email, token: $('code').value.trim(), type: 'email' }); if (error) throw error;
    $('code').value = ''; await refreshSession(); if ($('login-dialog').open) $('login-dialog').close();
  });
});
$('change-email').addEventListener('click', () => { $('code-form').hidden = true; $('email-form').hidden = false; $('code').value = ''; message('', false, 'login-error'); $('email').focus(); });
$('account').addEventListener('click', () => { if (!state.session) openLogin(); else $('account-settings-dialog').showModal(); });
$('logout').addEventListener('click', async () => {
  if (feed?.hasDraft() && !confirm('Tenés una publicación sin enviar. ¿Cerrar sesión y descartar el borrador?')) return;
  try {
    const { error } = await client.auth.signOut({ scope: 'local' }); if (error) throw error;
    adoptSession(null); $('code-form').hidden = true; $('email-form').hidden = false; $('email').value = ''; $('code').value = ''; state.email = '';
    await refreshSession(); navigate('home'); message('Cerraste sesión.');
  } catch (error) { message(messageOf(error), true); }
});
$('refresh').addEventListener('click', async () => {
  if (!client) return; $('refresh').disabled = true;
  try { message(); await refreshSession(); if (state.route.view === 'home') await feed?.refresh(); else await profile?.reload(); }
  finally { $('refresh').disabled = false; }
});
$('back-home').addEventListener('click', () => navigate('home'));
$('report-form').addEventListener('submit', event => { event.preventDefault(); void report(false); });
$('block-only').addEventListener('click', () => { void report(true); });
document.addEventListener('click', event => {
  const button = event.target.closest('button'); if (!button) return;
  if (button.dataset.view) navigate(button.dataset.view);
  if (button.hasAttribute('data-login')) openLogin();
  if (button.dataset.close) $(button.dataset.close).close();
});
window.addEventListener('popstate', renderRoute);
window.addEventListener('offline', paintAccount);
window.addEventListener('online', () => { paintAccount(); void refreshSession(); });
window.addEventListener('focus', () => { if (client && navigator.onLine && !authBusy && !feed?.hasDraft()) void refreshSession(); });
window.addEventListener('beforeunload', event => { if (feed?.hasDraft()) { event.preventDefault(); event.returnValue = ''; } });
function init() {
  const config = typeof midiConfig === 'undefined' ? null : midiConfig;
  if (!validConfig(config) || !globalThis.supabase?.createClient) { state.ready = true; renderRoute(); return; }
  client = globalThis.supabase.createClient(config.supabaseUrl.trim(), config.supabasePublishableKey.trim(), { auth: { storageKey: 'midi.auth.v2', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  client.auth.onAuthStateChange((_event, session) => { adoptSession(session); setTimeout(() => { void refreshSession(); }, 0); });
  void refreshSession();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
