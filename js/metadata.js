// ==========================================
// LIVE "NOW PLAYING" RADIO METADATA POLLER
// Verified CORS-enabled endpoints only (ACAO: *)
// ==========================================

import { sanitizeUrl } from './utils.js';

const POLL_INTERVAL_MS = 25000;

export function createMetadataPoller({ onUpdate }) {
  let timerId = null;
  let controller = null;
  let activeKey = '';
  let somaCache = { at: 0, channels: [] };

  function stop() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    if (controller) {
      try { controller.abort(); } catch (_) {}
      controller = null;
    }
    activeKey = '';
  }

  async function fetchJson(url, signal) {
    const res = await fetch(url, { signal, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  function parseArtistTitle(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return { artist: '', title: '' };
    const idx = text.indexOf(' - ');
    if (idx > 0) {
      return {
        artist: text.slice(0, idx).trim(),
        title: text.slice(idx + 3).trim()
      };
    }
    return { artist: '', title: text };
  }

  async function fetchForStation(rec, signal) {
    const meta = rec && rec.liveMeta;
    if (!meta || !meta.provider) return null;

    if (meta.provider === 'azuracast' && meta.url) {
      const data = await fetchJson(meta.url, signal);
      const song = data && data.now_playing && data.now_playing.song;
      if (!song || !song.title) return null;
      return {
        title: String(song.title).trim(),
        artist: String(song.artist || '').trim(),
        art: sanitizeUrl(song.art, { requireHttps: true })
      };
    }

    if (meta.provider === 'somafm' && meta.channelId) {
      let channels = somaCache.channels;
      if (!channels.length || (Date.now() - somaCache.at) > 20000) {
        const data = await fetchJson('https://somafm.com/channels.json', signal);
        channels = Array.isArray(data && data.channels) ? data.channels : [];
        somaCache = { at: Date.now(), channels };
      }
      const ch = channels.find(c => c && c.id === meta.channelId);
      if (!ch || !ch.lastPlaying) return null;
      const { artist, title } = parseArtistTitle(ch.lastPlaying);
      if (!title) return null;
      return {
        title,
        artist,
        art: sanitizeUrl(ch.largeimage || ch.image || '', { requireHttps: true })
      };
    }

    if (meta.provider === 'fip' && meta.stationId) {
      const data = await fetchJson(`https://api.radiofrance.fr/livemeta/pull/${meta.stationId}`, signal);
      const firstKey = data && data.levels && data.levels[0] && Array.isArray(data.levels[0].items)
        ? data.levels[0].items[0]
        : null;
      const step = firstKey && data.steps ? data.steps[firstKey] : null;
      if (!step || !step.title) return null;
      return {
        title: String(step.title).trim(),
        artist: String(step.authors || '').trim(),
        art: sanitizeUrl(step.visual || '', { requireHttps: true })
      };
    }

    return null;
  }

  async function pollOnce(rec) {
    if (!rec || !rec.liveMeta || document.hidden) return;
    const reqKey = rec.id;
    if (controller) {
      try { controller.abort(); } catch (_) {}
    }
    controller = new AbortController();
    const sig = controller.signal;
    try {
      const info = await fetchForStation(rec, sig);
      if (sig.aborted || activeKey !== reqKey || !info || !info.title) return;
      onUpdate(rec.id, info);
    } catch (_) {
      // Fail silently — keep station's default title/cover intact
    }
  }

  function start(rec) {
    stop();
    if (!rec || rec.type !== 'stream' || !rec.liveMeta) return;
    activeKey = rec.id;
    pollOnce(rec);
    timerId = setInterval(() => {
      if (activeKey === rec.id && !document.hidden) {
        pollOnce(rec);
      }
    }, POLL_INTERVAL_MS);
  }

  return { start, stop };
}
