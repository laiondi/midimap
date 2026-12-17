import { createFeed } from './feed.mjs?v=2.9.47';
import { createProfile } from './perfil.mjs?v=2.9.47';

const config = typeof midiConfig === 'undefined' ? null : midiConfig;
const valid = (() => { try { return new URL(config?.supabaseUrl?.trim()).protocol === 'https:' && /^sb_publishable_[\w-]+$/.test(config?.supabasePublishableKey?.trim()); } catch { return false; } })();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const profileId = new URLSearchParams(location.search).get('perfil');

if (!valid || !globalThis.supabase?.createClient) {
  document.getElementById('setup').hidden = false;
} else {
  // Misma sesión que el mapa y Conecta.
  const client = globalThis.supabase.createClient(config.supabaseUrl.trim(), config.supabasePublishableKey.trim(),
    { auth: { storageKey: 'midi.auth.v2', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  if (profileId && UUID.test(profileId)) {
    // Perfil de una ficha: sus datos y todo lo que publicó.
    document.getElementById('news-heading').hidden = true;
    document.getElementById('profile-back').hidden = false;
    document.title = 'Perfil · Feed · Mapa Creativo de Misiones';
    const profile = createProfile({ client, root: document.getElementById('feed'), ficha: profileId.toLowerCase(), mapUrl: '../' });
    const name = setInterval(() => { const n = profile.data()?.nombre; if (n) { document.title = `${n} · Feed · Mapa Creativo de Misiones`; clearInterval(name); } }, 400);
    setTimeout(() => clearInterval(name), 10000);
  } else {
    const feed = createFeed({ client, root: document.getElementById('feed'), mapUrl: '../' });
    void feed.refresh();
    client.auth.onAuthStateChange((event) => { if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') void feed.refresh(); });
  }
}
