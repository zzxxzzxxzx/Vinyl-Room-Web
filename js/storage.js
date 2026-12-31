// ==========================================
// PERSISTENCE: localStorage, IndexedDB & Shareable Presets
// ==========================================

import { clamp, sanitizeUrl } from './utils.js';
import { COVERS, VINYL_FINISHES, EQ_PRESETS, BACKDROP_PRESETS } from './stations.js';

export const PREFS_KEY = 'vinyl_room_prefs';
export const CUSTOM_STATIONS_KEY = 'vinyl_custom_stations_v1';
const IDB_NAME = 'vinyl_room_local_db';
const IDB_VERSION = 1;
const IDB_STORE = 'tracks';

function openLocalDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function saveLocalTrackToDb(track) {
  const db = await openLocalDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(track);
    tx.oncomplete = () => { db.close(); resolve(true); };
    tx.onerror = () => { const err = tx.error; db.close(); reject(err); };
    tx.onabort = () => { const err = tx.error; db.close(); reject(err); };
  });
}

export async function loadLocalTracksFromDb() {
  try {
    const db = await openLocalDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        db.close();
        const rows = Array.isArray(req.result) ? req.result : [];
        rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        resolve(rows);
      };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  } catch (_) {
    return [];
  }
}

export async function deleteLocalTrackFromDb(id) {
  try {
    const db = await openLocalDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => { db.close(); resolve(false); };
    });
  } catch (_) {
    return false;
  }
}

export function loadPrefsRaw() {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

export function savePrefsData(state) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({
      activeRecordId: state.activeRecordId || '',
      musicVolume: clamp(state.volumes.music, 0, 1),
      vizMode: state.vizMode,
      liquidGlass: state.liquidGlass,
      glassClarity: state.glassClarity,
      eqPreset: state.eqPreset,
      customEq: state.customEq,
      pitchPercent: state.pitchPercent,
      rpm: state.rpm,
      vinylFinish: state.vinylFinish,
      repeatMode: state.repeatMode,
      shuffle: Boolean(state.shuffle),
      autoReconnect: state.autoReconnect,
      dynamicColorSync: state.dynamicColorSync,
      themeMode: state.themeMode,
      backdropPreset: state.backdropPreset,
      backdropDim: state.backdropDim,
      idleDimSec: state.idleDimSec,
      customCollections: state.customCollections,
      stationCollections: state.stationCollections,
      crossfadeSec: state.crossfadeSec,
      needleDrop: state.needleDrop,
      ambience: state.ambience,
      favorites: Array.from(state.favorites),
      pomodoro: state.pomodoro
    }));
  } catch (_) {}
}

export function sanitizeCustomStation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim().slice(0, 80);
  const title = String(raw.title || '').trim().slice(0, 80);
  if (!id || !title) return null;

  const type = raw.type === 'youtube' ? 'youtube' : 'stream';
  const streamUrl = type === 'stream' ? sanitizeUrl(raw.streamUrl, { requireHttps: true }) : '';
  const ytVideoId = type === 'youtube' && /^[A-Za-z0-9_-]{6,20}$/.test(String(raw.ytVideoId || '')) ? String(raw.ytVideoId) : '';
  const ytListId = type === 'youtube' && /^[A-Za-z0-9_-]{10,64}$/.test(String(raw.ytListId || '')) ? String(raw.ytListId) : '';

  if (type === 'stream' && !streamUrl) return null;
  if (type === 'youtube' && !ytVideoId && !ytListId) return null;

  const cover = sanitizeUrl(raw.cover, { allowRelativeAsset: true, requireHttps: true }) || COVERS.tokyo;
  const category = ['lofi', 'chill', 'vibe'].includes(raw.category) ? raw.category : 'vibe';
  const validHex = (v, fallback) => /^#[0-9a-f]{3,8}$/i.test(String(v || '')) ? String(v) : fallback;
  const validGlow = (v, fallback) => /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*[\d.]+\s*\)$/i.test(String(v || '')) ? String(v) : fallback;
  const bgTint = Array.isArray(raw.bgTint) && raw.bgTint.length === 3
    ? raw.bgTint.map(n => Math.round(clamp(n, 0, 255)))
    : [26, 14, 40];
  const orbColors = Array.isArray(raw.orbColors) && raw.orbColors.length === 3
    ? raw.orbColors.map(c => validHex(c, '#a855f7'))
    : ['#d946ef', '#38bdf8', '#818cf8'];

  return {
    id,
    title,
    subtitle: String(raw.subtitle || (type === 'youtube' ? 'YouTube • Synced' : 'Custom Radio • Saved')).slice(0, 120),
    category,
    type,
    streamUrl,
    ytVideoId,
    ytListId,
    ytStartIndex: Math.max(0, Math.floor(Number(raw.ytStartIndex) || 0)),
    ytStartSeconds: Math.max(0, Math.floor(Number(raw.ytStartSeconds) || 0)),
    bpm: clamp(raw.bpm || 86, 55, 160),
    cover,
    accent1: validHex(raw.accent1, '#d946ef'),
    accent2: validHex(raw.accent2, '#38bdf8'),
    glow: validGlow(raw.glow, 'rgba(217, 70, 239, 0.36)'),
    bgTint,
    orbColors,
    isCustom: true
  };
}

