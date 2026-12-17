import { createFeed } from './feed.mjs?v=2.9.46';

const config = typeof midiConfig === 'undefined' ? null : midiConfig;
const valid = (() => { try { return new URL(config?.supabaseUrl?.trim()).protocol === 'https:' && /^sb_publishable_[\w-]+$/.test(config?.supabasePublishableKey?.trim()); } catch { return false; } })();
if (!valid || !globalThis.supabase?.createClient) {
  document.getElementById('setup').hidden = false;
} else {
  // Misma sesión que el mapa y Conecta.
  const client = globalThis.supabase.createClient(config.supabaseUrl.trim(), config.supabasePublishableKey.trim(),
    { auth: { storageKey: 'midi.auth.v2', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  const feed = createFeed({ client, root: document.getElementById('feed'), mapUrl: '../' });
  void feed.refresh();
  client.auth.onAuthStateChange((event) => { if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') void feed.refresh(); });
}
