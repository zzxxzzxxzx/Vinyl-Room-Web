// ==========================================
// VINYL ROOM — MAIN APPLICATION BOOTSTRAP & UI CONTROLLER
// ==========================================

import { clamp, escapeHtml, sanitizeUrl, createFocusTrap } from './utils.js';
import { COVERS, INITIAL_RECORDS, EQ_PRESETS, BACKDROP_PRESETS, VINYL_FINISHES } from './stations.js';
import {
  loadPrefsRaw,
  savePrefsData,
  loadCustomStations,
  saveCustomStations,
  sanitizeCustomStation,
  loadLocalTracksFromDb,
  saveLocalTrackToDb,
  deleteLocalTrackFromDb,
  buildBackupPayload,
  sanitizeAmbience,
  sanitizeCollections,
  sanitizeStationCollections,
  sanitizeImportedPrefs,
  encodeSharePreset,
  decodeSharePreset
} from './storage.js';
import { parseAudioMetadata } from './id3.js';
import { createMetadataPoller } from './metadata.js';
import { AMBIENCE_LAYERS, AMBIENCE_PRESETS } from './ambience.js';
import { createAudioEngine } from './audio.js';
import { createYouTubeController, parseYouTubeUrl } from './youtube.js';
import { createVisualizer } from './visualizer.js';
import { createPomodoroController } from './pomodoro.js';