export function loadCustomStations() {
  try {
    const arr = JSON.parse(localStorage.getItem(CUSTOM_STATIONS_KEY) || '[]');
    if (!Array.isArray(arr)) return [];
    return arr.map(sanitizeCustomStation).filter(Boolean);
  } catch (_) {
    return [];
  }
}

export function saveCustomStations(records) {
  try {
    const customs = records
      .filter(r => r.isCustom && r.type !== 'local')
      .map(r => ({
        id: r.id,
        title: r.title,
        subtitle: r.subtitle,
        category: r.category || 'vibe',
        type: r.type,
        streamUrl: r.streamUrl || '',
        ytVideoId: r.ytVideoId || '',
        ytListId: r.ytListId || '',
        ytStartIndex: r.ytStartIndex || 0,
        ytStartSeconds: r.ytStartSeconds || 0,
        bpm: r.bpm || 86,
        cover: r.cover,
        accent1: r.accent1,
        accent2: r.accent2,
        glow: r.glow,
        bgTint: r.bgTint,
        orbColors: r.orbColors,
        isCustom: true
      }));
    localStorage.setItem(CUSTOM_STATIONS_KEY, JSON.stringify(customs));
  } catch (_) {}
}

export function buildBackupPayload(state, records) {
  return {
    app: 'VINYL ROOM',
    version: 2,
    exportedAt: new Date().toISOString(),
    prefs: {
      activeRecordId: state.activeRecordId,
      musicVolume: state.volumes.music,
      vizMode: state.vizMode,
      liquidGlass: state.liquidGlass,
      glassClarity: state.glassClarity,
      eqPreset: state.eqPreset,
      customEq: state.customEq,
      pitchPercent: state.pitchPercent,
      rpm: state.rpm,
      vinylFinish: state.vinylFinish,
      repeatMode: state.repeatMode,
      shuffle: Boolean(state.shuffle),
      autoReconnect: state.autoReconnect,
      dynamicColorSync: state.dynamicColorSync,
      themeMode: state.themeMode,
      backdropPreset: state.backdropPreset,
      backdropDim: state.backdropDim,
      idleDimSec: state.idleDimSec,
      crossfadeSec: state.crossfadeSec,
      needleDrop: state.needleDrop,
      ambience: state.ambience
    },
    favorites: Array.from(state.favorites),
    customCollections: state.customCollections,
    stationCollections: state.stationCollections,
    customStations: records.filter(r => r.isCustom && r.type !== 'local')
  };
}

export function sanitizeAmbience(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    crackle: clamp(src.crackle ?? 0, 0, 100),
    rain: clamp(src.rain ?? 0, 0, 100),
    fire: clamp(src.fire ?? 0, 0, 100),
    tape: clamp(src.tape ?? 0, 0, 100)
  };
}

export function sanitizeCollections(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim().slice(0, 40);
    const name = String(item.name || '').trim().slice(0, 24);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out;
}

export function sanitizeStationCollections(raw, validColIds) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [recId, arr] of Object.entries(raw)) {
    if (!Array.isArray(arr)) continue;
    const filtered = arr.filter(c => typeof c === 'string' && validColIds.has(c));
    if (filtered.length > 0) out[recId] = Array.from(new Set(filtered));
  }
  return out;
}

