// Links de video del Feed: solo YouTube, Vimeo e Instagram. MiDi no incrusta el video:
// muestra una tarjeta que lo abre en la plataforma. (La función "novedades" repite esta misma regla.)

export function normalizeVideo(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || (url.port && url.port !== '443')) return null;
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const yt = /^[A-Za-z0-9_-]{11}$/;
  if (host === 'youtube.com' || host === 'music.youtube.com') {
    if (parts[0] === 'watch' && yt.test(url.searchParams.get('v') || '')) return 'https://www.youtube.com/watch?v=' + url.searchParams.get('v');
    if (['shorts', 'live', 'embed'].includes(parts[0]) && yt.test(parts[1] || '')) {
      return parts[0] === 'shorts' ? 'https://www.youtube.com/shorts/' + parts[1] : 'https://www.youtube.com/watch?v=' + parts[1];
    }
    return null;
  }
  if (host === 'youtu.be') return yt.test(parts[0] || '') ? 'https://www.youtube.com/watch?v=' + parts[0] : null;
  if (host === 'vimeo.com') {
    const id = parts.find((part) => /^[0-9]{1,12}$/.test(part));
    return id ? 'https://vimeo.com/' + id : null;
  }
  if (host === 'instagram.com') {
    const kind = parts[0] === 'reels' ? 'reel' : parts[0];
    if (['p', 'reel', 'tv'].includes(kind) && /^[A-Za-z0-9_-]{5,40}$/.test(parts[1] || '')) return `https://www.instagram.com/${kind}/${parts[1]}/`;
    return null;
  }
  return null;
}

// Solo acepta los links ya normalizados que guarda el servidor.
const SAFE = /^https:\/\/(www\.youtube\.com\/(watch\?v=|shorts\/)[A-Za-z0-9_-]{11}|vimeo\.com\/[0-9]{1,12}|www\.instagram\.com\/(p|reel|tv)\/[A-Za-z0-9_-]{5,40}\/)$/;

export function videoPlatform(url) {
  if (!SAFE.test(url || '')) return null;
  if (url.includes('youtube.com')) return 'YouTube';
  if (url.includes('vimeo.com')) return 'Vimeo';
  return 'Instagram';
}
