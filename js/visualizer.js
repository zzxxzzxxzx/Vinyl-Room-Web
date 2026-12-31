// ==========================================
// AUDIO-REACTIVE CANVAS, STREAM SYNC, TURNTABLE PHYSICS & DRAGGABLE TONEARM
// ==========================================

import { EQ_PRESETS } from './stations.js';
import { clamp } from './utils.js';

export function createVisualizer({
  state,
  records,
  els,
  audioEngine,
  getYouTube,
  isLightThemeActive,
  hasCustomBackdrop,
  onToast
}) {
  const ctx = els.canvas.getContext('2d', { alpha: true, desynchronized: true }) || els.canvas.getContext('2d');
  let width = window.innerWidth;
  let height = window.innerHeight;
  let animTime = 0;

  const orbSpriteCache = new Map();
  function getOrbSprite(hexColor) {
    let sprite = orbSpriteCache.get(hexColor);
    if (sprite) return sprite;
    sprite = document.createElement('canvas');
    sprite.width = 128;
    sprite.height = 128;
    const sctx = sprite.getContext('2d');
    const g = sctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, hexColor);
    g.addColorStop(0.54, hexColor + '38');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, 128, 128);
    if (orbSpriteCache.size > 48) orbSpriteCache.clear();
    orbSpriteCache.set(hexColor, sprite);
    return sprite;
  }

  const bgGlowSpriteCache = new Map();
  function getBgGlowSprite(r, g, b) {
    const qr = (r >> 3) << 3;
    const qg = (g >> 3) << 3;
    const qb = (b >> 3) << 3;
    const key = `${qr},${qg},${qb}`;
    let sprite = bgGlowSpriteCache.get(key);
    if (sprite) return sprite;
    sprite = document.createElement('canvas');
    sprite.width = 128;
    sprite.height = 128;
    const sctx = sprite.getContext('2d');
    const grad = sctx.createRadialGradient(64, 62, 4, 64, 64, 64);
    grad.addColorStop(0, `rgba(${qr}, ${qg}, ${qb}, 1)`);
    grad.addColorStop(1, 'rgba(6, 6, 11, 0)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 128, 128);
    if (bgGlowSpriteCache.size > 36) bgGlowSpriteCache.clear();
    bgGlowSpriteCache.set(key, sprite);
    return sprite;
  }

  const particleSprite = document.createElement('canvas');
  particleSprite.width = 16;
  particleSprite.height = 16;
  const particleSpriteLight = document.createElement('canvas');
  particleSpriteLight.width = 16;
  particleSpriteLight.height = 16;
  (function initParticleSprites() {
    const pctx = particleSprite.getContext('2d');
    const pg = pctx.createRadialGradient(8, 8, 0, 8, 8, 8);
    pg.addColorStop(0, 'rgba(255,255,255,1)');
    pg.addColorStop(0.55, 'rgba(255,255,255,0.85)');
    pg.addColorStop(1, 'rgba(255,255,255,0)');
    pctx.fillStyle = pg;
    pctx.fillRect(0, 0, 16, 16);

    const lctx = particleSpriteLight.getContext('2d');
    const lg = lctx.createRadialGradient(8, 8, 0, 8, 8, 8);
    lg.addColorStop(0, 'rgba(30,41,59,0.55)');
    lg.addColorStop(0.55, 'rgba(71,85,105,0.32)');
    lg.addColorStop(1, 'rgba(71,85,105,0)');
    lctx.fillStyle = lg;
    lctx.fillRect(0, 0, 16, 16);
  })();

  const HALO_BARS = 72;
  const HALO_COS = new Float32Array(HALO_BARS);
  const HALO_SIN = new Float32Array(HALO_BARS);
  for (let i = 0; i < HALO_BARS; i++) {
    const a = (i / HALO_BARS) * Math.PI * 2 - Math.PI / 2;
    HALO_COS[i] = Math.cos(a);
    HALO_SIN[i] = Math.sin(a);
  }

  const particles = Array.from({ length: 55 }, () => ({
    x: Math.random(),
    y: Math.random(),
    r: Math.random() * 1.8 + 0.6,
    vx: (Math.random() - 0.5) * 0.00025,
    vy: -Math.random() * 0.00035 - 0.0001,
    alpha: Math.random() * 0.5 + 0.2
  }));

  function resizeCanvas() {
    const baseDpr = window.devicePixelRatio || 1;
    const targetDpr = state.vizMode === 'aurora' ? Math.min(baseDpr, 0.75) : Math.min(baseDpr, 1.0);
    width = window.innerWidth;
    height = window.innerHeight;
    els.canvas.width = Math.max(1, Math.round(width * targetDpr));
    els.canvas.height = Math.max(1, Math.round(height * targetDpr));
    ctx.setTransform(targetDpr, 0, 0, targetDpr, 0, 0);
  }

  let smoothBass = 0;
  let smoothMid = 0;
  let smoothHigh = 0;
  let bassFloor = 0.04;
  let midFloor = 0.03;
  let highFloor = 0.02;
  let bassCeil = 0.45;
  let midCeil = 0.38;
  let highCeil = 0.28;
  let zeroFftFrames = 0;
  let lastFrameNow = 0;
  let lastCanvasDraw = 0;
  let rafId = null;

  const domCache = {
    vinylAngle: '',
    tonearmAngle: '',
    meterBass: '',
    meterMid: '',
    meterHigh: '',
    bloomTransform: '',
    bloomOpacity: '',
    ringOpacity: '',
    edgeOpacity: ''
  };

  // Draggable tonearm state
  let isDraggingArm = false;
  let draggedArmAngle = 22;

  function scheduleNextFrame() {
    if (document.hidden) {
      rafId = null;
      return;
    }
    rafId = requestAnimationFrame(drawFrame);
  }

  function wake() {
    if (!document.hidden && !rafId) {
      lastFrameNow = performance.now();
      rafId = requestAnimationFrame(drawFrame);
    }
  }

  function stop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  // Reusable zero-GC buffers for Psychoacoustic Analog VU Stream Telemetry
  const streamSynthFreqData = new Uint8Array(128);
  const streamSynthFreqSmooth = new Float32Array(128);
  const streamSynthTimeData = new Uint8Array(128);
  let streamSyncBeat = 0;
  let syncEnvBass = 0;
  let syncEnvMid = 0;
  let syncEnvHigh = 0;
  let prevRawBass = 0;

  function getStationSeed(rec) {
    const id = (rec && rec.id) ? String(rec.id) : 'vinyl';
    let h = 0;
    for (let i = 0; i < id.length; i++) h = ((h << 5) - h + id.charCodeAt(i)) | 0;
    return (Math.abs(h) % 1000) / 100;
  }

  function organicRms(t, seed, spread) {
    const a = Math.sin(t * 1.000 + seed);
    const b = Math.sin(t * 1.6180339 + seed * 1.73 + spread);
    const c = Math.sin(t * 2.7182818 + seed * 2.41 - spread * 0.6);
    return Math.max(0, Math.min(1, 0.5 + (a * 0.46 + b * 0.34 + c * 0.20) * 0.5));
  }

  function computeStreamTelemetry(rec, dtSec) {
    const effectiveVol = state.muted
      ? 0
      : clamp(state.volumes.music * state.sleepFadeMultiplier * state.crossfadeMultiplier, 0, 1);
    if (effectiveVol <= 0.002) {
      syncEnvBass *= 0.82;
      syncEnvMid *= 0.82;
      syncEnvHigh *= 0.82;
      streamSynthFreqSmooth.fill(0);
      streamSynthFreqData.fill(0);
      streamSynthTimeData.fill(128);
      return { bass: 0, mid: 0, high: 0 };
    }

    const volScale = Math.pow(effectiveVol, 0.72);
    const bpm = clamp(Number(rec && rec.bpm) || 84, 58, 138) * audioEngine.getSpeedMultiplier();
    streamSyncBeat += dtSec * (bpm / 60);

    const seed = getStationSeed(rec);
    const b = streamSyncBeat;
    const titleStr = ((rec && rec.title) || '') + ' ' + ((rec && rec.subtitle) || '');

    let profile = 'lofi';
    if (bpm <= 72 || /drone|ambient|lush|chillout/i.test(titleStr)) profile = 'ambient';
    else if (bpm >= 104 || /synth|electro|nightride|vapor/i.test(titleStr)) profile = 'synth';
    else if (/jazz|groove|mellow|secret agent/i.test(titleStr)) profile = 'jazz';
    else if (/chillhop|hip-hop|beats/i.test(titleStr)) profile = 'chillhop';

    const eqCfg = state.eqPreset === 'custom'
      ? state.customEq
      : (EQ_PRESETS[state.eqPreset] || EQ_PRESETS.flat);
    const eqLowMul  = clamp(Math.pow(10, (eqCfg.low  || 0) / 22), 0.56, 1.44);
    const eqMidMul  = clamp(Math.pow(10, (eqCfg.mid  || 0) / 22), 0.56, 1.44);
    const eqHighMul = clamp(Math.pow(10, (eqCfg.high || 0) / 22), 0.56, 1.44);

    const macroArc = 0.66 + 0.34 * organicRms(b * 0.11, seed * 0.9, 1.2);
    const softPulse = 0.5 + 0.5 * Math.sin(b * Math.PI * 2 + Math.sin(b * 0.31 + seed) * 0.55);
    const softPulseHalf = 0.5 + 0.5 * Math.sin(b * Math.PI + seed * 0.4);
    const lowOrg  = organicRms(b * 0.95, seed + 0.4, 0.7);
    const midOrg  = organicRms(b * 1.38, seed + 2.1, 1.9);
    const highOrg = organicRms(b * 2.15, seed + 4.3, 3.1);

    let targetBass, targetMid, targetHigh;
    if (profile === 'ambient') {
      targetBass = (0.24 + 0.52 * organicRms(b * 0.42, seed, 0.5) + 0.10 * softPulseHalf) * macroArc;
      targetMid  = (0.22 + 0.48 * organicRms(b * 0.58, seed + 1.8, 1.4)) * macroArc;
      targetHigh = (0.16 + 0.40 * organicRms(b * 0.92, seed + 3.5, 2.6)) * macroArc;
    } else if (profile === 'synth') {
      targetBass = (0.28 + 0.36 * Math.pow(softPulse, 1.6) + 0.28 * lowOrg) * macroArc;
      targetMid  = (0.24 + 0.44 * midOrg + 0.18 * softPulseHalf) * macroArc;
      targetHigh = (0.20 + 0.42 * highOrg + 0.18 * (0.5 + 0.5 * Math.sin(b * Math.PI * 4 + seed))) * macroArc;
    } else if (profile === 'jazz') {
      targetBass = (0.26 + 0.42 * lowOrg + 0.18 * softPulseHalf) * macroArc;
      targetMid  = (0.28 + 0.48 * midOrg + 0.16 * organicRms(b * 2.1, seed + 1.1, 0.8)) * macroArc;
      targetHigh = (0.18 + 0.44 * highOrg) * macroArc;
    } else if (profile === 'chillhop') {
      targetBass = (0.28 + 0.34 * Math.pow(softPulse, 1.45) + 0.30 * lowOrg) * macroArc;
      targetMid  = (0.24 + 0.44 * midOrg + 0.16 * softPulseHalf) * macroArc;
      targetHigh = (0.16 + 0.40 * highOrg + 0.14 * (0.5 + 0.5 * Math.cos(b * Math.PI * 2 + seed))) * macroArc;
    } else {
      targetBass = (0.26 + 0.28 * Math.pow(softPulse, 1.35) + 0.34 * lowOrg) * macroArc;
      targetMid  = (0.24 + 0.46 * midOrg + 0.14 * softPulseHalf) * macroArc;
      targetHigh = (0.15 + 0.38 * highOrg + 0.10 * organicRms(b * 3.3, seed + 5.2, 2.2)) * macroArc;
    }

    targetBass = clamp(targetBass * eqLowMul * volScale, 0, 1);
    targetMid  = clamp(targetMid  * eqMidMul * volScale, 0, 1);
    targetHigh = clamp(targetHigh * eqHighMul * volScale, 0, 1);

    const step = Math.min(1, dtSec * 60);
    const aB = 1 - Math.pow(targetBass > syncEnvBass ? 0.78 : 0.90, step);
    const aM = 1 - Math.pow(targetMid  > syncEnvMid  ? 0.80 : 0.91, step);
    const aH = 1 - Math.pow(targetHigh > syncEnvHigh ? 0.76 : 0.89, step);
    syncEnvBass += (targetBass - syncEnvBass) * aB;
    syncEnvMid  += (targetMid  - syncEnvMid)  * aM;
    syncEnvHigh += (targetHigh - syncEnvHigh) * aH;

    const bass = syncEnvBass;
    const mid  = syncEnvMid;
    const high = syncEnvHigh;

    if (state.vizMode === 'halo') {
      const binLerp = 1 - Math.pow(0.80, step);
      for (let i = 0; i < 128; i++) {
        const t = i / 127;
        let bandVal;
        if (t < 0.25) {
          bandVal = bass * (1.0 - t * 0.65);
        } else if (t < 0.65) {
          const mt = (t - 0.25) / 0.40;
          bandVal = bass * (1 - mt) * 0.42 + mid * (0.74 + 0.26 * Math.sin(mt * Math.PI));
        } else {
          const ht = (t - 0.65) / 0.35;
          bandVal = mid * (1 - ht) * 0.35 + high * (0.86 - ht * 0.34);
        }
        const organicRipple = 0.76 + 0.24 * organicRms(b * 2.1 + i * 0.19, seed + i * 0.07, 1.3);
        const targetBin = clamp(bandVal * organicRipple * 242, 0, 255);
        streamSynthFreqSmooth[i] += (targetBin - streamSynthFreqSmooth[i]) * binLerp;
        streamSynthFreqData[i] = Math.round(streamSynthFreqSmooth[i]);
      }
    }

    if (state.vizMode === 'wave') {
      const p1 = b * 3.2 + seed;
      const p2 = b * 5.7 + seed * 1.618;
      const p3 = b * 9.9 + seed * 2.41;
      for (let i = 0; i < 128; i++) {
        const x = (i / 127) * Math.PI * 2;
        const win = Math.sin((i / 127) * Math.PI);
        const w = (
          Math.sin(x * 1.8 + p1) * bass * 0.52 +
          Math.sin(x * 4.3 - p2) * mid  * 0.32 +
          Math.sin(x * 9.1 + p3) * high * 0.18
        ) * (0.30 + 0.70 * win);
        streamSynthTimeData[i] = clamp(Math.round(128 + w * 116), 0, 255);
      }
    }

    return { bass, mid, high };
  }

  function getTrackProgress(rec) {
    if (!rec) return 0;
    if (rec.type === 'local') {
      const dur = els.customAudioEl.duration;
      const cur = els.customAudioEl.currentTime;
      if (Number.isFinite(dur) && dur > 0) return clamp(cur / dur, 0, 1);
      return 0;
    }
    if (rec.type === 'youtube') {
      const yt = getYouTube();
      const ratio = yt ? yt.getProgressRatio() : null;
      if (ratio !== null) return ratio;
      const sliderVal = Number(els.trackSeekSlider && els.trackSeekSlider.value);
      return Number.isFinite(sliderVal) ? clamp(sliderVal / 1000, 0, 1) : 0;
    }
    return (state.streamElapsedSec % 210) / 210;
  }

  function bindDraggableTonearm() {
    const handle = els.tonearm ? els.tonearm.querySelector('.tonearm-headshell') : null;
    const pivot = document.querySelector('.tonearm-pivot');
    if (!handle || !pivot) return;

    let activePointerId = null;

    function angleFromEvent(e) {
      const pr = pivot.getBoundingClientRect();
      const cx = pr.left + pr.width / 2;
      const cy = pr.top + pr.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      // Arm hangs straight down (0, +1) at 0deg; positive rotation swings left onto platter
      const deg = Math.atan2(-dx, dy) * (180 / Math.PI);
      return clamp(deg, 22, 43);
    }

    function applyDragProgress(deg) {
      const rec = records[state.activeRecordIndex];
      const ratio = clamp((deg - 22) / 21, 0, 1);
      if (rec && rec.type === 'local') {
        const dur = els.customAudioEl.duration;
        if (Number.isFinite(dur) && dur > 0) {
          els.customAudioEl.currentTime = ratio * dur;
        }
      } else if (rec && rec.type === 'youtube') {
        const yt = getYouTube();
        if (yt) yt.seekRatio(ratio);
      }
    }

    handle.addEventListener('pointerdown', (e) => {
      const rec = records[state.activeRecordIndex];
      if (!rec) return;
      if (rec.type === 'stream' || rec.type === 'synth') {
        onToast('Live radio cannot be scrubbed');
        return;
      }
      e.stopPropagation();
      activePointerId = e.pointerId;
      isDraggingArm = true;
      state.isUserSeeking = true;
      draggedArmAngle = angleFromEvent(e);
      els.tonearm.classList.add('is-dragging');
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      wake();
    });

    handle.addEventListener('pointermove', (e) => {
      if (!isDraggingArm || e.pointerId !== activePointerId) return;
      draggedArmAngle = angleFromEvent(e);
      state.tonearmAngle = draggedArmAngle;
      const ratio = clamp((draggedArmAngle - 22) / 21, 0, 1);
      els.trackSeekSlider.value = String(Math.round(ratio * 1000));
      els.trackSeekSlider.dispatchEvent(new Event('sync-fill'));
    });

    function finishDrag(e) {
      if (!isDraggingArm || e.pointerId !== activePointerId) return;
      isDraggingArm = false;
      state.isUserSeeking = false;
      els.tonearm.classList.remove('is-dragging');
      try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
      applyDragProgress(draggedArmAngle);
      activePointerId = null;
    }

    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
  }

  function updateEqBypassedUI(bypassed) {
    const eqBadge = document.getElementById('eqBypassBadge');
    if (eqBadge) {
      eqBadge.classList.toggle('hidden', !bypassed);
    }
  }

  function drawFrame(now = 0) {
    if (document.hidden) {
      rafId = null;
      lastFrameNow = 0;
      return;
    }

    const rawFrameDt = lastFrameNow ? (now - lastFrameNow) : 16.6667;
    lastFrameNow = now;
    const frameDt = Math.min(50, Math.max(4, rawFrameDt));
    const frameNorm = frameDt / 16.6667;

    // Spin physics synced to 33⅓ / 45 RPM & Pitch
    const speedMult = audioEngine.getSpeedMultiplier();
    const targetVel = state.isPlaying ? (1.05 * speedMult) : 0;
    const spinLerp = 1 - Math.pow(0.955, frameNorm);
    state.vinylVelocity += (targetVel - state.vinylVelocity) * spinLerp;
    if (state.vinylVelocity > 0.001) {
      state.vinylAngle = (state.vinylAngle + state.vinylVelocity * frameNorm) % 360;
      const angleStr = state.vinylAngle.toFixed(2);
      if (angleStr !== domCache.vinylAngle) {
        domCache.vinylAngle = angleStr;
        els.vinylDisc.style.transform = `rotate3d(0, 0, 1, ${angleStr}deg)`;
      }
    } else if (!state.isPlaying && state.vinylVelocity > 0) {
      state.vinylVelocity = 0;
    }

    // Progressive / Draggable Tonearm
    const activeRecForArm = records[state.activeRecordIndex] || records[0];
    if (state.isPlaying && !state.streamBuffering && activeRecForArm && (activeRecForArm.type === 'stream' || activeRecForArm.type === 'synth')) {
      state.streamElapsedSec += (frameDt / 1000) * speedMult;
    }
    if (isDraggingArm) {
      state.tonearmAngle = draggedArmAngle;
    } else {
      let targetArmAngle = 6;
      if (state.isPlaying) {
        const progress = getTrackProgress(activeRecForArm);
        const grooveSway = Math.sin((state.vinylAngle * Math.PI) / 180) * 0.14;
        targetArmAngle = 22 + progress * 21 + grooveSway;
      }
      const armLerp = 1 - Math.pow(0.915, frameNorm);
      state.tonearmAngle += (targetArmAngle - state.tonearmAngle) * armLerp;
      if (Math.abs(targetArmAngle - state.tonearmAngle) < 0.01) {
        state.tonearmAngle = targetArmAngle;
      }
    }
    const armStr = state.tonearmAngle.toFixed(2);
    if (armStr !== domCache.tonearmAngle) {
      domCache.tonearmAngle = armStr;
      els.tonearm.style.transform = `rotate3d(0, 0, 1, ${armStr}deg)`;
    }

    audioEngine.manageIdleSuspend();

    const isSpinning = state.isPlaying || state.vinylVelocity > 0.002;
    const rec = records[state.activeRecordIndex] || records[0];
    const minInterval = isSpinning ? 15.5 : 40;

    if (lastCanvasDraw && (now - lastCanvasDraw < minInterval)) {
      scheduleNextFrame();
      return;
    }
    const canvasDt = lastCanvasDraw ? Math.min(64, Math.max(8, now - lastCanvasDraw)) : 16.6667;
    const dtFactor = canvasDt / 26;
    lastCanvasDraw = now;
    animTime += (isSpinning ? 0.018 : 0.011) * dtFactor;

    let rawBass = 0;
    let rawMid = 0;
    let rawHigh = 0;
    let hasLiveFFT = false;
    let hasStreamSync = false;

    const { audioCtx, analyser, freqData, timeData } = audioEngine.getAnalyserNodes();
    let activeFreqData = freqData;
    let activeTimeData = timeData;

    const canReadAudioCtx = state.isPlaying && !state.usingFallbackStream && rec && rec.type !== 'youtube';
    if (canReadAudioCtx) {
      audioEngine.resumeIfNeeded();
    }
    if (analyser && freqData && timeData && (canReadAudioCtx || audioEngine.ambience.hasActiveLayer())) {
      analyser.getByteFrequencyData(freqData);
      if (state.vizMode === 'wave') {
        analyser.getByteTimeDomainData(timeData);
      }

      const binHz = ((audioCtx && audioCtx.sampleRate) ? audioCtx.sampleRate : 44100) / analyser.fftSize;
      const maxBin = freqData.length - 1;
      const bEnd = Math.max(3, Math.min(maxBin, Math.round(250 / binHz)));
      const mEnd = Math.max(bEnd + 6, Math.min(maxBin, Math.round(2400 / binHz)));
      const hEnd = Math.max(mEnd + 12, Math.min(maxBin, Math.round(12000 / binHz)));

      let bSum = 0;
      for (let i = 1; i <= bEnd; i++) bSum += freqData[i];
      rawBass = bSum / (Math.max(1, bEnd) * 255);

      let mSum = 0;
      for (let i = bEnd + 1; i <= mEnd; i++) mSum += freqData[i];
      rawMid = mSum / (Math.max(1, mEnd - bEnd) * 255);

      let hSum = 0;
      for (let i = mEnd + 1; i <= hEnd; i++) hSum += freqData[i];
      rawHigh = hSum / (Math.max(1, hEnd - mEnd) * 255);

      if (rawBass + rawMid + rawHigh > 0.005) {
        zeroFftFrames = 0;
        hasLiveFFT = true;
        if (rec && rec.type === 'stream' && state.isPlaying && !state.usingFallbackStream) {
          state.streamConfirmedLiveFft = true;
        }
      } else {
        zeroFftFrames++;
        if (state.streamConfirmedLiveFft && zeroFftFrames <= 180) {
          hasLiveFFT = true;
        }
      }
    } else {
      zeroFftFrames = 0;
    }

    let normBass = 0;
    let normMid = 0;
    let normHigh = 0;

    if (hasLiveFFT) {
      bassFloor = Math.min(rawBass, bassFloor * 0.995 + rawBass * 0.005);
      midFloor  = Math.min(rawMid,  midFloor  * 0.995 + rawMid  * 0.005);
      highFloor = Math.min(rawHigh, highFloor * 0.995 + rawHigh * 0.005);

      bassCeil = Math.max(bassFloor + 0.16, rawBass, bassCeil * 0.996);
      midCeil  = Math.max(midFloor  + 0.14, rawMid,  midCeil  * 0.996);
      highCeil = Math.max(highFloor + 0.10, rawHigh, highCeil * 0.996);

      const bassOnset = Math.max(0, rawBass - prevRawBass) * 1.25;
      prevRawBass = rawBass;
      normBass = clamp((rawBass + bassOnset - bassFloor * 0.65) / Math.max(0.12, bassCeil - bassFloor * 0.65), 0, 1);
      normMid  = clamp((rawMid  - midFloor  * 0.65) / Math.max(0.10, midCeil  - midFloor  * 0.65), 0, 1);
      normHigh = clamp((rawHigh - highFloor * 0.65) / Math.max(0.08, highCeil - highFloor * 0.65), 0, 1);
    } else if (state.isPlaying && !state.streamBuffering && rec && (rec.type === 'stream' || rec.type === 'youtube' || state.usingFallbackStream || zeroFftFrames > 16)) {
      hasStreamSync = true;
      const synced = computeStreamTelemetry(rec, canvasDt / 1000);
      normBass = synced.bass;
      normMid  = synced.mid;
      normHigh = synced.high;
      activeFreqData = streamSynthFreqData;
      activeTimeData = streamSynthTimeData;
    }

    const hasActiveSpectrum = hasLiveFFT || hasStreamSync;

    if (state.isPlaying && !state.streamBuffering && rec) {
      if (hasLiveFFT && rec.type === 'stream' && els.fftStatusLabel.textContent !== 'LIVE FFT') {
        els.fftStatusLabel.textContent = 'LIVE FFT';
      } else if (hasStreamSync && els.fftStatusLabel.textContent !== 'STREAM SYNC') {
        els.fftStatusLabel.textContent = 'STREAM SYNC';
      }
      updateEqBypassedUI(state.usingFallbackStream || rec.type === 'youtube' || (hasStreamSync && rec.type === 'stream'));
    } else {
      updateEqBypassedUI(false);
    }

    const envScale = canvasDt / 26;
    const bRate = 1 - Math.pow(1 - (normBass > smoothBass ? 0.40 : 0.17), envScale);
    const mRate = 1 - Math.pow(1 - (normMid  > smoothMid  ? 0.34 : 0.15), envScale);
    const hRate = 1 - Math.pow(1 - (normHigh > smoothHigh ? 0.44 : 0.19), envScale);
    smoothBass += (normBass - smoothBass) * bRate;
    smoothMid  += (normMid  - smoothMid)  * mRate;
    smoothHigh += (normHigh - smoothHigh) * hRate;
    if (smoothBass < 0.001) smoothBass = 0;
    if (smoothMid  < 0.001) smoothMid  = 0;
    if (smoothHigh < 0.001) smoothHigh = 0;

    const mb = Math.min(1, smoothBass).toFixed(3);
    const mm = Math.min(1, smoothMid).toFixed(3);
    const mh = Math.min(1, smoothHigh).toFixed(3);
    if (mb !== domCache.meterBass) { domCache.meterBass = mb; els.meterBass.style.transform = `scaleX(${mb})`; }
    if (mm !== domCache.meterMid)  { domCache.meterMid  = mm; els.meterMid.style.transform  = `scaleX(${mm})`; }
    if (mh !== domCache.meterHigh) { domCache.meterHigh = mh; els.meterHigh.style.transform = `scaleX(${mh})`; }

    if (els.turntableAuraBloom) {
      const bloomScale = (0.97 + smoothBass * 0.15).toFixed(3);
      const bloomOpacity = Math.min(0.96, 0.30 + smoothBass * 0.62).toFixed(3);
      const bloomT = `scale3d(${bloomScale}, ${bloomScale}, 1)`;
      if (bloomT !== domCache.bloomTransform) { domCache.bloomTransform = bloomT; els.turntableAuraBloom.style.transform = bloomT; }
      if (bloomOpacity !== domCache.bloomOpacity) { domCache.bloomOpacity = bloomOpacity; els.turntableAuraBloom.style.opacity = bloomOpacity; }
    }
    if (els.turntableAuraRing) {
      const ringOp = Math.min(0.72, 0.12 + smoothMid * 0.56).toFixed(3);
      if (ringOp !== domCache.ringOpacity) { domCache.ringOpacity = ringOp; els.turntableAuraRing.style.opacity = ringOp; }
    }
    if (els.turntableAuraEdge) {
      const edgeOp = Math.min(0.98, 0.32 + smoothHigh * 0.62).toFixed(3);
      if (edgeOp !== domCache.edgeOpacity) { domCache.edgeOpacity = edgeOp; els.turntableAuraEdge.style.opacity = edgeOp; }
    }

    const lightTheme = isLightThemeActive();
    if (hasCustomBackdrop() || state.backdropPreset !== 'default') {
      ctx.clearRect(0, 0, width, height);
    } else if (lightTheme) {
      ctx.fillStyle = '#eef1f7';
      ctx.fillRect(0, 0, width, height);
      const [tr, tg, tb] = rec.bgTint;
      const bgSprite = getBgGlowSprite(
        Math.min(255, Math.round(204 + tr * 0.9 + smoothBass * 36)),
        Math.min(255, Math.round(208 + tg * 0.9 + smoothMid * 30)),
        Math.min(255, Math.round(220 + tb * 0.8 + smoothHigh * 32))
      );
      const bgR = Math.max(width, height) * 0.88;
      ctx.globalAlpha = 0.88;
      ctx.drawImage(bgSprite, width * 0.5 - bgR, height * 0.48 - bgR, bgR * 2, bgR * 2);
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = '#06060b';
      ctx.fillRect(0, 0, width, height);
      const [tr, tg, tb] = rec.bgTint;
      const bgSprite = getBgGlowSprite(
        Math.min(255, Math.round(tr + smoothBass * 58)),
        Math.min(255, Math.round(tg + smoothMid * 42)),
        Math.min(255, Math.round(tb + smoothHigh * 48 + smoothBass * 32))
      );
      const bgR = Math.max(width, height) * 0.86;
      ctx.globalAlpha = 1;
      ctx.drawImage(bgSprite, width * 0.5 - bgR, height * 0.48 - bgR, bgR * 2, bgR * 2);
    }

    const orbScaleBoost = state.vizMode === 'aurora' ? 1.0 : 0.52;
    const bands = [smoothBass, smoothMid, smoothHigh];
    const minDim = Math.min(width, height);
    const orbAlphaMul = lightTheme ? 0.64 : 1.0;
    for (let i = 0; i < rec.orbColors.length; i++) {
      const col = rec.orbColors[i];
      const bandEnergy = bands[i % 3];
      const angle = animTime * (0.34 + i * 0.14) + i * 2.1;
      const ox = width * 0.5 + Math.cos(angle) * (width * (0.17 + bandEnergy * 0.13));
      const oy = height * 0.5 + Math.sin(angle * 0.85) * (height * (0.15 + bandEnergy * 0.11));
      const radius = minDim * (0.29 + bandEnergy * 0.48 * orbScaleBoost + i * 0.03);
      const alpha = Math.min(0.91, ((state.vizMode === 'aurora' ? 54 : 30) + bandEnergy * 170) / 255) * orbAlphaMul;
      ctx.globalAlpha = alpha;
      ctx.drawImage(getOrbSprite(col), ox - radius, oy - radius, radius * 2, radius * 2);
    }
    ctx.globalAlpha = 1;

    if (state.vizMode === 'halo') {
      const cx = width * 0.5;
      const cy = height * 0.5;
      const baseR = minDim * (0.25 + smoothBass * 0.035);
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      for (let i = 0; i < HALO_BARS; i++) {
        const mirrorIdx = i < 36 ? i : (71 - i);
        const bin = Math.min(120, Math.floor(mirrorIdx * 2.2));
        const val = (hasActiveSpectrum && activeFreqData) ? (activeFreqData[bin] / 255) : 0;
        const barLen = 5 + Math.pow(val, 1.15) * 145;
        const c = HALO_COS[i];
        const s = HALO_SIN[i];
        ctx.strokeStyle = (i & 1) === 0 ? rec.accent1 : rec.accent2;
        ctx.globalAlpha = 0.22 + val * 0.78;
        ctx.beginPath();
        ctx.moveTo(cx + c * baseR, cy + s * baseR);
        ctx.lineTo(cx + c * (baseR + barLen), cy + s * (baseR + barLen));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    if (state.vizMode === 'wave') {
      const samples = activeTimeData ? activeTimeData.length : 128;
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        ctx.lineWidth = layer === 0 ? 2.6 : 1.4;
        ctx.strokeStyle = rec.orbColors[layer];
        ctx.globalAlpha = layer === 0 ? (0.35 + smoothBass * 0.65) : (0.18 + smoothMid * 0.5);
        const slice = width / (samples - 1);
        const gainScale = layer === 0 ? 210 : 125;
        const yBase = height * 0.52 + (layer === 1 ? 16 : 0);
        for (let i = 0; i < samples; i++) {
          const x = i * slice;
          const sample = (hasActiveSpectrum && activeTimeData) ? ((activeTimeData[i] - 128) / 128) : 0;
          const y = yBase + sample * gainScale;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    const speedMul = (1 + smoothBass * 7) * dtFactor;
    const sizeMul = 2.6 * (1 + smoothBass * 1.1);
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.x += p.vx * dtFactor;
      p.y += p.vy * speedMul;
      if (p.y < -0.02) { p.y = 1.02; p.x = Math.random(); }
      if (p.x < -0.02) p.x = 1.02;
      if (p.x > 1.02) p.x = -0.02;
      const d = p.r * sizeMul;
      ctx.globalAlpha = Math.min(1, p.alpha + smoothHigh * 0.45);
      ctx.drawImage(lightTheme ? particleSpriteLight : particleSprite, p.x * width - d * 0.5, p.y * height - d * 0.5, d, d);
    }
    ctx.globalAlpha = 1;

    scheduleNextFrame();
  }

  function extractCoverAccent(imgUrl) {
    if (!imgUrl || !state.dynamicColorSync) return;
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = 16;
          c.height = 16;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0, 16, 16);
          const px = g.getImageData(0, 0, 16, 16).data;
          let r = 0, gr = 0, b = 0, cnt = 0;
          for (let i = 0; i < px.length; i += 4) {
            const lum = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
            if (lum > 38 && lum < 230) {
              r += px[i]; gr += px[i + 1]; b += px[i + 2]; cnt++;
            }
          }
          if (cnt > 8) {
            const rr = Math.min(255, Math.round((r / cnt) * 1.15));
            const gg = Math.min(255, Math.round((gr / cnt) * 1.15));
            const bb = Math.min(255, Math.round((b / cnt) * 1.15));
            const c1 = `rgb(${rr}, ${gg}, ${bb})`;
            const c2 = `rgb(${Math.min(255, bb + 25)}, ${Math.min(255, Math.round((rr + gg) * 0.55))}, ${Math.min(255, rr + 20)})`;
            document.documentElement.style.setProperty('--accent-1', c1);
            document.documentElement.style.setProperty('--accent-2', c2);
            document.documentElement.style.setProperty('--accent-glow', `rgba(${rr}, ${gg}, ${bb}, 0.42)`);
          }
        } catch (_) {}
      };
      img.src = imgUrl;
    } catch (_) {}
  }

  return {
    resizeCanvas,
    wake,
    stop,
    bindDraggableTonearm,
    extractCoverAccent
  };
}