(() => {
  const RECORDS = INITIAL_RECORDS.map(r => ({ ...r }));

  const state = {
    activeRecordIndex: 0,
    activeRecordId: RECORDS[0].id,
    isPlaying: false,
    vizMode: 'aurora',
    muted: false,
    streamBuffering: false,
    usingFallbackStream: false,
    streamConfirmedLiveFft: false,
    crateFilter: 'all',
    crateSearch: '',
    liquidGlass: true,
    glassClarity: 80,
    eqPreset: 'flat',
    customEq: { low: 0, mid: 0, high: 0 },
    pitchPercent: 0,
    rpm: 33,
    vinylFinish: 'obsidian',
    repeatMode: 'all',
    shuffle: false,
    isUserSeeking: false,
    autoReconnect: true,
    dynamicColorSync: true,
    themeMode: 'dark',
    backdropPreset: 'default',
    backdropDim: 55,
    idleDimSec: 0,
    needleDrop: true,
    ambience: { crackle: 0, rain: 0, fire: 0, tape: 0 },
    customCollections: [],
    stationCollections: {},
    sleepMinutes: 0,
    sleepEndsAt: 0,
    sleepFadeMultiplier: 1,
    crossfadeSec: 2,
    crossfadeMultiplier: 1,
    favorites: new Set(['code-radio-lofi', 'fluxfm-chillhop']),
    volumes: { music: 0.80 },
    pomodoro: { focusMin: 25, breakMin: 5, pauseOnBreak: false, completedToday: 0, lastDate: '' },
    vinylAngle: 0,
    vinylVelocity: 0,
    tonearmAngle: 6,
    streamElapsedSec: 0
  };

  // Track live radio "Now Playing" overrides separately so station defaults stay clean
  let liveTrackOverride = null; // { recordId, title, artist, art }
  let customBackdropUrl = '';
  let lastClockMinuteKey = '';
  let lastClockDateKey = '';
  let clockIntervalId = null;
  let toastTimer = null;
  let shuffleBagIds = [];
  let playHistoryIds = [];

  // ==========================================
  // DOM REFERENCES
  // ==========================================
  const els = {
    canvas: document.getElementById('ambientCanvas'),
    clockTime: document.getElementById('clockTime'),
    clockSeconds: document.getElementById('clockSeconds'),
    clockDate: document.getElementById('clockDate'),
    statusDot: document.getElementById('statusDot'),
    statusText: document.getElementById('statusText'),
    recordList: document.getElementById('recordList'),
    stationCountLabel: document.getElementById('stationCountLabel'),
    turntableAuraWrap: document.getElementById('turntableAuraWrap'),
    turntableAuraBloom: document.querySelector('.turntable-aura-bloom'),
    turntableAuraRing: document.querySelector('.turntable-aura-ring'),
    turntableAuraEdge: document.querySelector('.turntable-aura-edge'),
    glassClaritySlider: document.getElementById('glassClaritySlider'),
    glassClarityVal: document.getElementById('glassClarityVal'),
    vinylDisc: document.getElementById('vinylDisc'),
    vinylCoverImg: document.getElementById('vinylCoverImg'),
    tonearm: document.getElementById('tonearm'),
    powerLed: document.getElementById('powerLed'),
    rpmToggleBtn: document.getElementById('rpmToggleBtn'),
    nowPlayingTitle: document.getElementById('nowPlayingTitle'),
    nowPlayingTitleClone: document.getElementById('nowPlayingTitleClone'),
    nowPlayingSub: document.getElementById('nowPlayingSub'),
    nowPlayingFavBtn: document.getElementById('nowPlayingFavBtn'),
    prevTrackBtn: document.getElementById('prevTrackBtn'),
    nextTrackBtn: document.getElementById('nextTrackBtn'),
    favCountBadge: document.getElementById('favCountBadge'),
    audioFileInput: document.getElementById('audioFileInput'),
    fullscreenBtn: document.getElementById('fullscreenBtn'),
    muteAllBtn: document.getElementById('muteAllBtn'),
    musicVol: document.getElementById('musicVol'),
    musicVolVal: document.getElementById('musicVolVal'),
    trackCurrentTime: document.getElementById('trackCurrentTime'),
    trackDuration: document.getElementById('trackDuration'),
    trackSeekSlider: document.getElementById('trackSeekSlider'),
    fftStatusLabel: document.getElementById('fftStatusLabel'),
    meterBass: document.getElementById('meterBass'),
    meterMid: document.getElementById('meterMid'),
    meterHigh: document.getElementById('meterHigh'),
    customAudioEl: document.getElementById('customAudioEl'),
    streamAudioEl: document.getElementById('streamAudioEl'),
    streamFallbackEl: document.getElementById('streamFallbackEl'),
    toast: document.getElementById('toast'),
    toastText: document.getElementById('toastText')
  };

  const ytModal = document.getElementById('ytModal');
  const settingsModal = document.getElementById('settingsModal');
  const ytModalTrap = createFocusTrap(ytModal);
  const settingsModalTrap = createFocusTrap(settingsModal);

  const systemLightMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function isLightThemeActive() {
    return state.themeMode === 'light' || (state.themeMode === 'auto' && Boolean(systemLightMedia && systemLightMedia.matches));
  }

  function showToast(msg) {
    if (!els.toast || !els.toastText) return;
    els.toastText.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2800);
  }

  function savePrefs() {
    const rec = RECORDS[state.activeRecordIndex];
    if (rec) state.activeRecordId = rec.id;
    savePrefsData(state);
  }

  // Restore cover fallback gracefully if remote radio art fails to load
  els.vinylCoverImg.addEventListener('error', () => {
    const rec = RECORDS[state.activeRecordIndex];
    if (rec && els.vinylCoverImg.getAttribute('src') !== rec.cover) {
      els.vinylCoverImg.src = rec.cover;
    }
  });

  // ==========================================
  // INITIALIZE SUBSYSTEMS
  // ==========================================
  let ytController = null;
  let visualizer = null;
  let audioEngine = null;
  let metadataPoller = null;
  let pomodoro = null;

  metadataPoller = createMetadataPoller({
    onUpdate: (recordId, info) => {
      const rec = RECORDS[state.activeRecordIndex];
      if (!rec || rec.id !== recordId || !state.isPlaying) return;
      liveTrackOverride = {
        recordId,
        title: info.title,
        artist: info.artist,
        art: info.art || ''
      };
      applyNowPlayingDisplay(rec);
      audioEngine.updateMediaSession({
        title: info.title,
        artist: info.artist ? `${info.artist} • ${rec.title}` : rec.title,
        cover: info.art || rec.cover
      });
    }
  });

  audioEngine = createAudioEngine({
    state,
    records: RECORDS,
    els,
    onToast: showToast,
    onSavePrefs: savePrefs,
    onPlaybackUI: updatePlaybackUI,
    onStepTrack: (delta) => stepTrack(delta),
    onTrackEnded: () => handleTrackEnded(),
    getYouTube: () => ytController,
    onLiveMetaStart: (rec) => metadataPoller.start(rec),
    onLiveMetaStop: () => {
      metadataPoller.stop();
      liveTrackOverride = null;
    }
  });

  ytController = createYouTubeController({
    state,
    records: RECORDS,
    els,
    onToast: showToast,
    onSaveCustomStations: () => saveCustomStations(RECORDS),
    onPlaybackUI: updatePlaybackUI,
    onRenderList: renderRecordList,
    onSyncMarquees: syncMarquees,
    onUpdateMediaSession: () => audioEngine.updateMediaSession(),
    onTrackEnded: () => handleTrackEnded()
  });

  visualizer = createVisualizer({
    state,
    records: RECORDS,
    els,
    audioEngine,
    getYouTube: () => ytController,
    isLightThemeActive,
    hasCustomBackdrop: () => Boolean(customBackdropUrl),
    onToast: showToast
  });

  pomodoro = createPomodoroController({
    state,
    onSave: savePrefs,
    onChime: () => audioEngine.playChime(),
    onToast: showToast,
    onBreakPauseMusic: () => {
      if (state.isPlaying) audioEngine.togglePlay(false);
    }
  });

  // ==========================================
  // SLIDER FILL SYNC
  // ==========================================
  function syncSliderFill(el) {
    if (!el || el.type !== 'range') return;
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const val = Number(el.value || 0);
    const pct = max > min ? clamp(((val - min) / (max - min)) * 100, 0, 100) : 0;
    el.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
  }

  function syncAllSliders() {
    document.querySelectorAll('input[type="range"].ambient-slider').forEach(syncSliderFill);
  }

  document.addEventListener('input', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('ambient-slider')) syncSliderFill(e.target);
  });
  document.addEventListener('change', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('ambient-slider')) syncSliderFill(e.target);
  });
  els.trackSeekSlider.addEventListener('sync-fill', () => syncSliderFill(els.trackSeekSlider));

  // ==========================================
  // APPEARANCE, THEME, GLASS, FINISH & BACKDROP
  // ==========================================
  function applyGlassClarity(val) {
    const clarity = Math.round(clamp(val, 0, 100));
    state.glassClarity = clarity;
    const frost = 1 - clarity / 100;
    const fillAlpha = (0.035 + frost * 0.285).toFixed(3);
    const hiAlpha = (0.21 - frost * 0.07).toFixed(3);
    const plinthAlpha = (0.08 + frost * 0.30).toFixed(3);
    const blurPx = (5.5 + frost * 10.5).toFixed(1);
    const satPct = Math.round(205 - frost * 45);
    const brightVal = (1.14 - frost * 0.10).toFixed(2);
    const rimAlpha = (0.64 - frost * 0.22).toFixed(3);
    const borderAlpha = (0.35 - frost * 0.13).toFixed(3);

    const root = document.documentElement;
    if (isLightThemeActive()) {
      const lightFill = (0.54 + frost * 0.34).toFixed(3);
      const lightPlinth = (0.68 + frost * 0.22).toFixed(3);
      const lightBorder = (0.09 + frost * 0.08).toFixed(3);
      root.style.setProperty('--glass-fill', `rgba(255, 255, 255, ${lightFill})`);
      root.style.setProperty('--glass-fill-hi', 'rgba(255, 255, 255, 0.94)');
      root.style.setProperty('--glass-plinth-fill', `rgba(248, 250, 252, ${lightPlinth})`);
      root.style.setProperty('--glass-blur', `${blurPx}px`);
      root.style.setProperty('--glass-sat', `${Math.max(135, satPct - 35)}%`);
      root.style.setProperty('--glass-bright', '1.02');
      root.style.setProperty('--glass-rim', 'rgba(255, 255, 255, 0.95)');
      root.style.setProperty('--glass-border', `rgba(15, 23, 42, ${lightBorder})`);
    } else {
      root.style.setProperty('--glass-fill', `rgba(18, 22, 34, ${fillAlpha})`);
      root.style.setProperty('--glass-fill-hi', `rgba(255, 255, 255, ${hiAlpha})`);
      root.style.setProperty('--glass-plinth-fill', `rgba(20, 24, 38, ${plinthAlpha})`);
      root.style.setProperty('--glass-blur', `${blurPx}px`);
      root.style.setProperty('--glass-sat', `${satPct}%`);
      root.style.setProperty('--glass-bright', brightVal);
      root.style.setProperty('--glass-rim', `rgba(255, 255, 255, ${rimAlpha})`);
      root.style.setProperty('--glass-border', `rgba(255, 255, 255, ${borderAlpha})`);
    }

    if (els.glassClaritySlider) {
      els.glassClaritySlider.value = String(clarity);
      syncSliderFill(els.glassClaritySlider);
    }
    if (els.glassClarityVal) {
      els.glassClarityVal.textContent = state.liquidGlass ? `${clarity}%` : 'OFF';
    }
  }

  function applyLiquidGlassMode(enabled, notify = false) {
    state.liquidGlass = Boolean(enabled);
    document.documentElement.classList.toggle('no-glass', !state.liquidGlass);
    [document.getElementById('quickGlassToggleBtn'), document.getElementById('liquidGlassToggle')].forEach(btn => {
      if (!btn) return;
      btn.classList.toggle('on', state.liquidGlass);
      btn.setAttribute('aria-checked', String(state.liquidGlass));
    });
    const glassAccordion = document.getElementById('glassClarityAccordion');
    if (glassAccordion) glassAccordion.classList.toggle('is-collapsed', !state.liquidGlass);
    if (els.glassClaritySlider) els.glassClaritySlider.disabled = !state.liquidGlass;
    if (els.glassClarityVal) els.glassClarityVal.textContent = state.liquidGlass ? `${state.glassClarity}%` : 'OFF';
    if (notify) showToast(state.liquidGlass ? 'Liquid Glass: ON' : 'Liquid Glass: OFF (Matte Mode)');
  }

  // FIXED: calls applyGlassClarity(state.glassClarity) instead of recursing into applyThemeMode!
  function applyThemeMode(mode, notify = false) {
    const nextMode = ['dark', 'light', 'auto'].includes(mode) ? mode : 'dark';
    state.themeMode = nextMode;
    const lightOn = isLightThemeActive();
    document.documentElement.classList.toggle('light', lightOn);
    document.documentElement.classList.toggle('dark', !lightOn);

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', lightOn ? '#eef1f7' : '#07070c');

    const sunIcon = document.getElementById('themeSunIcon');
    const moonIcon = document.getElementById('themeMoonIcon');
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    const themeModeBadge = document.getElementById('themeModeBadge');

    if (sunIcon && moonIcon) {
      sunIcon.classList.toggle('hidden', lightOn);
      moonIcon.classList.toggle('hidden', !lightOn);
    }
    if (themeToggleBtn) themeToggleBtn.title = lightOn ? 'Switch to Dark Mode' : 'Switch to Light Mode';
    if (themeModeBadge) {
      themeModeBadge.textContent = nextMode === 'auto' ? `AUTO (${lightOn ? 'LIGHT' : 'DARK'})` : nextMode.toUpperCase();
    }
    document.querySelectorAll('.theme-mode-btn').forEach(btn => {
      const active = btn.getAttribute('data-theme-mode') === nextMode;
      btn.classList.toggle('active', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('text-white/75', !active);
    });

    applyGlassClarity(state.glassClarity);
    applyLiquidGlassMode(state.liquidGlass, false);
    visualizer.wake();
    if (notify) {
      const label = nextMode === 'auto'
        ? `Theme: Auto (${lightOn ? 'Light' : 'Dark'})`
        : (lightOn ? 'Theme: Daylight Light' : 'Theme: Obsidian Dark');
      showToast(label);
    }
  }

  function applyVinylFinish(finish, notify = false) {
    const next = VINYL_FINISHES.includes(finish) ? finish : 'obsidian';
    state.vinylFinish = next;
    els.vinylDisc.setAttribute('data-vinyl-finish', next);
    document.querySelectorAll('.vinyl-finish-btn').forEach(btn => {
      const active = btn.getAttribute('data-vinyl-finish') === next;
      btn.classList.toggle('active', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('text-white/75', !active);
    });
    if (notify) {
      savePrefs();
      showToast(`Vinyl finish: ${next.charAt(0).toUpperCase() + next.slice(1)}`);
    }
  }

  function applyBackdrop() {
    const backdropLayer = document.getElementById('customBackdropLayer');
    const backdropDimEl = document.getElementById('customBackdropDim');
    const backdropDimSlider = document.getElementById('backdropDimSlider');
    const backdropDimVal = document.getElementById('backdropDimVal');
    if (!backdropLayer || !backdropDimEl) return;

    if (customBackdropUrl) {
      backdropLayer.style.backgroundImage = `url("${customBackdropUrl}")`;
      backdropLayer.style.opacity = '1';
      backdropDimEl.style.opacity = (state.backdropDim / 100).toFixed(2);
    } else if (state.backdropPreset !== 'default' && BACKDROP_PRESETS[state.backdropPreset]) {
      backdropLayer.style.backgroundImage = BACKDROP_PRESETS[state.backdropPreset];
      backdropLayer.style.opacity = '1';
      backdropDimEl.style.opacity = (Math.max(0, state.backdropDim - 25) / 100).toFixed(2);
    } else {
      backdropLayer.style.backgroundImage = '';
      backdropLayer.style.opacity = '0';
      backdropDimEl.style.opacity = '0';
    }
    document.querySelectorAll('.backdrop-btn').forEach(b => {
      const active = !customBackdropUrl && b.getAttribute('data-backdrop') === state.backdropPreset;
      b.classList.toggle('active', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-white/75', !active);
    });
    if (backdropDimSlider) {
      backdropDimSlider.value = String(state.backdropDim);
      syncSliderFill(backdropDimSlider);
    }
    if (backdropDimVal) backdropDimVal.textContent = state.backdropDim + '%';
  }

  let idleTimer = null;
  function resetIdleTimer() {
    document.body.classList.remove('idle-dimmed');
    clearTimeout(idleTimer);
    if (state.idleDimSec > 0) {
      idleTimer = setTimeout(() => {
        if (settingsModal && !settingsModal.classList.contains('hidden')) return;
        if (ytModal && !ytModal.classList.contains('hidden')) return;
        document.body.classList.add('idle-dimmed');
      }, state.idleDimSec * 1000);
    }
  }

  function applyIdleSetting(sec, notify = false) {
    state.idleDimSec = [0, 30, 60, 120].includes(Number(sec)) ? Number(sec) : 0;
    const idleDimLabel = document.getElementById('idleDimLabel');
    if (idleDimLabel) {
      idleDimLabel.textContent = state.idleDimSec === 0
        ? 'OFF'
        : (state.idleDimSec >= 60 ? (state.idleDimSec / 60) + 'M' : state.idleDimSec + 'S');
    }
    document.querySelectorAll('.idle-btn').forEach(b => {
      const active = Number(b.getAttribute('data-idle')) === state.idleDimSec;
      b.classList.toggle('active', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-white/75', !active);
    });
    resetIdleTimer();
    if (notify) {
      savePrefs();
      showToast(state.idleDimSec === 0 ? 'Idle screensaver off' : `Idle dim set to ${state.idleDimSec}s`);
    }
  }

  // ==========================================
  // AUDIO UI HELPERS (VOLUME, EQ, PITCH, RPM, REPEAT, AMBIENCE)
  // ==========================================
  function syncVolumeUI() {
    const pct = Math.round(clamp(state.volumes.music, 0, 1) * 100);
    els.musicVol.value = String(pct);
    els.musicVolVal.textContent = pct + '%';
    syncSliderFill(els.musicVol);
  }

  function syncCustomEqUI() {
    const fmt = v => (v > 0 ? '+' : '') + v + ' dB';
    const lowEl = document.getElementById('customEqLow');
    const midEl = document.getElementById('customEqMid');
    const highEl = document.getElementById('customEqHigh');
    if (lowEl) { lowEl.value = String(state.customEq.low); syncSliderFill(lowEl); }
    if (midEl) { midEl.value = String(state.customEq.mid); syncSliderFill(midEl); }
    if (highEl) { highEl.value = String(state.customEq.high); syncSliderFill(highEl); }
    const lv = document.getElementById('customEqLowVal');
    const mv = document.getElementById('customEqMidVal');
    const hv = document.getElementById('customEqHighVal');
    if (lv) lv.textContent = fmt(state.customEq.low);
    if (mv) mv.textContent = fmt(state.customEq.mid);
    if (hv) hv.textContent = fmt(state.customEq.high);
  }

  function applyPitch(pct, notify = false) {
    state.pitchPercent = clamp(pct, -8, 8);
    const label = (state.pitchPercent > 0 ? '+' : '') + state.pitchPercent + '%';
    const pitchSlider = document.getElementById('pitchSlider');
    const pitchSliderVal = document.getElementById('pitchSliderVal');
    const pitchQuickLabel = document.getElementById('pitchQuickLabel');
    if (pitchSlider) { pitchSlider.value = String(state.pitchPercent); syncSliderFill(pitchSlider); }
    if (pitchSliderVal) pitchSliderVal.textContent = label;
    if (pitchQuickLabel) pitchQuickLabel.textContent = label;
    audioEngine.applySpeedSettings(true);
    if (notify) {
      savePrefs();
      showToast('Turntable Pitch: ' + label);
    }
  }

  function applyRpm(rpm, notify = false) {
    state.rpm = rpm === 45 ? 45 : 33;
    const is45 = state.rpm === 45;
    if (els.rpmToggleBtn) {
      els.rpmToggleBtn.textContent = is45 ? '45' : '33';
      els.rpmToggleBtn.classList.toggle('is-45', is45);
      els.rpmToggleBtn.setAttribute('aria-pressed', String(is45));
      els.rpmToggleBtn.title = is45 ? 'Speed: 45 RPM (click for 33⅓ RPM)' : 'Speed: 33⅓ RPM (click for 45 RPM)';
    }
    document.querySelectorAll('.rpm-setting-btn').forEach(btn => {
      const active = Number(btn.getAttribute('data-rpm')) === state.rpm;
      btn.classList.toggle('active', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('text-white/75', !active);
    });
    audioEngine.applySpeedSettings(true);
    if (notify) {
      savePrefs();
      showToast(is45 ? 'Turntable Speed: 45 RPM' : 'Turntable Speed: 33⅓ RPM');
    }
  }

  function fisherYates(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function resetShuffleBag() {
    shuffleBagIds = [];
  }

  function pushPlayHistory(recId) {
    if (!recId) return;
    if (playHistoryIds[playHistoryIds.length - 1] === recId) return;
    playHistoryIds.push(recId);
    if (playHistoryIds.length > 50) playHistoryIds.shift();
  }

  function pickNextShuffledIdx(poolIdxs, currentIdx) {
    if (poolIdxs.length <= 1) return poolIdxs[0] ?? 0;
    const poolIds = poolIdxs.map(i => RECORDS[i] && RECORDS[i].id).filter(Boolean);
    const poolIdSet = new Set(poolIds);
    const currentId = RECORDS[currentIdx] ? RECORDS[currentIdx].id : '';
    shuffleBagIds = shuffleBagIds.filter(id => poolIdSet.has(id) && id !== currentId);
    if (shuffleBagIds.length === 0) {
      const refill = poolIds.filter(id => id !== currentId);
      shuffleBagIds = fisherYates(refill);
    }
    const nextId = shuffleBagIds.shift();
    const found = RECORDS.findIndex(r => r.id === nextId);
    if (found !== -1 && poolIdxs.includes(found)) return found;
    const fallback = poolIdxs.filter(i => i !== currentIdx);
    return fallback[Math.floor(Math.random() * fallback.length)] ?? poolIdxs[0];
  }

  function popPreviousHistoryIdx(poolIdxs, currentIdx) {
    const poolIdSet = new Set(poolIdxs.map(i => RECORDS[i] && RECORDS[i].id).filter(Boolean));
    const currentId = RECORDS[currentIdx] ? RECORDS[currentIdx].id : '';
    while (playHistoryIds.length > 0) {
      const prevId = playHistoryIds.pop();
      if (!prevId || prevId === currentId || !poolIdSet.has(prevId)) continue;
      const found = RECORDS.findIndex(r => r.id === prevId);
      if (found !== -1 && poolIdxs.includes(found)) return found;
    }
    return -1;
  }

  function syncShuffleUI() {
    const on = Boolean(state.shuffle);
    const ytShuffleBtn = document.getElementById('ytShuffleBtn');
    if (ytShuffleBtn) {
      ytShuffleBtn.classList.toggle('active', on);
      ytShuffleBtn.classList.toggle('text-fuchsia-300', on);
      ytShuffleBtn.classList.toggle('text-white/65', !on);
      ytShuffleBtn.setAttribute('aria-pressed', String(on));
      ytShuffleBtn.title = on ? 'Shuffle: ON' : 'Shuffle: OFF';
    }
    if (ytController) ytController.setShuffle(on);
  }

  function syncRepeatUI() {
    const mode = ['off', 'all', 'one'].includes(state.repeatMode) ? state.repeatMode : 'all';
    state.repeatMode = mode;
    const isOne = mode === 'one';
    const isAll = mode === 'all';
    els.customAudioEl.loop = isOne;
    const repeatOneDot = document.getElementById('repeatOneDot');
    const repeatModeBtn = document.getElementById('repeatModeBtn');
    if (repeatOneDot) repeatOneDot.classList.toggle('hidden', !isOne);
    if (repeatModeBtn) {
      repeatModeBtn.classList.toggle('active', mode !== 'off');
      repeatModeBtn.classList.toggle('text-fuchsia-300', mode !== 'off');
      repeatModeBtn.classList.toggle('text-white/45', mode === 'off');
      repeatModeBtn.classList.remove('text-white/75');
      repeatModeBtn.title = isOne
        ? 'Repeat: One (Loop current track)'
        : (isAll ? 'Repeat: All (Loop queue)' : 'Repeat: Off (Stop at end)');
      repeatModeBtn.setAttribute('aria-label', isOne ? 'Repeat mode: One' : (isAll ? 'Repeat mode: All' : 'Repeat mode: Off'));
    }
    if (ytController) ytController.syncRepeatMode();
  }

  function syncSwitches() {
    const pairs = [
      ['autoReconnectToggle', state.autoReconnect],
      ['dynamicColorToggle', state.dynamicColorSync],
      ['needleDropToggle', state.needleDrop]
    ];
    for (const [id, on] of pairs) {
      const el = document.getElementById(id);
      if (el) {
        el.classList.toggle('on', Boolean(on));
        el.setAttribute('aria-checked', String(Boolean(on)));
      }
    }
  }

  function syncAmbienceUI() {
    let activeCount = 0;
    for (const layer of AMBIENCE_LAYERS) {
      const val = Math.round(clamp(state.ambience[layer] || 0, 0, 100));
      if (val > 0) activeCount++;
      const slider = document.getElementById(`amb-${layer}`);
      const lbl = document.getElementById(`amb-${layer}-val`);
      if (slider) { slider.value = String(val); syncSliderFill(slider); }
      if (lbl) lbl.textContent = `${val}%`;
    }
    const quickLbl = document.getElementById('ambienceQuickLabel');
    if (quickLbl) quickLbl.textContent = activeCount > 0 ? `${activeCount} ON` : 'OFF';
  }

  function syncVizButtons() {
    document.querySelectorAll('.viz-btn').forEach(b => {
      const active = b.getAttribute('data-viz') === state.vizMode;
      b.classList.toggle('active', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-white/75', !active);
    });
  }

  // ==========================================
  // NOW PLAYING, MARQUEE & PLAYBACK UI
  // ==========================================
  function applyNowPlayingDisplay(rec) {
    if (!rec) return;
    const override = liveTrackOverride && liveTrackOverride.recordId === rec.id ? liveTrackOverride : null;
    const displayTitle = override ? override.title : rec.title;
    const displaySub = override
      ? (override.artist ? `${override.artist} • ${rec.title}` : rec.title)
      : rec.subtitle;
    const displayCover = (override && override.art) ? override.art : rec.cover;

    els.nowPlayingTitle.textContent = displayTitle;
    if (els.nowPlayingTitleClone) els.nowPlayingTitleClone.textContent = displayTitle;
    els.nowPlayingSub.textContent = displaySub;
    if (els.vinylCoverImg.getAttribute('src') !== displayCover) {
      els.vinylCoverImg.src = displayCover;
      if (state.dynamicColorSync) visualizer.extractCoverAccent(displayCover);
    }
    requestAnimationFrame(syncMarquees);
  }

  function syncMarquees() {
    const titleWrap = document.getElementById('nowPlayingTitleWrap');
    const titleEl = els.nowPlayingTitle;
    if (titleWrap && titleEl) {
      titleWrap.classList.remove('marquee-loop-pause', 'marquee-bounce-pause');
      titleWrap.style.removeProperty('--marquee-shift');
      titleWrap.style.removeProperty('--marquee-duration');
      const wrapW = titleWrap.clientWidth;
      const textW = titleEl.scrollWidth;
      if (wrapW > 0) {
        const overflow = textW - wrapW;
        if (overflow > 6) {
          const shift = Math.ceil(overflow + 26);
          const duration = Math.max(8.5, Math.min(18, 6.5 + shift / 26)).toFixed(1) + 's';
          titleWrap.style.setProperty('--marquee-shift', shift + 'px');
          titleWrap.style.setProperty('--marquee-duration', duration);
          void titleWrap.offsetWidth;
          titleWrap.classList.add('marquee-bounce-pause');
        }
      }
    }

    const subWrap = document.getElementById('nowPlayingSubWrap');
    const subEl = els.nowPlayingSub;
    if (subWrap && subEl) {
      subWrap.classList.remove('marquee-bounce-pause');
      subWrap.style.removeProperty('--marquee-shift');
      subWrap.style.removeProperty('--marquee-duration');
      const overflow = subEl.scrollWidth - subWrap.clientWidth;
      if (overflow > 6) {
        const shift = Math.ceil(overflow + 24);
        const duration = Math.max(9.5, Math.min(18, 7 + shift / 24)).toFixed(1) + 's';
        subWrap.style.setProperty('--marquee-shift', shift + 'px');
        subWrap.style.setProperty('--marquee-duration', duration);
        void subWrap.offsetWidth;
        subWrap.classList.add('marquee-bounce-pause');
      }
    }

    const activeCrateWrap = els.recordList.querySelector('.record-card.selected .crate-title-wrap');
    if (activeCrateWrap) {
      const item = activeCrateWrap.querySelector('.marquee-item');
      activeCrateWrap.classList.remove('marquee-bounce-pause');
      activeCrateWrap.style.removeProperty('--marquee-shift');
      activeCrateWrap.style.removeProperty('--marquee-duration');
      if (item) {
        const overflow = item.scrollWidth - activeCrateWrap.clientWidth;
        if (overflow > 4) {
          const shift = Math.ceil(overflow + 22);
          const duration = Math.max(8, Math.min(16, 6 + shift / 24)).toFixed(1) + 's';
          activeCrateWrap.style.setProperty('--marquee-shift', shift + 'px');
          activeCrateWrap.style.setProperty('--marquee-duration', duration);
          void activeCrateWrap.offsetWidth;
          activeCrateWrap.classList.add('marquee-bounce-pause');
        }
      }
    }
  }

  function updateFavUI() {
    const rec = RECORDS[state.activeRecordIndex];
    const isFav = rec && state.favorites.has(rec.id);
    els.nowPlayingFavBtn.classList.toggle('is-fav', Boolean(isFav));
    const activeFavCount = RECORDS.filter(r => state.favorites.has(r.id)).length;
    els.favCountBadge.textContent = activeFavCount > 0 ? String(activeFavCount) : '';
  }

  function updatePlaybackUI() {
    const rec = RECORDS[state.activeRecordIndex];
    els.tonearm.classList.toggle('playing', state.isPlaying);
    els.powerLed.classList.toggle('on', state.isPlaying);

    // Consistent w-5 h-5 play/pause SVG icon size
    const svgPause = '<svg class="w-5 h-5 fill-current" viewBox="0 0 24 24"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
    const svgPlay = '<svg class="w-5 h-5 fill-current ml-0.5" viewBox="0 0 24 24"><polygon points="7,4 20,12 7,20"/></svg>';
    const dockPlayBtn = document.getElementById('dockPlayPauseBtn');
    if (dockPlayBtn) dockPlayBtn.innerHTML = state.isPlaying ? svgPause : svgPlay;

    const isLocal = rec && rec.type === 'local';
    const isYouTube = rec && rec.type === 'youtube';
    const isYtPlaylist = Boolean(isYouTube && rec.ytListId);
    const canSeek = isLocal || isYouTube;
    els.trackSeekSlider.disabled = !canSeek;
    els.trackSeekSlider.style.opacity = canSeek ? '1' : '0.35';
    if (!canSeek) {
      els.trackCurrentTime.textContent = 'LIVE';
      els.trackDuration.textContent = rec && rec.type === 'synth' ? 'SYNTH' : '24/7';
      els.trackSeekSlider.value = '1000';
      syncSliderFill(els.trackSeekSlider);
    }
    const ytCounterEl = document.getElementById('ytPlaylistCounter');
    if (ytCounterEl) ytCounterEl.classList.toggle('hidden', !isYtPlaylist);

    if (state.isPlaying) {
      if (state.streamBuffering && rec && (rec.type === 'stream' || rec.type === 'youtube')) {
        els.statusDot.className = 'w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0';
        els.statusText.textContent = isYouTube ? 'Loading YouTube...' : 'Connecting Stream...';
        els.fftStatusLabel.textContent = 'SYNCING';
      } else {
        els.statusDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0';
        if (isLocal) {
          els.statusText.textContent = 'Playing Local Track';
          els.fftStatusLabel.textContent = 'REAL FFT';
        } else if (isYouTube) {
          els.statusText.textContent = 'YT Music • Live';
          els.fftStatusLabel.textContent = 'STREAM SYNC';
        } else if (rec && rec.type === 'stream') {
          els.statusText.textContent = 'LIVE • Streaming';
          els.fftStatusLabel.textContent = state.usingFallbackStream ? 'STREAM SYNC' : 'LIVE FFT';
        } else {
          els.statusText.textContent = 'Spinning Synth';
          els.fftStatusLabel.textContent = 'REAL FFT';
        }
      }
    } else {
      els.statusDot.className = 'w-1.5 h-1.5 rounded-full bg-zinc-500 shrink-0';
      els.statusText.textContent = 'Standby';
      els.fftStatusLabel.textContent = 'IDLE';
    }

    if (rec) applyNowPlayingDisplay(rec);
    renderRecordList();
    updateFavUI();
    audioEngine.updateMediaSession();
    requestAnimationFrame(syncMarquees);
  }

  // ==========================================
  // FAVORITES, FILTERING, SELECTION & SAFE CRATE RENDER
  // ==========================================
  function toggleFavorite(recordId, showFeedback = true) {
    const rec = RECORDS.find(r => r.id === recordId);
    if (!rec) return;
    if (state.favorites.has(recordId)) {
      state.favorites.delete(recordId);
      if (showFeedback) showToast(`Removed "${rec.title}" from favorites`);
    } else {
      state.favorites.add(recordId);
      if (showFeedback) showToast(`Added "${rec.title}" to favorites`);
    }
    savePrefs();
    updateFavUI();
    renderRecordList();
    els.nowPlayingFavBtn.classList.remove('pop-burst');
    void els.nowPlayingFavBtn.offsetWidth;
    els.nowPlayingFavBtn.classList.add('pop-burst');
  }

  function getFilteredEntries() {
    const q = (state.crateSearch || '').trim().toLowerCase();
    return RECORDS.map((rec, idx) => ({ rec, idx })).filter(({ rec }) => {
      if (state.crateFilter === 'fav' && !state.favorites.has(rec.id)) return false;
      if (state.crateFilter.startsWith('col:')) {
        const colId = state.crateFilter.slice(4);
        const assigned = state.stationCollections[rec.id] || [];
        if (!assigned.includes(colId)) return false;
      } else if (state.crateFilter !== 'all' && state.crateFilter !== 'fav' && rec.category !== state.crateFilter) {
        return false;
      }
      if (q) {
        const hay = `${rec.title} ${rec.subtitle} ${rec.type} ${rec.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function handleTrackEnded() {
    const activeRec = RECORDS[state.activeRecordIndex];
    if (!activeRec) return;
    if (state.repeatMode === 'off') {
      audioEngine.togglePlay(false);
      if (activeRec.type === 'local') {
        els.customAudioEl.currentTime = 0;
      }
      showToast('Playback finished.');
      return;
    }
    if (state.repeatMode === 'one') {
      if (activeRec.type === 'local') audioEngine.restartLocalTrack();
      else if (activeRec.type === 'youtube') ytController.restartCurrent();
      return;
    }
    stepTrack(1, { autoAdvance: true });
  }

  function stepTrack(delta, { autoAdvance = false } = {}) {
    const activeRec = RECORDS[state.activeRecordIndex];
    if (activeRec && activeRec.type === 'youtube' && activeRec.ytListId && state.isPlaying && !autoAdvance) {
      if (ytController.stepPlaylist(delta)) return;
    }
    const pool = getFilteredEntries().map(x => x.idx);
    const list = pool.length > 0 ? pool : RECORDS.map((_, i) => i);
    if (list.length === 0) return;

    if (list.length === 1 && autoAdvance && activeRec) {
      if (activeRec.type === 'local') { audioEngine.restartLocalTrack(); return; }
      if (activeRec.type === 'youtube') { ytController.restartCurrent(); return; }
    }

    const currentId = activeRec ? activeRec.id : '';
    let nextIdx;
    if (state.shuffle && list.length > 1) {
      if (delta < 0) {
        const histIdx = popPreviousHistoryIdx(list, state.activeRecordIndex);
        nextIdx = histIdx !== -1 ? histIdx : pickNextShuffledIdx(list, state.activeRecordIndex);
      } else {
        pushPlayHistory(currentId);
        nextIdx = pickNextShuffledIdx(list, state.activeRecordIndex);
      }
    } else {
      if (delta > 0) pushPlayHistory(currentId);
      const pos = list.indexOf(state.activeRecordIndex);
      const nextPos = pos === -1 ? 0 : (pos + delta + list.length) % list.length;
      nextIdx = list[nextPos];
    }

    if (nextIdx === state.activeRecordIndex && autoAdvance && activeRec) {
      if (activeRec.type === 'local') { audioEngine.restartLocalTrack(); return; }
      if (activeRec.type === 'youtube') { ytController.restartCurrent(); return; }
    }
    selectRecord(nextIdx, true);
  }

  function selectRecord(index, autoPlay = false) {
    if (!RECORDS[index]) index = 0;
    const prevIndex = state.activeRecordIndex;
    const wasPlaying = state.isPlaying;
    const targetRec = RECORDS[index];
    const shouldCrossfade = wasPlaying && prevIndex !== index && state.crossfadeSec > 0 && targetRec && targetRec.type !== 'youtube';

    state.activeRecordIndex = index;
    state.activeRecordId = targetRec.id;
    if (prevIndex !== index) {
      state.streamElapsedSec = 0;
      state.streamConfirmedLiveFft = false;
      liveTrackOverride = null;
    }

    document.documentElement.style.setProperty('--accent-1', targetRec.accent1);
    document.documentElement.style.setProperty('--accent-2', targetRec.accent2);
    document.documentElement.style.setProperty('--accent-glow', targetRec.glow);

    els.vinylCoverImg.src = targetRec.cover;
    if (state.dynamicColorSync) visualizer.extractCoverAccent(targetRec.cover);
    applyNowPlayingDisplay(targetRec);

    updateFavUI();
    renderRecordList();
    requestAnimationFrame(syncMarquees);
    savePrefs();

    if (shouldCrossfade) {
      const isStreamTarget = targetRec.type === 'stream';
      audioEngine.startCrossfadeTransition((tok) => {
        audioEngine.togglePlay(true, { waitStreamFade: isStreamTarget });
        audioEngine.finishCrossfadeFadeIn(tok, isStreamTarget);
      });
      return;
    }

    audioEngine.cancelCrossfade(true);
    if (autoPlay || wasPlaying) {
      audioEngine.togglePlay(true);
    } else {
      metadataPoller.stop();
      updatePlaybackUI();
    }
  }

  function renderRecordList() {
    if (els.stationCountLabel) {
      els.stationCountLabel.textContent = RECORDS.length + ' STATIONS';
    }
    const q = (state.crateSearch || '').trim().toLowerCase();
    const filtered = getFilteredEntries();

    if (filtered.length === 0) {
      const emptyTitle = q ? 'No matching stations' : 'No favorites yet';
      const emptySub = q
        ? 'Try a different keyword or clear the filter.'
        : 'Tap the heart icon on any station to save it here.';
      els.recordList.innerHTML = `
        <div class="py-8 px-3 text-center rounded-2xl border border-dashed border-white/10 bg-white/[0.02]">
          <p class="text-xs font-medium text-white/65">${escapeHtml(emptyTitle)}</p>
          <p class="text-[11px] text-white/40 mt-1">${escapeHtml(emptySub)}</p>
        </div>
      `;
      return;
    }

    els.recordList.innerHTML = filtered.map(({ rec, idx }) => {
      const isSelected = idx === state.activeRecordIndex;
      const isFav = state.favorites.has(rec.id);
      const badgeClass = rec.type === 'local'
        ? 'bg-sky-500/20 text-sky-300'
        : (rec.type === 'youtube'
          ? 'bg-rose-500/20 text-rose-300'
          : (rec.type === 'stream' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-fuchsia-500/20 text-fuchsia-300'));
      const badgeText = rec.type === 'local' ? 'LOCAL' : (rec.type === 'youtube' ? (rec.ytListId ? 'YT LIST' : 'YT') : (rec.type === 'stream' ? 'LIVE' : 'SYNTH'));
      const safeTitle = escapeHtml(rec.title);
      const safeSub = escapeHtml(rec.subtitle);
      const safeId = escapeHtml(rec.id);
      const safeCover = escapeHtml(sanitizeUrl(rec.cover, { allowRelativeAsset: true, allowBlob: true, allowImageData: true, requireHttps: true }) || COVERS.velvet);
      const canDelete = Boolean(rec.isCustom || rec.type === 'local');

      return `
        <div
          role="button"
          tabindex="0"
          data-record-idx="${idx}"
          class="record-card ${isSelected ? 'selected' : ''} w-full p-2 rounded-2xl flex items-center gap-2.5 text-left cursor-pointer"
        >
          <img src="${safeCover}" alt="${safeTitle}" class="w-10 h-10 rounded-xl object-cover shrink-0 border border-white/15" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              ${isSelected
                ? `<div class="marquee-viewport crate-title-wrap flex-1 min-w-0"><div class="marquee-track"><span class="marquee-item text-xs font-semibold text-white">${safeTitle}</span></div></div>`
                : `<span class="text-xs font-semibold text-white truncate">${safeTitle}</span>`
              }
              <span class="px-1.5 py-0.5 rounded text-[9px] font-mono-num uppercase tracking-wider shrink-0 ${badgeClass}">${badgeText}</span>
            </div>
            <div class="text-[11px] text-white/50 truncate">${safeSub}</div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${isSelected && state.isPlaying ? '<div class="eq-bars" aria-hidden="true"><span></span><span></span><span></span></div>' : ''}
            ${canDelete ? `
            <button
              type="button"
              data-del-id="${safeId}"
              aria-label="Remove station"
              title="Remove station"
              class="text-white/30 hover:text-rose-400 p-1 rounded-full hover:bg-white/10 transition"
            >
              <svg class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>
            </button>` : ''}
            <button
              type="button"
              data-fav-id="${safeId}"
              aria-label="Toggle favorite"
              class="fav-btn ${isFav ? 'is-fav' : 'text-white/30 hover:text-rose-300'} p-1.5 rounded-full hover:bg-white/10"
            >
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20s-7-4.5-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.5-9 9-9 9z"/></svg>
            </button>
          </div>
        </div>
      `;
    }).join('');

    els.recordList.querySelectorAll('[data-record-idx]').forEach(row => {
      row.addEventListener('click', () => selectRecord(Number(row.getAttribute('data-record-idx')), true));
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectRecord(Number(row.getAttribute('data-record-idx')), true);
        }
      });
    });

    els.recordList.querySelectorAll('[data-fav-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(btn.getAttribute('data-fav-id'));
      });
    });

    els.recordList.querySelectorAll('[data-del-id]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const delId = btn.getAttribute('data-del-id');
        const idx = RECORDS.findIndex(r => r.id === delId);
        if (idx === -1) return;
        const removed = RECORDS[idx];
        const wasActive = idx === state.activeRecordIndex;

        RECORDS.splice(idx, 1);
        state.favorites.delete(delId);
        delete state.stationCollections[delId];

        if (removed.type === 'local') {
          if (removed.fileUrl && removed.fileUrl.startsWith('blob:')) {
            if (els.customAudioEl.src === removed.fileUrl) {
              els.customAudioEl.pause();
              els.customAudioEl.removeAttribute('src');
            }
            URL.revokeObjectURL(removed.fileUrl);
          }
          if (removed.isPersistedLocal) {
            await deleteLocalTrackFromDb(delId);
          }
        } else {
          saveCustomStations(RECORDS);
        }

        if (wasActive) {
          selectRecord(0, state.isPlaying);
        } else {
          if (idx < state.activeRecordIndex) state.activeRecordIndex--;
          savePrefs();
          renderRecordList();
        }
        showToast('Track removed from Crate.');
      });
    });
  }

  // ==========================================
  // LOCAL AUDIO UPLOAD (ID3 + INDEXEDDB)
  // ==========================================
  function resetCrateFilterToAll() {
    state.crateFilter = 'all';
    document.querySelectorAll('.crate-filter').forEach(b => {
      const active = b.getAttribute('data-filter') === 'all';
      const isFavTab = b.getAttribute('data-filter') === 'fav';
      b.className = (active
        ? 'crate-filter py-1 px-1 rounded-lg text-[10px] font-medium bg-white/15 text-white transition whitespace-nowrap'
        : 'crate-filter py-1 px-1 rounded-lg text-[10px] font-medium text-white/55 hover:text-white transition whitespace-nowrap')
        + (isFavTab ? ' inline-flex items-center justify-center gap-0.5' : ' text-center');
    });
    renderCustomCollectionStrip();
  }

  async function addUploadedFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    const audioFiles = Array.from(fileList).filter(f =>
      (f.type && (f.type.startsWith('audio/') || f.type === 'video/mp4')) ||
      /\.(mp3|wav|m4a|mp4a|mp4|aac|ogg|flac|opus|webm)$/i.test(f.name)
    );
    if (audioFiles.length === 0) {
      showToast('Please select an audio file (.mp3, .wav, .m4a, .aac, .flac, .ogg).');
      return;
    }

    audioEngine.initAudioEngine();
    const coverPool = [COVERS.velvet, COVERS.tokyo, COVERS.amber];
    const palettePool = [
      { accent1: '#ec4899', accent2: '#8b5cf6', glow: 'rgba(236, 72, 153, 0.36)', bgTint: [34, 12, 38], orbColors: ['#ec4899', '#8b5cf6', '#38bdf8'] },
      { accent1: '#06b6d4', accent2: '#10b981', glow: 'rgba(6, 182, 212, 0.36)', bgTint: [10, 28, 34], orbColors: ['#06b6d4', '#10b981', '#a855f7'] },
      { accent1: '#f59e0b', accent2: '#ef4444', glow: 'rgba(245, 158, 11, 0.36)', bgTint: [38, 18, 14], orbColors: ['#f59e0b', '#ef4444', '#fb7185'] }
    ];

    let quotaWarned = false;
    const ordered = audioFiles.slice().reverse();

    for (let idx = 0; idx < ordered.length; idx++) {
      const file = ordered[idx];
      const meta = await parseAudioMetadata(file);
      const url = URL.createObjectURL(file);
      const fallbackName = file.name.replace(/\.[^/.]+$/, '');
      const title = (meta.title || fallbackName).slice(0, 100);
      const subtitle = meta.artist
        ? `${meta.artist}${meta.album ? ' • ' + meta.album : ''}`.slice(0, 120)
        : 'Local Audio • Real-Time FFT';
      const pal = palettePool[idx % palettePool.length];
      const cover = meta.coverDataUrl || coverPool[idx % coverPool.length];
      const id = 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);

      let persisted = false;
      try {
        await saveLocalTrackToDb({
          id,
          title,
          subtitle,
          fileBlob: file,
          coverDataUrl: meta.coverDataUrl || '',
          fallbackCover: coverPool[idx % coverPool.length],
          accent1: pal.accent1,
          accent2: pal.accent2,
          glow: pal.glow,
          bgTint: pal.bgTint,
          orbColors: pal.orbColors,
          createdAt: Date.now() + idx
        });
        persisted = true;
      } catch (_) {
        if (!quotaWarned) {
          quotaWarned = true;
          showToast('Browser storage full — track loaded for this session only.');
        }
      }

      RECORDS.unshift({
        id,
        title,
        subtitle,
        category: 'lofi',
        type: 'local',
        isCustom: true,
        isPersistedLocal: persisted,
        fileUrl: url,
        bpm: 80,
        cover,
        accent1: pal.accent1,
        accent2: pal.accent2,
        glow: pal.glow,
        bgTint: pal.bgTint,
        orbColors: pal.orbColors
      });
    }

    resetCrateFilterToAll();
    selectRecord(0, true);
    showToast(audioFiles.length === 1
      ? `Added "${RECORDS[0].title}" to turntable`
      : `Added ${audioFiles.length} audio tracks to Crate`
    );
  }

  // ==========================================
  // CUSTOM COLLECTIONS
  // ==========================================
  function renderCustomCollectionStrip() {
    const strip = document.getElementById('customCollectionStrip');
    if (!strip) return;
    if (!state.customCollections.length) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }
    strip.classList.remove('hidden');
    strip.innerHTML = state.customCollections.map(col => {
      const active = state.crateFilter === 'col:' + col.id;
      return `<button type="button" data-col-filter="${escapeHtml(col.id)}" class="px-2.5 py-1 rounded-full text-[10px] font-medium whitespace-nowrap transition ${active ? 'bg-sky-500/30 text-white border border-sky-400/50' : 'bg-white/[0.06] text-white/65 border border-white/10 hover:text-white'}">${escapeHtml(col.name)}</button>`;
    }).join('');
    strip.querySelectorAll('[data-col-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        const target = 'col:' + btn.getAttribute('data-col-filter');
        state.crateFilter = state.crateFilter === target ? 'all' : target;
        document.querySelectorAll('.crate-filter').forEach(b => {
          const isAll = b.getAttribute('data-filter') === state.crateFilter;
          b.classList.toggle('bg-white/15', isAll);
          b.classList.toggle('text-white', isAll);
          b.classList.toggle('text-white/55', !isAll);
        });
        renderCustomCollectionStrip();
        renderRecordList();
      });
    });
  }

  function renderCollectionManager() {
    const listEl = document.getElementById('collectionManagerList');
    if (!listEl) return;
    const activeRec = RECORDS[state.activeRecordIndex];
    if (!state.customCollections.length) {
      listEl.innerHTML = '<span class="text-[11px] text-white/40">Create a collection to group Radio, YouTube, and Local tracks.</span>';
      return;
    }
    listEl.innerHTML = state.customCollections.map(col => {
      const assigned = activeRec && (state.stationCollections[activeRec.id] || []).includes(col.id);
      const safeId = escapeHtml(col.id);
      const safeName = escapeHtml(col.name);
      return `
        <div class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] ${assigned ? 'bg-sky-500/25 border border-sky-400/50 text-white' : 'bg-white/[0.06] border border-white/10 text-white/75'}">
          <button type="button" data-assign-col="${safeId}" class="hover:text-white">${assigned ? '+ ' : ''}${safeName}</button>
          <button type="button" data-del-col="${safeId}" aria-label="Delete collection" class="text-white/40 hover:text-rose-400 ml-0.5">x</button>
        </div>`;
    }).join('');
    listEl.querySelectorAll('[data-assign-col]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!activeRec) return;
        const colId = btn.getAttribute('data-assign-col');
        const list = state.stationCollections[activeRec.id] || [];
        if (list.includes(colId)) {
          state.stationCollections[activeRec.id] = list.filter(x => x !== colId);
          showToast(`Removed "${activeRec.title}" from collection`);
        } else {
          state.stationCollections[activeRec.id] = [...list, colId];
          showToast(`Added "${activeRec.title}" to collection`);
        }
        savePrefs();
        renderCollectionManager();
        renderRecordList();
      });
    });
    listEl.querySelectorAll('[data-del-col]').forEach(btn => {
      btn.addEventListener('click', () => {
        const colId = btn.getAttribute('data-del-col');
        state.customCollections = state.customCollections.filter(c => c.id !== colId);
        // Prune deleted colId from every station's collection array
        for (const [recId, arr] of Object.entries(state.stationCollections)) {
          const next = arr.filter(x => x !== colId);
          if (next.length > 0) state.stationCollections[recId] = next;
          else delete state.stationCollections[recId];
        }
        if (state.crateFilter === 'col:' + colId) state.crateFilter = 'all';
        savePrefs();
        renderCollectionManager();
        renderCustomCollectionStrip();
        renderRecordList();
      });
    });
  }

  // ==========================================
  // MODALS WITH FOCUS TRAP & RESTORATION
  // ==========================================
  function openYtModal() {
    if (!ytModal) return;
    ytModal.classList.remove('hidden');
    ytModal.classList.add('flex');
    ytController.ensureApi();
    ytModalTrap.activate();
  }

  function closeYtModal() {
    if (!ytModal) return;
    ytModal.classList.add('hidden');
    ytModal.classList.remove('flex');
    ytModalTrap.deactivate();
  }

  function switchSettingsTab(tab) {
    document.querySelectorAll('.settings-tab-btn').forEach(b => {
      const active = b.getAttribute('data-settings-tab') === tab;
      b.className = active
        ? 'settings-tab-btn py-1.5 px-1 rounded-lg text-[11px] font-medium bg-white/15 text-white transition whitespace-nowrap'
        : 'settings-tab-btn py-1.5 px-1 rounded-lg text-[11px] font-medium text-white/60 hover:text-white transition whitespace-nowrap';
    });
    const map = {
      audio: document.getElementById('settingsTabAudio'),
      ambience: document.getElementById('settingsTabAmbience'),
      appearance: document.getElementById('settingsTabAppearance'),
      focus: document.getElementById('settingsTabFocus'),
      shortcuts: document.getElementById('settingsTabShortcuts')
    };
    Object.entries(map).forEach(([k, el]) => {
      if (!el) return;
      el.classList.toggle('hidden', k !== tab);
      el.classList.toggle('flex', k === tab);
    });
    syncAllSliders();
  }

  function openSettingsModal(tab = 'audio') {
    if (!settingsModal) return;
    settingsModal.classList.remove('hidden');
    settingsModal.classList.add('flex');
    switchSettingsTab(tab);
    renderCollectionManager();
    pomodoro.render();
    settingsModalTrap.activate();
  }

  function closeSettingsModal() {
    if (!settingsModal) return;
    settingsModal.classList.add('hidden');
    settingsModal.classList.remove('flex');
    settingsModalTrap.deactivate();
  }

  // ==========================================
  // CLOCK
  // ==========================================
  function updateClock() {
    if (document.hidden) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const minuteKey = `${hh}:${mm}`;
    if (minuteKey !== lastClockMinuteKey) {
      lastClockMinuteKey = minuteKey;
      els.clockTime.textContent = minuteKey;
    }
    els.clockSeconds.textContent = ss;
    const dateKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
    if (dateKey !== lastClockDateKey) {
      lastClockDateKey = dateKey;
      els.clockDate.textContent = now.toLocaleDateString('en-US', {
        weekday: 'short',
        day: 'numeric',
        month: 'short'
      });
    }
  }

  function startClockLoop() {
    if (clockIntervalId) return;
    updateClock();
    clockIntervalId = setInterval(updateClock, 1000);
  }

  function stopClockLoop() {
    if (clockIntervalId) {
      clearInterval(clockIntervalId);
      clockIntervalId = null;
    }
  }

  // ==========================================
  // SEEK & VOLUME HELPERS
  // ==========================================
  function seekBySeconds(deltaSec) {
    const rec = RECORDS[state.activeRecordIndex];
    if (!rec) return;
    if (rec.type === 'local' && Number.isFinite(els.customAudioEl.duration)) {
      els.customAudioEl.currentTime = clamp(els.customAudioEl.currentTime + deltaSec, 0, els.customAudioEl.duration);
      showToast(deltaSec > 0 ? 'Seek +10s' : 'Seek -10s');
    } else if (rec.type === 'youtube' && ytController.seekBySeconds(deltaSec)) {
      showToast(deltaSec > 0 ? 'Seek +10s' : 'Seek -10s');
    }
  }

  function adjustMasterVolume(deltaPct) {
    const nextPct = clamp(Math.round(state.volumes.music * 100) + deltaPct, 0, 100);
    state.volumes.music = nextPct / 100;
    syncVolumeUI();
    if (state.muted && nextPct > 0) els.muteAllBtn.click();
    audioEngine.syncAudioVolumes();
    savePrefs();
  }

  // ==========================================
  // EVENT BINDINGS
  // ==========================================
  function bindEvents() {
    let vinylSwipedAt = 0;
    let swipeStartX = 0;
    let swipeStartY = 0;

    els.vinylDisc.addEventListener('click', () => {
      if (Date.now() - vinylSwipedAt < 380) return;
      audioEngine.togglePlay();
    });
    els.vinylDisc.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        audioEngine.togglePlay();
      }
    });
    els.vinylDisc.addEventListener('touchstart', (e) => {
      if (e.touches.length === 1) {
        swipeStartX = e.touches[0].clientX;
        swipeStartY = e.touches[0].clientY;
      }
    }, { passive: true });
    els.vinylDisc.addEventListener('touchend', (e) => {
      if (!swipeStartX || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - swipeStartX;
      const dy = e.changedTouches[0].clientY - swipeStartY;
      swipeStartX = 0;
      swipeStartY = 0;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        vinylSwipedAt = Date.now();
        stepTrack(dx < 0 ? 1 : -1);
      }
    }, { passive: true });

    if (els.rpmToggleBtn) {
      els.rpmToggleBtn.addEventListener('click', () => applyRpm(state.rpm === 45 ? 33 : 45, true));
    }
    document.querySelectorAll('.rpm-setting-btn').forEach(btn => {
      btn.addEventListener('click', () => applyRpm(Number(btn.getAttribute('data-rpm')), true));
    });

    const beginSeek = () => { state.isUserSeeking = true; };
    const endSeek = () => {
      if (!state.isUserSeeking) return;
      state.isUserSeeking = false;
      const rec = RECORDS[state.activeRecordIndex];
      const ratio = Number(els.trackSeekSlider.value) / 1000;
      if (rec && rec.type === 'youtube') {
        ytController.seekRatio(ratio);
      } else if (rec && rec.type === 'local') {
        const dur = els.customAudioEl.duration;
        if (Number.isFinite(dur) && dur > 0) {
          audioEngine.resetAutoCrossfade();
          els.customAudioEl.currentTime = ratio * dur;
        }
      }
    };
    els.trackSeekSlider.addEventListener('pointerdown', beginSeek);
    els.trackSeekSlider.addEventListener('touchstart', beginSeek, { passive: true });
    els.trackSeekSlider.addEventListener('pointerup', endSeek);
    els.trackSeekSlider.addEventListener('pointercancel', () => { state.isUserSeeking = false; });
    els.trackSeekSlider.addEventListener('touchend', endSeek, { passive: true });
    els.trackSeekSlider.addEventListener('change', endSeek);
    els.trackSeekSlider.addEventListener('input', () => {
      const rec = RECORDS[state.activeRecordIndex];
      const ratio = Number(els.trackSeekSlider.value) / 1000;
      if (rec && rec.type === 'local') {
        const dur = els.customAudioEl.duration;
        if (Number.isFinite(dur) && dur > 0) {
          audioEngine.resetAutoCrossfade();
          els.trackCurrentTime.textContent =
            `${String(Math.floor((ratio * dur) / 60)).padStart(2, '0')}:${String(Math.floor((ratio * dur) % 60)).padStart(2, '0')}`;
          if (!state.isUserSeeking) {
            els.customAudioEl.currentTime = ratio * dur;
          }
        }
      } else if (rec && rec.type === 'youtube' && !state.isUserSeeking) {
        ytController.seekRatio(ratio);
      }
    });

    els.audioFileInput.addEventListener('change', (e) => {
      addUploadedFiles(e.target.files);
      e.target.value = '';
    });

    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        addUploadedFiles(e.dataTransfer.files);
      }
    });

    els.fullscreenBtn.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => showToast('Press F11 to toggle fullscreen.'));
      } else {
        document.exitFullscreen?.();
      }
    });

    els.muteAllBtn.addEventListener('click', () => {
      state.muted = !state.muted;
      const muteWrap = document.getElementById('muteIconWrap');
      if (muteWrap) {
        muteWrap.innerHTML = state.muted
          ? '<svg class="w-4 h-4 text-rose-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polygon points="4,9 9,9 14,5 14,19 9,15 4,15"/><line x1="18" y1="9" x2="22" y2="15"/><line x1="22" y1="9" x2="18" y2="15"/></svg>'
          : '<svg class="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="4,9 9,9 14,5 14,19 9,15 4,15"/><path d="M18 9a4 4 0 0 1 0 6"/></svg>';
      }
      audioEngine.syncAudioVolumes();
    });

    els.musicVol.addEventListener('input', () => {
      const val = Number(els.musicVol.value);
      state.volumes.music = val / 100;
      els.musicVolVal.textContent = val + '%';
      audioEngine.syncAudioVolumes();
    });
    els.musicVol.addEventListener('change', () => savePrefs());

    document.querySelectorAll('.crate-filter').forEach(btn => {
      btn.addEventListener('click', () => {
        state.crateFilter = btn.getAttribute('data-filter');
        document.querySelectorAll('.crate-filter').forEach(b => {
          const active = b.getAttribute('data-filter') === state.crateFilter;
          const isFavTab = b.getAttribute('data-filter') === 'fav';
          b.className = (active
            ? 'crate-filter py-1 px-1 rounded-lg text-[10px] font-medium bg-white/15 text-white transition whitespace-nowrap'
            : 'crate-filter py-1 px-1 rounded-lg text-[10px] font-medium text-white/55 hover:text-white transition whitespace-nowrap')
            + (isFavTab ? ' inline-flex items-center justify-center gap-0.5' : ' text-center');
        });
        renderCustomCollectionStrip();
        renderRecordList();
      });
    });

    els.prevTrackBtn.addEventListener('click', () => stepTrack(-1));
    els.nextTrackBtn.addEventListener('click', () => stepTrack(1));
    els.nowPlayingFavBtn.addEventListener('click', () => {
      const rec = RECORDS[state.activeRecordIndex];
      if (rec) toggleFavorite(rec.id);
    });

    const dockPlayPauseBtn = document.getElementById('dockPlayPauseBtn');
    if (dockPlayPauseBtn) dockPlayPauseBtn.addEventListener('click', () => audioEngine.togglePlay());

    const repeatModeBtn = document.getElementById('repeatModeBtn');
    if (repeatModeBtn) {
      repeatModeBtn.addEventListener('click', () => {
        const order = ['all', 'one', 'off'];
        const curIdx = order.indexOf(state.repeatMode);
        state.repeatMode = order[(curIdx + 1) % order.length];
        syncRepeatUI();
        savePrefs();
        const msg = state.repeatMode === 'one'
          ? 'Repeat: One Track'
          : (state.repeatMode === 'all' ? 'Repeat: All (Loop Queue)' : 'Repeat: Off (Stop at End)');
        showToast(msg);
      });
    }

    const ytShuffleBtn = document.getElementById('ytShuffleBtn');
    if (ytShuffleBtn) {
      ytShuffleBtn.addEventListener('click', () => {
        state.shuffle = !state.shuffle;
        resetShuffleBag();
        syncShuffleUI();
        savePrefs();
        showToast(state.shuffle ? 'Shuffle: ON' : 'Shuffle: OFF');
      });
    }

    document.querySelectorAll('.viz-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.vizMode = btn.getAttribute('data-viz');
        visualizer.resizeCanvas();
        visualizer.wake();
        syncVizButtons();
        savePrefs();
      });
    });

    // Search
    const crateSearchInput = document.getElementById('crateSearchInput');
    const crateSearchClearBtn = document.getElementById('crateSearchClearBtn');
    if (crateSearchInput) {
      crateSearchInput.addEventListener('input', () => {
        state.crateSearch = crateSearchInput.value;
        if (crateSearchClearBtn) crateSearchClearBtn.classList.toggle('hidden', !state.crateSearch.trim());
        renderRecordList();
      });
    }
    if (crateSearchClearBtn && crateSearchInput) {
      crateSearchClearBtn.addEventListener('click', () => {
        crateSearchInput.value = '';
        state.crateSearch = '';
        crateSearchClearBtn.classList.add('hidden');
        renderRecordList();
        crateSearchInput.focus();
      });
    }

    // Glass & Theme
    [document.getElementById('quickGlassToggleBtn'), document.getElementById('liquidGlassToggle')].forEach(btn => {
      if (!btn) return;
      btn.addEventListener('click', () => {
        applyLiquidGlassMode(!state.liquidGlass, true);
        savePrefs();
      });
    });
    if (els.glassClaritySlider) {
      els.glassClaritySlider.addEventListener('input', () => applyGlassClarity(els.glassClaritySlider.value));
      els.glassClaritySlider.addEventListener('change', () => savePrefs());
    }
    const themeToggleBtn = document.getElementById('themeToggleBtn');
    if (themeToggleBtn) {
      themeToggleBtn.addEventListener('click', () => {
        applyThemeMode(isLightThemeActive() ? 'dark' : 'light', true);
        savePrefs();
      });
    }
    document.querySelectorAll('.theme-mode-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        applyThemeMode(btn.getAttribute('data-theme-mode'), true);
        savePrefs();
      });
    });
    if (systemLightMedia && typeof systemLightMedia.addEventListener === 'function') {
      systemLightMedia.addEventListener('change', () => {
        if (state.themeMode === 'auto') applyThemeMode('auto', false);
      });
    }

    document.querySelectorAll('.vinyl-finish-btn').forEach(btn => {
      btn.addEventListener('click', () => applyVinylFinish(btn.getAttribute('data-vinyl-finish'), true));
    });

    // EQ & Crossfade & Sleep
    document.querySelectorAll('.eq-btn').forEach(btn => {
      btn.addEventListener('click', () => audioEngine.applyEQPreset(btn.getAttribute('data-eq'), true));
    });
    document.querySelectorAll('.sleep-btn').forEach(btn => {
      btn.addEventListener('click', () => audioEngine.setSleepTimer(Number(btn.getAttribute('data-sleep')) || 0));
    });
    document.querySelectorAll('.xfade-btn').forEach(btn => {
      btn.addEventListener('click', () => audioEngine.applyCrossfadeSetting(Number(btn.getAttribute('data-xfade')) || 0, true));
    });

    [
      ['customEqLow', 'low'],
      ['customEqMid', 'mid'],
      ['customEqHigh', 'high']
    ].forEach(([id, band]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        state.customEq[band] = Number(el.value);
        syncCustomEqUI();
        audioEngine.applyEQPreset('custom', false);
      });
      el.addEventListener('change', () => savePrefs());
    });
    const resetCustomEqBtn = document.getElementById('resetCustomEqBtn');
    if (resetCustomEqBtn) {
      resetCustomEqBtn.addEventListener('click', () => {
        state.customEq = { low: 0, mid: 0, high: 0 };
        syncCustomEqUI();
        audioEngine.applyEQPreset('custom', true);
      });
    }

    const pitchSlider = document.getElementById('pitchSlider');
    if (pitchSlider) {
      pitchSlider.addEventListener('input', () => applyPitch(pitchSlider.value, false));
      pitchSlider.addEventListener('change', () => savePrefs());
    }
    const pitchResetBtn = document.getElementById('pitchResetBtn');
    if (pitchResetBtn) pitchResetBtn.addEventListener('click', () => applyPitch(0, true));

    // Switches
    const autoReconnectToggle = document.getElementById('autoReconnectToggle');
    if (autoReconnectToggle) {
      autoReconnectToggle.addEventListener('click', () => {
        state.autoReconnect = !state.autoReconnect;
        syncSwitches();
        savePrefs();
        showToast(state.autoReconnect ? 'Auto-Reconnect enabled' : 'Auto-Reconnect disabled');
      });
    }
    const dynamicColorToggle = document.getElementById('dynamicColorToggle');
    if (dynamicColorToggle) {
      dynamicColorToggle.addEventListener('click', () => {
        state.dynamicColorSync = !state.dynamicColorSync;
        syncSwitches();
        savePrefs();
        const rec = RECORDS[state.activeRecordIndex];
        if (rec) {
          if (state.dynamicColorSync) visualizer.extractCoverAccent(els.vinylCoverImg.getAttribute('src') || rec.cover);
          else {
            document.documentElement.style.setProperty('--accent-1', rec.accent1);
            document.documentElement.style.setProperty('--accent-2', rec.accent2);
            document.documentElement.style.setProperty('--accent-glow', rec.glow);
          }
        }
        showToast(state.dynamicColorSync ? 'Dynamic cover color sync on' : 'Dynamic cover color sync off');
      });
    }
    const needleDropToggle = document.getElementById('needleDropToggle');
    if (needleDropToggle) {
      needleDropToggle.addEventListener('click', () => {
        state.needleDrop = !state.needleDrop;
        syncSwitches();
        savePrefs();
        showToast(state.needleDrop ? 'Needle drop SFX: ON' : 'Needle drop SFX: OFF');
      });
    }

    // Ambience Mixer
    for (const layer of AMBIENCE_LAYERS) {
      const slider = document.getElementById(`amb-${layer}`);
      if (!slider) continue;
      slider.addEventListener('input', () => {
        audioEngine.initAudioEngine();
        state.ambience[layer] = clamp(slider.value, 0, 100);
        syncAmbienceUI();
        audioEngine.ambience.syncLayers({ createIfNeeded: true });
      });
      slider.addEventListener('change', () => savePrefs());
    }
    document.querySelectorAll('.amb-preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-amb-preset');
        const preset = AMBIENCE_PRESETS[key];
        if (!preset) return;
        audioEngine.initAudioEngine();
        state.ambience = { crackle: preset.crackle, rain: preset.rain, fire: preset.fire, tape: preset.tape };
        syncAmbienceUI();
        audioEngine.ambience.syncLayers({ createIfNeeded: true });
        savePrefs();
        showToast(`Ambience: ${preset.label}`);
      });
    });

    // Backdrop & Idle
    document.querySelectorAll('.backdrop-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        customBackdropUrl = '';
        state.backdropPreset = btn.getAttribute('data-backdrop') || 'default';
        applyBackdrop();
        savePrefs();
      });
    });
    const backdropDimSlider = document.getElementById('backdropDimSlider');
    if (backdropDimSlider) {
      backdropDimSlider.addEventListener('input', () => {
        state.backdropDim = Number(backdropDimSlider.value);
        applyBackdrop();
      });
      backdropDimSlider.addEventListener('change', () => savePrefs());
    }
    const backdropFileInput = document.getElementById('backdropFileInput');
    if (backdropFileInput) {
      backdropFileInput.addEventListener('change', () => {
        const file = backdropFileInput.files && backdropFileInput.files[0];
        if (!file) return;
        if (customBackdropUrl) URL.revokeObjectURL(customBackdropUrl);
        customBackdropUrl = URL.createObjectURL(file);
        applyBackdrop();
        showToast('Custom backdrop applied');
        backdropFileInput.value = '';
      });
    }
    const clearBackdropBtn = document.getElementById('clearBackdropBtn');
    if (clearBackdropBtn) {
      clearBackdropBtn.addEventListener('click', () => {
        if (customBackdropUrl) URL.revokeObjectURL(customBackdropUrl);
        customBackdropUrl = '';
        state.backdropPreset = 'default';
        applyBackdrop();
        savePrefs();
        showToast('Backdrop reset to default');
      });
    }
    document.querySelectorAll('.idle-btn').forEach(btn => {
      btn.addEventListener('click', () => applyIdleSetting(btn.getAttribute('data-idle'), true));
    });
    ['pointermove', 'pointerdown', 'keydown', 'touchstart'].forEach(evt => {
      window.addEventListener(evt, resetIdleTimer, { passive: true });
    });

    // Modals & Tabs
    const ytModalBtn = document.getElementById('ytModalBtn');
    const ytModalCloseBtn = document.getElementById('ytModalCloseBtn');
    const ytCancelBtn = document.getElementById('ytCancelBtn');
    const radioCancelBtn = document.getElementById('radioCancelBtn');
    if (ytModalBtn) ytModalBtn.addEventListener('click', openYtModal);
    if (ytModalCloseBtn) ytModalCloseBtn.addEventListener('click', closeYtModal);
    if (ytCancelBtn) ytCancelBtn.addEventListener('click', closeYtModal);
    if (radioCancelBtn) radioCancelBtn.addEventListener('click', closeYtModal);
    if (ytModal) ytModal.addEventListener('click', (e) => { if (e.target === ytModal) closeYtModal(); });

    const settingsBtn = document.getElementById('settingsBtn');
    const settingsCloseBtn = document.getElementById('settingsCloseBtn');
    const quickCollectionBtn = document.getElementById('quickCollectionBtn');
    const focusHeaderBtn = document.getElementById('focusHeaderBtn');
    if (settingsBtn) settingsBtn.addEventListener('click', () => openSettingsModal('audio'));
    if (settingsCloseBtn) settingsCloseBtn.addEventListener('click', closeSettingsModal);
    if (quickCollectionBtn) quickCollectionBtn.addEventListener('click', () => openSettingsModal('shortcuts'));
    if (focusHeaderBtn) focusHeaderBtn.addEventListener('click', () => openSettingsModal('focus'));
    if (settingsModal) settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) closeSettingsModal(); });

    document.querySelectorAll('.settings-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchSettingsTab(btn.getAttribute('data-settings-tab')));
    });
    document.querySelectorAll('[data-open-settings]').forEach(btn => {
      btn.addEventListener('click', () => openSettingsModal(btn.getAttribute('data-open-settings') || 'audio'));
    });

    // Custom Radio / YouTube modal tabs
    const customRadioForm = document.getElementById('customRadioForm');
    const ytLinkForm = document.getElementById('ytLinkForm');
    let selectedCustomCat = 'lofi';

    document.querySelectorAll('.modal-tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-modal-tab');
        document.querySelectorAll('.modal-tab-btn').forEach(b => {
          const active = b.getAttribute('data-modal-tab') === tab;
          b.className = active
            ? 'modal-tab-btn py-1.5 px-2 rounded-lg text-xs font-medium bg-white/15 text-white transition'
            : 'modal-tab-btn py-1.5 px-2 rounded-lg text-xs font-medium text-white/60 hover:text-white transition';
        });
        if (customRadioForm) {
          customRadioForm.classList.toggle('hidden', tab !== 'radio');
          customRadioForm.classList.toggle('flex', tab === 'radio');
        }
        if (ytLinkForm) {
          ytLinkForm.classList.toggle('hidden', tab !== 'yt');
          ytLinkForm.classList.toggle('flex', tab === 'yt');
        }
      });
    });

    document.querySelectorAll('.custom-cat-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        selectedCustomCat = btn.getAttribute('data-custom-cat') || 'lofi';
        document.querySelectorAll('.custom-cat-btn').forEach(b => {
          const active = b.getAttribute('data-custom-cat') === selectedCustomCat;
          b.classList.toggle('active', active);
          b.classList.toggle('text-white', active);
          b.classList.toggle('text-white/70', !active);
        });
      });
    });

    if (customRadioForm) {
      customRadioForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const titleEl = document.getElementById('customRadioTitle');
        const urlEl = document.getElementById('customRadioUrl');
        const title = (titleEl.value || '').trim().slice(0, 60);
        const streamUrl = sanitizeUrl(urlEl.value, { requireHttps: true });
        if (!title || !streamUrl) {
          showToast('Enter a station name and a valid https:// stream URL.');
          return;
        }
        RECORDS.unshift({
          id: 'custom-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          title,
          subtitle: 'Custom Radio • Saved',
          category: selectedCustomCat,
          type: 'stream',
          streamUrl,
          isCustom: true,
          bpm: 84,
          cover: COVERS.amber,
          accent1: '#d946ef',
          accent2: '#38bdf8',
          glow: 'rgba(217, 70, 239, 0.36)',
          bgTint: [30, 14, 38],
          orbColors: ['#d946ef', '#38bdf8', '#818cf8']
        });
        saveCustomStations(RECORDS);
        titleEl.value = '';
        urlEl.value = '';
        closeYtModal();
        resetCrateFilterToAll();
        selectRecord(0, true);
        showToast('Saved station "' + title + '"');
      });
    }

    if (ytLinkForm) {
      ytLinkForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const ytUrlInput = document.getElementById('ytUrlInput');
        const parsed = parseYouTubeUrl(ytUrlInput.value);
        if (!parsed) {
          showToast('Invalid URL. Paste a YouTube or YouTube Music link.');
          return;
        }
        const thumb = parsed.videoId
          ? 'https://i.ytimg.com/vi/' + parsed.videoId + '/hqdefault.jpg'
          : COVERS.tokyo;
        RECORDS.unshift({
          id: 'yt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          title: parsed.listId ? 'YouTube Playlist' : 'YouTube Music Track',
          subtitle: parsed.listId ? 'YouTube Playlist • Synced' : (parsed.isMusicHost ? 'YouTube Music • Synced' : 'YouTube • Synced'),
          category: 'vibe',
          type: 'youtube',
          ytVideoId: parsed.videoId,
          ytListId: parsed.listId,
          ytStartIndex: parsed.startIndex || 0,
          ytStartSeconds: parsed.startSeconds || 0,
          isCustom: true,
          bpm: 92,
          cover: thumb,
          accent1: '#f43f5e',
          accent2: '#a855f7',
          glow: 'rgba(244, 63, 94, 0.38)',
          bgTint: [38, 12, 26],
          orbColors: ['#f43f5e', '#a855f7', '#fb7185']
        });
        saveCustomStations(RECORDS);
        ytUrlInput.value = '';
        closeYtModal();
        resetCrateFilterToAll();
        selectRecord(0, true);
        showToast('YouTube link added. Loading audio...');
      });
    }

    // Collections form
    const collectionForm = document.getElementById('collectionForm');
    if (collectionForm) {
      collectionForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('collectionNameInput');
        const name = (input.value || '').trim().slice(0, 20);
        if (!name) return;
        const id = 'c' + Date.now().toString(36);
        state.customCollections.push({ id, name });
        const activeRec = RECORDS[state.activeRecordIndex];
        if (activeRec) {
          const list = state.stationCollections[activeRec.id] || [];
          state.stationCollections[activeRec.id] = [...list, id];
        }
        input.value = '';
        savePrefs();
        renderCollectionManager();
        renderCustomCollectionStrip();
        showToast(`Created collection "${name}"`);
      });
    }

    // Full Export / Import Backup & Share Preset Link
    const exportDataBtn = document.getElementById('exportDataBtn');
    if (exportDataBtn) {
      exportDataBtn.addEventListener('click', () => {
        const payload = buildBackupPayload(state, RECORDS);
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'vinyl-room-backup.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('Exported vinyl-room-backup.json');
      });
    }

    const importDataInput = document.getElementById('importDataInput');
    if (importDataInput) {
      importDataInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const data = JSON.parse(String(reader.result || '{}'));
            let addedCount = 0;
            if (Array.isArray(data.favorites)) {
              data.favorites.forEach(id => {
                if (typeof id === 'string') state.favorites.add(id.slice(0, 80));
              });
            }
            if (Array.isArray(data.customStations)) {
              const existingIds = new Set(RECORDS.map(r => r.id));
              data.customStations.slice().reverse().forEach(raw => {
                const st = sanitizeCustomStation(raw);
                if (st && !existingIds.has(st.id)) {
                  existingIds.add(st.id);
                  RECORDS.unshift(st);
                  addedCount++;
                }
              });
            }
            if (Array.isArray(data.customCollections)) {
              state.customCollections = sanitizeCollections(data.customCollections);
            }
            const validColIds = new Set(state.customCollections.map(c => c.id));
            if (data.stationCollections) {
              state.stationCollections = sanitizeStationCollections(data.stationCollections, validColIds);
            }
            const mergedPrefsRaw = data.prefs && typeof data.prefs === 'object' ? data.prefs : data;
            applySanitizedPrefs(sanitizeImportedPrefs(mergedPrefsRaw));
            saveCustomStations(RECORDS);
            savePrefs();
            renderCustomCollectionStrip();
            renderCollectionManager();
            renderRecordList();
            updateFavUI();
            closeYtModal();
            showToast(`Imported backup (+${addedCount} stations)`);
          } catch (_) {
            showToast('Invalid JSON backup file.');
          }
        };
        reader.readAsText(file);
        importDataInput.value = '';
      });
    }

    const sharePresetBtn = document.getElementById('sharePresetBtn');
    if (sharePresetBtn) {
      sharePresetBtn.addEventListener('click', async () => {
        const rec = RECORDS[state.activeRecordIndex];
        if (rec) state.activeRecordId = rec.id;
        const encoded = encodeSharePreset(state);
        const shareUrl = `${location.origin}${location.pathname}#preset=${encoded}`;
        try {
          await navigator.clipboard.writeText(shareUrl);
          showToast('Studio preset link copied!');
        } catch (_) {
          window.prompt('Copy your Vinyl Room preset link:', shareUrl);
        }
      });
    }

    // Keyboard Shortcuts (does NOT block browser zoom Ctrl+/- or Ctrl+wheel)
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (ytModal && !ytModal.classList.contains('hidden')) { closeYtModal(); return; }
        if (settingsModal && !settingsModal.classList.contains('hidden')) { closeSettingsModal(); return; }
      }
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        e.preventDefault();
        audioEngine.togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (e.shiftKey) seekBySeconds(10);
        else stepTrack(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (e.shiftKey) seekBySeconds(-10);
        else stepTrack(-1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        adjustMasterVolume(5);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        adjustMasterVolume(-5);
      } else if (key === 'm') {
        els.muteAllBtn.click();
      } else if (key === 'l') {
        const cur = RECORDS[state.activeRecordIndex];
        if (cur) toggleFavorite(cur.id, true);
      } else if (key === 's') {
        openSettingsModal('audio');
      } else if (e.key === '?') {
        openSettingsModal('shortcuts');
      } else if (key === 'f') {
        els.fullscreenBtn.click();
      }
    });

    // Network recovery for radio streams & YouTube
    window.addEventListener('offline', () => {
      const cur = RECORDS[state.activeRecordIndex];
      if (state.isPlaying && cur && (cur.type === 'stream' || cur.type === 'youtube')) {
        showToast('Network offline — waiting to reconnect...');
      }
    });
    window.addEventListener('online', () => {
      if (!state.isPlaying || !state.autoReconnect) return;
      const cur = RECORDS[state.activeRecordIndex];
      if (!cur) return;
      if (cur.type === 'stream') {
        showToast('Back online — reconnecting stream...');
        audioEngine.reconnectActiveStream();
      } else if (cur.type === 'youtube') {
        ytController.retryIfPlaying();
      }
    });

    // Window resize & tab visibility
    let marqueeResizeTimer = null;
    window.addEventListener('resize', () => {
      visualizer.resizeCanvas();
      clearTimeout(marqueeResizeTimer);
      marqueeResizeTimer = setTimeout(syncMarquees, 180);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        document.body.classList.add('tab-hidden');
        stopClockLoop();
        visualizer.stop();
      } else {
        document.body.classList.remove('tab-hidden');
        audioEngine.setIOSAudioSession('playback');
        startClockLoop();
        visualizer.wake();
      }
    });

    // Tactile Press-Physics + Liquid Specular Ripple
    let activePressedEl = null;
    function triggerButtonSpringPop(el) {
      if (!el) return;
      el.classList.remove('is-pressed', 'btn-spring-pop');
      clearTimeout(el._springTimer);
      requestAnimationFrame(() => {
        el.classList.add('btn-spring-pop');
        el._springTimer = setTimeout(() => el.classList.remove('btn-spring-pop'), 380);
      });
    }
    document.addEventListener('pointerdown', (e) => {
      const target = e.target.closest('button, label.glass-pill, .record-card');
      if (!target) return;
      activePressedEl = target;
      target.classList.remove('btn-spring-pop');
      target.classList.add('is-pressed');
      visualizer.wake();
      const rect = target.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 0.95;
      const ripple = document.createElement('span');
      ripple.className = 'glass-ripple';
      ripple.style.width = size + 'px';
      ripple.style.height = size + 'px';
      ripple.style.left = (e.clientX - rect.left) + 'px';
      ripple.style.top = (e.clientY - rect.top) + 'px';
      target.appendChild(ripple);
      setTimeout(() => ripple.remove(), 540);
    });
    function releasePressedTarget(withSpring) {
      if (!activePressedEl) return;
      const el = activePressedEl;
      activePressedEl = null;
      if (withSpring) triggerButtonSpringPop(el);
      else el.classList.remove('is-pressed');
    }
    document.addEventListener('pointerup', () => releasePressedTarget(true));
    document.addEventListener('pointercancel', () => releasePressedTarget(false));
  }

  function applySanitizedPrefs(p) {
    if (typeof p.activeRecordId === 'string' && p.activeRecordId) state.activeRecordId = p.activeRecordId;
    if (typeof p.musicVolume === 'number') state.volumes.music = p.musicVolume;
    if (p.vizMode) state.vizMode = p.vizMode;
    if (typeof p.liquidGlass === 'boolean') state.liquidGlass = p.liquidGlass;
    if (typeof p.glassClarity === 'number') state.glassClarity = p.glassClarity;
    if (p.eqPreset) state.eqPreset = p.eqPreset;
    if (p.customEq) state.customEq = p.customEq;
    if (typeof p.pitchPercent === 'number') state.pitchPercent = p.pitchPercent;
    if (p.rpm === 33 || p.rpm === 45) state.rpm = p.rpm;
    if (p.vinylFinish) state.vinylFinish = p.vinylFinish;
    if (p.repeatMode) state.repeatMode = p.repeatMode;
    if (typeof p.shuffle === 'boolean') state.shuffle = p.shuffle;
    if (typeof p.autoReconnect === 'boolean') state.autoReconnect = p.autoReconnect;
    if (typeof p.dynamicColorSync === 'boolean') state.dynamicColorSync = p.dynamicColorSync;
    if (p.themeMode) state.themeMode = p.themeMode;
    if (p.backdropPreset) state.backdropPreset = p.backdropPreset;
    if (typeof p.backdropDim === 'number') state.backdropDim = p.backdropDim;
    if (typeof p.idleDimSec === 'number') state.idleDimSec = p.idleDimSec;
    if (typeof p.crossfadeSec === 'number') state.crossfadeSec = p.crossfadeSec;
    if (typeof p.needleDrop === 'boolean') state.needleDrop = p.needleDrop;
    if (p.ambience) state.ambience = p.ambience;

    applyThemeMode(state.themeMode, false);
    applyLiquidGlassMode(state.liquidGlass, false);
    applyGlassClarity(state.glassClarity);
    applyVinylFinish(state.vinylFinish, false);
    applyBackdrop();
    applyIdleSetting(state.idleDimSec, false);
    syncVolumeUI();
    syncCustomEqUI();
    audioEngine.applyEQPreset(state.eqPreset, false);
    audioEngine.applyCrossfadeSetting(state.crossfadeSec, false);
    applyPitch(state.pitchPercent, false);
    applyRpm(state.rpm, false);
    syncRepeatUI();
    syncShuffleUI();
    syncSwitches();
    syncAmbienceUI();
    syncVizButtons();
    audioEngine.syncAudioVolumes();
    visualizer.resizeCanvas();
  }

  // ==========================================
  // BOOTSTRAP (Loads ALL custom stations & IDB tracks BEFORE resolving activeRecordId)
  // ==========================================
  async function bootstrap() {
    const saved = loadPrefsRaw();
    const sanitized = sanitizeImportedPrefs(saved);
    if (Array.isArray(saved.favorites)) {
      state.favorites = new Set(saved.favorites.filter(x => typeof x === 'string'));
    }
    if (Array.isArray(saved.customCollections)) {
      state.customCollections = sanitizeCollections(saved.customCollections);
    }
    const validColIds = new Set(state.customCollections.map(c => c.id));
    if (saved.stationCollections) {
      state.stationCollections = sanitizeStationCollections(saved.stationCollections, validColIds);
    }
    if (saved.pomodoro && typeof saved.pomodoro === 'object') {
      state.pomodoro = {
        focusMin: clamp(saved.pomodoro.focusMin || 25, 1, 120),
        breakMin: clamp(saved.pomodoro.breakMin || 5, 1, 60),
        pauseOnBreak: Boolean(saved.pomodoro.pauseOnBreak),
        completedToday: Math.max(0, Math.floor(Number(saved.pomodoro.completedToday) || 0)),
        lastDate: typeof saved.pomodoro.lastDate === 'string' ? saved.pomodoro.lastDate : ''
      };
    }

    // Load saved custom radio/YouTube stations
    const customStations = loadCustomStations();
    customStations.slice().reverse().forEach(st => RECORDS.unshift(st));

    // Load persisted local audio tracks from IndexedDB
    const localRows = await loadLocalTracksFromDb();
    localRows.slice().reverse().forEach(row => {
      if (!row || !row.id || !row.fileBlob) return;
      try {
        const fileUrl = URL.createObjectURL(row.fileBlob);
        RECORDS.unshift({
          id: row.id,
          title: row.title || 'Local Track',
          subtitle: row.subtitle || 'Local Audio • Real-Time FFT',
          category: 'lofi',
          type: 'local',
          isCustom: true,
          isPersistedLocal: true,
          fileUrl,
          bpm: 80,
          cover: row.coverDataUrl || row.fallbackCover || COVERS.velvet,
          accent1: row.accent1 || '#ec4899',
          accent2: row.accent2 || '#8b5cf6',
          glow: row.glow || 'rgba(236, 72, 153, 0.36)',
          bgTint: Array.isArray(row.bgTint) ? row.bgTint : [34, 12, 38],
          orbColors: Array.isArray(row.orbColors) ? row.orbColors : ['#ec4899', '#8b5cf6', '#38bdf8']
        });
      } catch (_) {}
    });

    // Apply saved prefs + any shared URL hash preset
    applySanitizedPrefs(sanitized);

    const sharedPreset = decodeSharePreset(location.hash);
    if (sharedPreset) {
      applySanitizedPrefs(sharedPreset);
      showToast('Loaded shared studio preset');
    }

    // Resolve activeRecordIndex by ID AFTER all custom & local records are prepended
    const preferredId = state.activeRecordId;
    const foundIdx = preferredId ? RECORDS.findIndex(r => r.id === preferredId) : -1;
    if (foundIdx !== -1) {
      state.activeRecordIndex = foundIdx;
    } else if (typeof saved.activeRecordIndex === 'number' && RECORDS[saved.activeRecordIndex]) {
      state.activeRecordIndex = saved.activeRecordIndex;
    } else {
      state.activeRecordIndex = 0;
    }

    audioEngine.bindAudioElementEvents();
    audioEngine.initMediaSessionHandlers();
    visualizer.bindDraggableTonearm();
    pomodoro.bindEvents();
    bindEvents();

    renderCustomCollectionStrip();
    selectRecord(state.activeRecordIndex, false);
    if (RECORDS.some(r => r.type === 'youtube')) {
      ytController.ensureApi();
    }

    startClockLoop();
    syncAllSliders();
    visualizer.resizeCanvas();
    visualizer.wake();
  }

  window.addEventListener('DOMContentLoaded', bootstrap);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
