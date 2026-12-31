// ==========================================
// PROCEDURAL WEB AUDIO AMBIENCE MIXER & NEEDLE DROP SFX
// Zero network dependency • Lazy node lifecycle (0% idle CPU)
// ==========================================

import { clamp } from './utils.js';

export const AMBIENCE_LAYERS = ['crackle', 'rain', 'fire', 'tape'];

export const AMBIENCE_PRESETS = {
  vinyl: { label: 'Pure Vinyl', crackle: 38, rain: 0, fire: 0, tape: 18 },
  rainy: { label: 'Rainy Night', crackle: 22, rain: 62, fire: 0, tape: 10 },
  cozy:  { label: 'Cozy Loft', crackle: 30, rain: 28, fire: 52, tape: 12 },
  off:   { label: 'Clear All', crackle: 0, rain: 0, fire: 0, tape: 0 }
};

export function createAmbienceEngine({ getAudioCtx, getMasterGain, getState }) {
  let ambienceBus = null;
  const activeNodes = {};
  let cachedNoise = { white: null, pink: null, brown: null, crackle: null };

  function ensureBus() {
    const ctx = getAudioCtx();
    const master = getMasterGain();
    if (!ctx || !master) return null;
    if (!ambienceBus) {
      ambienceBus = ctx.createGain();
      ambienceBus.gain.value = 0.9;
      ambienceBus.connect(master);
    }
    return { ctx, bus: ambienceBus };
  }

  function makeBuffer(ctx, seconds, fillFn) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      fillFn(buf.getChannelData(ch), len, ch);
    }
    return buf;
  }

  function getWhiteBuffer(ctx) {
    if (!cachedNoise.white) {
      cachedNoise.white = makeBuffer(ctx, 3, (data, len) => {
        for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      });
    }
    return cachedNoise.white;
  }

  function getPinkBuffer(ctx) {
    if (!cachedNoise.pink) {
      cachedNoise.pink = makeBuffer(ctx, 4, (data, len) => {
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + w * 0.0555179;
          b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520;
          b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522;
          b5 = -0.7616 * b5 - w * 0.0168980;
          data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.055;
          b6 = w * 0.115926;
        }
      });
    }
    return cachedNoise.pink;
  }

  function getBrownBuffer(ctx) {
    if (!cachedNoise.brown) {
      cachedNoise.brown = makeBuffer(ctx, 4, (data, len) => {
        let last = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          last = (last + 0.02 * w) / 1.02;
          data[i] = last * 2.8;
        }
      });
    }
    return cachedNoise.brown;
  }

  function getCrackleBuffer(ctx) {
    if (!cachedNoise.crackle) {
      cachedNoise.crackle = makeBuffer(ctx, 5, (data, len) => {
        for (let i = 0; i < len; i++) {
          // Subtle warm hiss floor
          let s = (Math.random() * 2 - 1) * 0.022;
          // Sparse vinyl dust micro-pops
          const r = Math.random();
          if (r > 0.99935) {
            s += (Math.random() * 2 - 1) * (0.45 + Math.random() * 0.5);
          } else if (r > 0.9978) {
            s += (Math.random() * 2 - 1) * 0.14;
          }
          data[i] = s;
        }
      });
    }
    return cachedNoise.crackle;
  }

  function startLayer(layer, ctx, bus) {
    if (activeNodes[layer]) return activeNodes[layer];
    const disposables = [];
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    gain.connect(bus);

    if (layer === 'crackle') {
      const src = ctx.createBufferSource();
      src.buffer = getCrackleBuffer(ctx);
      src.loop = true;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 1150;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 6200;

      src.connect(hp);
      hp.connect(lp);
      lp.connect(gain);
      src.start();
      disposables.push(src, hp, lp, gain);
    } else if (layer === 'rain') {
      const src = ctx.createBufferSource();
      src.buffer = getPinkBuffer(ctx);
      src.loop = true;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 950;
      bp.Q.value = 0.55;

      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = 0.12;
      lfoGain.gain.value = 280;
      lfo.connect(lfoGain);
      lfoGain.connect(bp.frequency);

      const dryMix = ctx.createGain();
      dryMix.gain.value = 0.65;
      const wetMix = ctx.createGain();
      wetMix.gain.value = 0.55;

      src.connect(lp);
      lp.connect(dryMix);
      lp.connect(bp);
      bp.connect(wetMix);
      dryMix.connect(gain);
      wetMix.connect(gain);

      src.start();
      lfo.start();
      disposables.push(src, lfo, lfoGain, lp, bp, dryMix, wetMix, gain);
    } else if (layer === 'fire') {
      const src = ctx.createBufferSource();
      src.buffer = getBrownBuffer(ctx);
      src.loop = true;

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 340;

      const popSrc = ctx.createBufferSource();
      popSrc.buffer = getCrackleBuffer(ctx);
      popSrc.loop = true;

      const popBp = ctx.createBiquadFilter();
      popBp.type = 'bandpass';
      popBp.frequency.value = 1650;
      popBp.Q.value = 1.4;

      const popGain = ctx.createGain();
      popGain.gain.value = 0.38;

      src.connect(lp);
      lp.connect(gain);
      popSrc.connect(popBp);
      popBp.connect(popGain);
      popGain.connect(gain);

      src.start();
      popSrc.start();
      disposables.push(src, popSrc, lp, popBp, popGain, gain);
    } else if (layer === 'tape') {
      const src = ctx.createBufferSource();
      src.buffer = getPinkBuffer(ctx);
      src.loop = true;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 420;
      bp.Q.value = 0.8;

      const hum = ctx.createOscillator();
      const humGain = ctx.createGain();
      hum.type = 'sine';
      hum.frequency.value = 60;
      humGain.gain.value = 0.04;

      src.connect(bp);
      bp.connect(gain);
      hum.connect(humGain);
      humGain.connect(gain);

      src.start();
      hum.start();
      disposables.push(src, hum, humGain, bp, gain);
    }

    const entry = { gain, disposables };
    activeNodes[layer] = entry;
    return entry;
  }

  function stopLayer(layer) {
    const entry = activeNodes[layer];
    if (!entry) return;
    delete activeNodes[layer];
    entry.disposables.forEach(node => {
      try { if (typeof node.stop === 'function') node.stop(); } catch (_) {}
      try { node.disconnect(); } catch (_) {}
    });
  }

  function layerTargetGain(layer, level01) {
    const scale = { crackle: 0.42, rain: 0.55, fire: 0.60, tape: 0.36 };
    return level01 * (scale[layer] || 0.4);
  }

  function syncLayers({ createIfNeeded = true } = {}) {
    const state = getState();
    const amb = state.ambience || {};
    const anyActive = AMBIENCE_LAYERS.some(k => Number(amb[k] || 0) > 0);
    if (!anyActive) {
      AMBIENCE_LAYERS.forEach(stopLayer);
      return;
    }
    const ctx = getAudioCtx();
    if (!ctx) {
      if (!createIfNeeded) return;
      return;
    }
    const busInfo = ensureBus();
    if (!busInfo) return;
    const now = busInfo.ctx.currentTime;

    for (const layer of AMBIENCE_LAYERS) {
      const pct = clamp(amb[layer] || 0, 0, 100);
      if (pct <= 0) {
        if (activeNodes[layer]) stopLayer(layer);
        continue;
      }
      const entry = activeNodes[layer] || startLayer(layer, busInfo.ctx, busInfo.bus);
      const target = layerTargetGain(layer, pct / 100);
      entry.gain.gain.setTargetAtTime(Math.max(0.0001, target), now, 0.08);
    }
  }

  function hasActiveLayer() {
    const amb = getState().ambience || {};
    return AMBIENCE_LAYERS.some(k => Number(amb[k] || 0) > 0);
  }

  function playNeedleDrop() {
    const state = getState();
    if (!state.needleDrop || state.muted) return;
    const busInfo = ensureBus();
    if (!busInfo) return;
    const { ctx, bus } = busInfo;
    const now = ctx.currentTime;

    // 1. Soft cartridge thud on vinyl lead-in groove
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(118, now);
    thud.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.18, now + 0.012);
    thudGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.19);
    thud.connect(thudGain);
    thudGain.connect(bus);
    thud.start(now);
    thud.stop(now + 0.21);

    // 2. Brief lead-in groove hiss burst
    const hiss = ctx.createBufferSource();
    hiss.buffer = getWhiteBuffer(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2100;
    bp.Q.value = 1.1;
    const hGain = ctx.createGain();
    hGain.gain.setValueAtTime(0.0001, now);
    hGain.gain.linearRampToValueAtTime(0.045, now + 0.02);
    hGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);
    hiss.connect(bp);
    bp.connect(hGain);
    hGain.connect(bus);
    hiss.start(now);
    hiss.stop(now + 0.26);
  }

  return { syncLayers, hasActiveLayer, playNeedleDrop };
}