export function sanitizeImportedPrefs(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  if (typeof p.activeRecordId === 'string') out.activeRecordId = p.activeRecordId.slice(0, 80);
  if (typeof p.musicVolume === 'number') out.musicVolume = clamp(p.musicVolume, 0, 1);
  if (['aurora', 'halo', 'wave'].includes(p.vizMode)) out.vizMode = p.vizMode;
  if (typeof p.liquidGlass === 'boolean') out.liquidGlass = p.liquidGlass;
  if (typeof p.glassClarity === 'number') out.glassClarity = Math.round(clamp(p.glassClarity, 0, 100));
  if (p.eqPreset && EQ_PRESETS[p.eqPreset]) out.eqPreset = p.eqPreset;
  if (p.customEq && typeof p.customEq === 'object') {
    out.customEq = {
      low: clamp(p.customEq.low, -12, 12),
      mid: clamp(p.customEq.mid, -12, 12),
      high: clamp(p.customEq.high, -12, 12)
    };
  }
  if (typeof p.pitchPercent === 'number') out.pitchPercent = clamp(p.pitchPercent, -8, 8);
  if (p.rpm === 33 || p.rpm === 45) out.rpm = p.rpm;
  if (VINYL_FINISHES.includes(p.vinylFinish)) out.vinylFinish = p.vinylFinish;
  if (['off', 'all', 'one'].includes(p.repeatMode)) out.repeatMode = p.repeatMode;
  if (typeof p.shuffle === 'boolean') out.shuffle = p.shuffle;
  if (typeof p.autoReconnect === 'boolean') out.autoReconnect = p.autoReconnect;
  if (typeof p.dynamicColorSync === 'boolean') out.dynamicColorSync = p.dynamicColorSync;
  if (['dark', 'light', 'auto'].includes(p.themeMode)) out.themeMode = p.themeMode;
  if (p.backdropPreset && Object.prototype.hasOwnProperty.call(BACKDROP_PRESETS, p.backdropPreset)) {
    out.backdropPreset = p.backdropPreset;
  }
  if (typeof p.backdropDim === 'number') out.backdropDim = Math.round(clamp(p.backdropDim, 15, 90));
  if ([0, 30, 60, 120].includes(Number(p.idleDimSec))) out.idleDimSec = Number(p.idleDimSec);
  if ([0, 2, 4, 6].includes(Number(p.crossfadeSec))) out.crossfadeSec = Number(p.crossfadeSec);
  if (typeof p.needleDrop === 'boolean') out.needleDrop = p.needleDrop;
  if (p.ambience && typeof p.ambience === 'object') out.ambience = sanitizeAmbience(p.ambience);
  return out;
}

export function encodeSharePreset(state) {
  const payload = {
    s: state.activeRecordId,
    v: state.vizMode,
    e: state.eqPreset,
    t: state.themeMode,
    g: state.liquidGlass ? 1 : 0,
    f: state.vinylFinish,
    b: state.backdropPreset,
    a: {
      c: state.ambience.crackle,
      r: state.ambience.rain,
      f: state.ambience.fire,
      t: state.ambience.tape
    }
  };
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeSharePreset(hashStr) {
  const h = String(hashStr || '');
  if (!h.startsWith('#preset=')) return null;
  try {
    let b64 = h.slice(8).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const raw = JSON.parse(new TextDecoder().decode(bytes));
    if (!raw || typeof raw !== 'object') return null;
    return sanitizeImportedPrefs({
      activeRecordId: typeof raw.s === 'string' ? raw.s : undefined,
      vizMode: raw.v,
      eqPreset: raw.e,
      themeMode: raw.t,
      liquidGlass: raw.g === 1 || raw.g === true ? true : (raw.g === 0 || raw.g === false ? false : undefined),
      vinylFinish: raw.f,
      backdropPreset: raw.b,
      ambience: raw.a && typeof raw.a === 'object' ? {
        crackle: raw.a.c,
        rain: raw.a.r,
        fire: raw.a.f,
        tape: raw.a.t
      } : undefined
    });
  } catch (_) {
    return null;
  }
}
