// ==========================================
// WEB AUDIO ENGINE (FFT, EQ, PITCH/RPM, SYNTH, STREAM & FALLBACK)
// ==========================================

import { clamp, formatTime } from './utils.js';
import { EQ_PRESETS } from './stations.js';
import { createAmbienceEngine } from './ambience.js';

export function createAudioEngine({
  state,
  records,
  els,
  onToast,
  onSavePrefs,
  onPlaybackUI,
  onStepTrack,
  onTrackEnded,
  getYouTube,
  onLiveMetaStart,
  onLiveMetaStop
}) {
  let audioCtx = null;
  let masterGain = null;
  let musicGain = null;
  let eqLowFilter = null;
  let eqMidFilter = null;
  let eqHighFilter = null;
  let analyser = null;
  let freqData = null;
  let timeData = null;
  let customMediaSource = null;
  let streamMediaSource = null;
  let synthTimer = null;
  let stepIndex = 0;

  let sleepTickTimer = null;
  let crossfadeRaf = null;
  let crossfadeToken = 0;
  let streamFadeInSafetyTimer = null;
  let awaitingStreamFadeIn = false;
  let autoCrossfadeFired = false;
  let streamReconnectCount = 0;
  let streamReconnectTimer = null;
  let streamWatchdogTimer = null;
  let streamSessionId = 0;
  let currentStreamRecId = '';
  let lastStreamAttemptRecId = '';
  let currentLocalRecId = '';
  let localConsecutiveErrors = 0;
  let audioSuspendTimer = null;

  const ambience = createAmbienceEngine({
    getAudioCtx: () => audioCtx,
    getMasterGain: () => masterGain,
    getState: () => state
  });

  function setIOSAudioSession(mode) {
    try {
      if ('audioSession' in navigator && navigator.audioSession) {
        navigator.audioSession.type = mode;
      }
    } catch (_) {}
  }

  setIOSAudioSession('playback');

  function getSpeedMultiplier() {
    const rpmRatio = state.rpm === 45 ? (45 / 33.333) : 1;
    const pitchRatio = 1 + (state.pitchPercent / 100);
    return clamp(rpmRatio * pitchRatio, 0.5, 2.0);
  }

  function initAudioEngine() {
    setIOSAudioSession('playback');
    if (audioCtx) {
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      return;
    }
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioCtx = new AudioContextClass();

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.minDecibels = -85;
    analyser.maxDecibels = -12;
    analyser.smoothingTimeConstant = 0.66;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    timeData = new Uint8Array(analyser.frequencyBinCount);

    masterGain = audioCtx.createGain();
    masterGain.gain.value = state.muted ? 0 : 0.95;
    masterGain.connect(analyser);
    analyser.connect(audioCtx.destination);

    musicGain = audioCtx.createGain();
    musicGain.gain.value = state.volumes.music * state.sleepFadeMultiplier * state.crossfadeMultiplier;

    eqLowFilter = audioCtx.createBiquadFilter();
    eqLowFilter.type = 'lowshelf';
    eqLowFilter.frequency.value = 110;

    eqMidFilter = audioCtx.createBiquadFilter();
    eqMidFilter.type = 'peaking';
    eqMidFilter.frequency.value = 1000;
    eqMidFilter.Q.value = 0.9;

    eqHighFilter = audioCtx.createBiquadFilter();
    eqHighFilter.type = 'highshelf';
    eqHighFilter.frequency.value = 7500;

    musicGain.connect(eqLowFilter);
    eqLowFilter.connect(eqMidFilter);
    eqMidFilter.connect(eqHighFilter);
    eqHighFilter.connect(masterGain);

    applyEQPreset(state.eqPreset, false);
    applySpeedSettings(false);
    ambience.syncLayers({ createIfNeeded: true });

    try {
      customMediaSource = audioCtx.createMediaElementSource(els.customAudioEl);
      customMediaSource.connect(musicGain);
    } catch (_) {}

    try {
      streamMediaSource = audioCtx.createMediaElementSource(els.streamAudioEl);
      streamMediaSource.connect(musicGain);
    } catch (_) {}
  }

  function applyEQPreset(presetKey, notify = true) {
    const key = EQ_PRESETS[presetKey] ? presetKey : 'flat';
    state.eqPreset = key;
    const cfg = key === 'custom'
      ? { label: 'CUSTOM', low: state.customEq.low, mid: state.customEq.mid, high: state.customEq.high }
      : EQ_PRESETS[key];
    if (audioCtx && eqLowFilter && eqMidFilter && eqHighFilter) {
      const now = audioCtx.currentTime;
      eqLowFilter.gain.setTargetAtTime(cfg.low, now, 0.06);
      eqMidFilter.gain.setTargetAtTime(cfg.mid, now, 0.06);
      eqHighFilter.gain.setTargetAtTime(cfg.high, now, 0.06);
    }
    const eqLabel = document.getElementById('eqPresetLabel');
    if (eqLabel) eqLabel.textContent = cfg.label;
    document.querySelectorAll('.eq-btn').forEach(b => {
      const active = b.getAttribute('data-eq') === key;
      b.classList.toggle('active', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-white/75', !active);
    });
    if (notify) {
      onSavePrefs();
      onToast('Tone EQ: ' + cfg.label);
    }
  }

  function applySpeedSettings(restartSynth = true) {
    const mult = getSpeedMultiplier();
    els.customAudioEl.playbackRate = mult;
    if (restartSynth && state.isPlaying) {
      const cur = records[state.activeRecordIndex];
      if (cur && cur.type === 'synth') {
        startSynthLoop();
      }
    }
  }

  function syncAudioVolumes() {
    const effectiveVol = clamp(state.volumes.music * state.sleepFadeMultiplier * state.crossfadeMultiplier, 0, 1);
    const vol = state.muted ? 0 : effectiveVol;
    if (audioCtx && musicGain && masterGain) {
      const now = audioCtx.currentTime;
      musicGain.gain.setTargetAtTime(effectiveVol, now, 0.05);
      masterGain.gain.setTargetAtTime(state.muted ? 0 : 0.95, now, 0.05);
    }
    els.streamFallbackEl.volume = vol;
    els.streamFallbackEl.muted = state.muted;
    els.customAudioEl.muted = state.muted;
    els.streamAudioEl.muted = state.muted;
    const yt = getYouTube();
    if (yt) yt.syncVolume(effectiveVol, state.muted);
  }

  function cancelCrossfade(resetMultiplier = false) {
    crossfadeToken++;
    awaitingStreamFadeIn = false;
    if (streamFadeInSafetyTimer) {
      clearTimeout(streamFadeInSafetyTimer);
      streamFadeInSafetyTimer = null;
    }
    if (crossfadeRaf) {
      cancelAnimationFrame(crossfadeRaf);
      crossfadeRaf = null;
    }
    if (resetMultiplier) {
      state.crossfadeMultiplier = 1;
      syncAudioVolumes();
    }
  }

  function animateCrossfade(fromVal, toVal, durationMs, token, onDone) {
    if (durationMs <= 16) {
      if (token !== crossfadeToken) return;
      state.crossfadeMultiplier = toVal;
      syncAudioVolumes();
      if (onDone) onDone();
      return;
    }
    const start = performance.now();
    const step = (now) => {
      if (token !== crossfadeToken) return;
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
      state.crossfadeMultiplier = fromVal + (toVal - fromVal) * eased;
      syncAudioVolumes();
      if (t < 1) {
        crossfadeRaf = requestAnimationFrame(step);
      } else {
        crossfadeRaf = null;
        if (onDone) onDone();
      }
    };
    crossfadeRaf = requestAnimationFrame(step);
  }

  function triggerStreamFadeInIfWaiting() {
    if (!awaitingStreamFadeIn) return;
    awaitingStreamFadeIn = false;
    if (streamFadeInSafetyTimer) {
      clearTimeout(streamFadeInSafetyTimer);
      streamFadeInSafetyTimer = null;
    }
    const tok = crossfadeToken;
    const fadeInMs = Math.round(Math.min(2800, Math.max(400, state.crossfadeSec * 650)));
    animateCrossfade(state.crossfadeMultiplier, 1, fadeInMs, tok);
  }

  function applyCrossfadeSetting(sec, notify = true) {
    const val = [0, 2, 4, 6].includes(Number(sec)) ? Number(sec) : 2;
    state.crossfadeSec = val;
    const lbl = document.getElementById('crossfadeLabel');
    if (lbl) lbl.textContent = val === 0 ? 'OFF' : val + 'S';
    document.querySelectorAll('.xfade-btn').forEach(b => {
      const active = Number(b.getAttribute('data-xfade')) === val;
      b.classList.toggle('active', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-white/75', !active);
    });
    if (notify) {
      onSavePrefs();
      onToast(val === 0 ? 'Crossfade disabled' : 'Crossfade set to ' + val + 's');
    }
  }

  function setSleepTimer(minutes) {
    if (sleepTickTimer) {
      clearInterval(sleepTickTimer);
      sleepTickTimer = null;
    }
    state.sleepMinutes = minutes;
    state.sleepFadeMultiplier = 1;
    syncAudioVolumes();

    const labelEl = document.getElementById('sleepCountdownLabel');
    document.querySelectorAll('.sleep-btn').forEach(b => {
      const active = Number(b.getAttribute('data-sleep')) === minutes;
      b.classList.toggle('active', active);
      b.classList.toggle('text-white', active);
      b.classList.toggle('text-white/75', !active);
    });

    if (!minutes || minutes <= 0) {
      state.sleepEndsAt = 0;
      if (labelEl) labelEl.textContent = 'OFF';
      return;
    }

    state.sleepEndsAt = Date.now() + minutes * 60 * 1000;
    if (labelEl) labelEl.textContent = formatTime(minutes * 60);
    onToast('Sleep timer set for ' + minutes + 'm (fade-out)');

    sleepTickTimer = setInterval(() => {
      const remainingMs = state.sleepEndsAt - Date.now();
      if (remainingMs <= 0) {
        clearInterval(sleepTickTimer);
        sleepTickTimer = null;
        state.sleepMinutes = 0;
        state.sleepEndsAt = 0;
        state.sleepFadeMultiplier = 1;
        if (labelEl) labelEl.textContent = 'OFF';
        document.querySelectorAll('.sleep-btn').forEach(b => {
          const active = Number(b.getAttribute('data-sleep')) === 0;
          b.classList.toggle('active', active);
          b.classList.toggle('text-white', active);
          b.classList.toggle('text-white/75', !active);
        });
        if (state.isPlaying) togglePlay(false);
        syncAudioVolumes();
        onToast('Sleep timer finished. Playback paused.');
        return;
      }
      const remSec = Math.ceil(remainingMs / 1000);
      if (labelEl) labelEl.textContent = formatTime(remSec);
      if (remainingMs <= 8000 && state.isPlaying) {
        state.sleepFadeMultiplier = Math.max(0.05, remainingMs / 8000);
        syncAudioVolumes();
      }
    }, 500);
  }

  function triggerSynthChord(record, chordIdx) {
    if (!audioCtx || !state.isPlaying || record.type !== 'synth') return;
    const now = audioCtx.currentTime;
    const pitchMult = getSpeedMultiplier();
    const notes = record.chords[chordIdx % record.chords.length];
    const bass = record.bassNotes[chordIdx % record.bassNotes.length] * pitchMult;

    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const subOsc = audioCtx.createOscillator();
      const filter = audioCtx.createBiquadFilter();
      const env = audioCtx.createGain();

      osc.type = 'triangle';
      subOsc.type = 'sine';
      osc.frequency.value = freq * pitchMult;
      subOsc.frequency.value = freq * pitchMult * 2;
      osc.detune.value = (Math.random() - 0.5) * 6;

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, now);
      filter.frequency.exponentialRampToValueAtTime(480, now + 2.8);

      const startOffset = i * 0.045;
      env.gain.setValueAtTime(0.0001, now + startOffset);
      env.gain.linearRampToValueAtTime(0.08, now + startOffset + 0.14);
      env.gain.exponentialRampToValueAtTime(0.0008, now + 3.2);

      const subGain = audioCtx.createGain();
      subGain.gain.value = 0.12;

      osc.connect(filter);
      subOsc.connect(subGain);
      subGain.connect(filter);
      filter.connect(env);
      env.connect(musicGain);

      osc.start(now + startOffset);
      subOsc.start(now + startOffset);
      osc.stop(now + 3.3);
      subOsc.stop(now + 3.3);
    });

    const bassOsc = audioCtx.createOscillator();
    const bassEnv = audioCtx.createGain();
    bassOsc.type = 'sine';
    bassOsc.frequency.value = bass;
    bassEnv.gain.setValueAtTime(0.001, now);
    bassEnv.gain.linearRampToValueAtTime(0.28, now + 0.08);
    bassEnv.gain.exponentialRampToValueAtTime(0.001, now + 2.9);
    bassOsc.connect(bassEnv);
    bassEnv.connect(musicGain);
    bassOsc.start(now);
    bassOsc.stop(now + 3.0);
  }

  function triggerSoftKick() {
    const rec = records[state.activeRecordIndex];
    if (!audioCtx || !state.isPlaying || !rec || rec.type !== 'synth') return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);
    gain.gain.setValueAtTime(0.32, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain);
    gain.connect(musicGain);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  function triggerSoftRim() {
    const rec = records[state.activeRecordIndex];
    if (!audioCtx || !state.isPlaying || !rec || rec.type !== 'synth') return;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.04);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(gain);
    gain.connect(musicGain);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  function startSynthLoop() {
    stopSynthLoop();
    const record = records[state.activeRecordIndex];
    if (!record || record.type !== 'synth') return;
    const bpm = record.bpm * getSpeedMultiplier();
    const eighthNoteMs = Math.max(80, (60 / bpm / 2) * 1000);
    stepIndex = 0;

    const tick = () => {
      const cur = records[state.activeRecordIndex];
      if (!state.isPlaying || !cur || cur.type !== 'synth') return;
      const barStep = stepIndex % 16;
      if (barStep === 0) triggerSynthChord(cur, Math.floor(stepIndex / 16));
      if (barStep === 0 || barStep === 6 || barStep === 10) triggerSoftKick();
      if (barStep === 4 || barStep === 12) triggerSoftRim();
      stepIndex++;
    };

    tick();
    synthTimer = setInterval(tick, eighthNoteMs);
  }

  function stopSynthLoop() {
    if (synthTimer) {
      clearInterval(synthTimer);
      synthTimer = null;
    }
  }

  function playChime() {
    initAudioEngine();
    if (!audioCtx || !masterGain) return;
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = audioCtx.createOscillator();
      const env = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      env.gain.setValueAtTime(0.001, now + idx * 0.12);
      env.gain.linearRampToValueAtTime(0.14, now + idx * 0.12 + 0.05);
      env.gain.exponentialRampToValueAtTime(0.0005, now + idx * 0.12 + 2.0);
      osc.connect(env);
      env.connect(masterGain);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 2.1);
    });
  }

  function clearStreamWatchdog() {
    if (streamWatchdogTimer) {
      clearTimeout(streamWatchdogTimer);
      streamWatchdogTimer = null;
    }
  }

  function armStreamWatchdog(rec, isFallback, sessionId) {
    clearStreamWatchdog();
    streamWatchdogTimer = setTimeout(() => {
      streamWatchdogTimer = null;
      if (sessionId !== streamSessionId) return;
      const active = records[state.activeRecordIndex];
      if (!state.isPlaying || !active || active.type !== 'stream' || active.id !== rec.id) return;
      if (!isFallback && !state.usingFallbackStream) {
        playFallbackDirectStream(rec);
      } else {
        scheduleStreamReconnect(rec);
      }
    }, 12000);
  }

  function stopAllStreams() {
    streamSessionId++;
    currentStreamRecId = '';
    clearTimeout(streamReconnectTimer);
    streamReconnectTimer = null;
    clearStreamWatchdog();
    state.streamBuffering = false;
    state.usingFallbackStream = false;
    state.streamConfirmedLiveFft = false;
    els.streamAudioEl.pause();
    els.streamAudioEl.removeAttribute('src');
    els.streamAudioEl.load();
    els.streamFallbackEl.pause();
    els.streamFallbackEl.removeAttribute('src');
    els.streamFallbackEl.load();
  }

  function playFallbackDirectStream(rec) {
    if (!state.isPlaying) return;
    const active = records[state.activeRecordIndex];
    if (!active || active.id !== rec.id) return;
    const sessionId = ++streamSessionId;
    currentStreamRecId = rec.id;
    state.usingFallbackStream = true;
    state.streamBuffering = true;
    clearStreamWatchdog();
    onPlaybackUI();
    els.streamAudioEl.pause();
    els.streamAudioEl.removeAttribute('src');
    els.streamFallbackEl.src = rec.streamUrl;
    // Always respect sleepFadeMultiplier, crossfadeMultiplier, and mute state
    syncAudioVolumes();
    armStreamWatchdog(rec, true, sessionId);
    els.streamFallbackEl.play().catch((err) => {
      if (sessionId !== streamSessionId) return;
      if (err && err.name === 'AbortError') return;
      scheduleStreamReconnect(rec);
    });
  }

  function playActiveStream(rec, { isReconnect = false } = {}) {
    stopSynthLoop();
    els.customAudioEl.pause();
    if (!isReconnect && lastStreamAttemptRecId !== rec.id) {
      streamReconnectCount = 0;
    }
    lastStreamAttemptRecId = rec.id;
    stopAllStreams();
    const sessionId = ++streamSessionId;
    currentStreamRecId = rec.id;
    state.streamBuffering = true;
    state.usingFallbackStream = false;
    onPlaybackUI();

    els.streamAudioEl.src = rec.streamUrl;
    armStreamWatchdog(rec, false, sessionId);
    els.streamAudioEl.play().catch((err) => {
      if (sessionId !== streamSessionId) return;
      if (err && err.name === 'AbortError') return;
      if (state.isPlaying && !state.usingFallbackStream) {
        playFallbackDirectStream(rec);
      }
    });
  }

  function scheduleStreamReconnect(rec) {
    clearStreamWatchdog();
    const active = records[state.activeRecordIndex];
    if (!state.isPlaying || !active || active.id !== rec.id) return;
    if (!state.autoReconnect || streamReconnectCount >= 3) {
      state.streamBuffering = false;
      triggerStreamFadeInIfWaiting();
      onPlaybackUI();
      onToast('Stream temporarily interrupted. Try another station.');
      return;
    }
    streamReconnectCount++;
    const delayMs = streamReconnectCount * 2200;
    const expectedSession = streamSessionId;
    onToast(`Reconnecting stream (${streamReconnectCount}/3)...`);
    clearTimeout(streamReconnectTimer);
    streamReconnectTimer = setTimeout(() => {
      streamReconnectTimer = null;
      if (expectedSession !== streamSessionId) return;
      const cur = records[state.activeRecordIndex];
      if (state.isPlaying && cur && cur.id === rec.id) {
        playActiveStream(cur, { isReconnect: true });
      }
    }, delayMs);
  }

  function reconnectActiveStream() {
    const cur = records[state.activeRecordIndex];
    if (!state.isPlaying || !cur || cur.type !== 'stream') return;
    streamReconnectCount = 0;
    playActiveStream(cur, { isReconnect: true });
  }

  function restartLocalTrack() {
    const rec = records[state.activeRecordIndex];
    if (!rec || rec.type !== 'local') return;
    autoCrossfadeFired = false;
    els.customAudioEl.currentTime = 0;
    els.customAudioEl.playbackRate = getSpeedMultiplier();
    els.customAudioEl.play().catch(() => {
      state.isPlaying = false;
      onPlaybackUI();
    });
  }

  function resetAutoCrossfade() {
    autoCrossfadeFired = false;
  }

  function togglePlay(forceState, { waitStreamFade = false } = {}) {
    initAudioEngine();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const wasPlaying = state.isPlaying;
    state.isPlaying = typeof forceState === 'boolean' ? forceState : !state.isPlaying;
    const rec = records[state.activeRecordIndex];
    const yt = getYouTube();

    if (state.isPlaying && rec) {
      if (!wasPlaying && state.needleDrop) {
        ambience.playNeedleDrop();
      }
      if (rec.type === 'local') {
        if (yt) yt.stop();
        stopAllStreams();
        stopSynthLoop();
        onLiveMetaStop();
        if (currentLocalRecId !== rec.id || !els.customAudioEl.getAttribute('src')) {
          currentLocalRecId = rec.id;
          els.customAudioEl.src = rec.fileUrl;
        } else if (els.customAudioEl.ended) {
          els.customAudioEl.currentTime = 0;
        }
        els.customAudioEl.loop = (state.repeatMode === 'one');
        els.customAudioEl.playbackRate = getSpeedMultiplier();
        els.customAudioEl.play().catch(() => {
          onToast('Tap Play again to start your uploaded track.');
        });
      } else if (rec.type === 'youtube') {
        stopAllStreams();
        stopSynthLoop();
        onLiveMetaStop();
        els.customAudioEl.pause();
        if (yt) yt.loadAndPlay(rec);
      } else if (rec.type === 'stream') {
        if (yt) yt.stop();
        playActiveStream(rec);
        onLiveMetaStart(rec);
      } else {
        if (yt) yt.stop();
        stopAllStreams();
        onLiveMetaStop();
        els.customAudioEl.pause();
        startSynthLoop();
      }
    } else {
      if (yt) yt.stop();
      stopSynthLoop();
      onLiveMetaStop();
      els.customAudioEl.pause();
      stopAllStreams();
    }

    autoCrossfadeFired = false;
    if (state.isPlaying) {
      if (waitStreamFade && rec && rec.type === 'stream' && state.crossfadeSec > 0) {
        awaitingStreamFadeIn = true;
        clearTimeout(streamFadeInSafetyTimer);
        streamFadeInSafetyTimer = setTimeout(() => {
          triggerStreamFadeInIfWaiting();
        }, 2500);
        syncAudioVolumes();
      } else if (state.crossfadeSec > 0 && state.crossfadeMultiplier >= 0.99 && !wasPlaying) {
        const tok = ++crossfadeToken;
        state.crossfadeMultiplier = 0.08;
        syncAudioVolumes();
        animateCrossfade(0.08, 1, 360, tok);
      } else {
        syncAudioVolumes();
      }
    } else {
      cancelCrossfade(true);
    }

    onPlaybackUI();
  }

  function startCrossfadeTransition(nextFn) {
    cancelCrossfade(false);
    const tok = ++crossfadeToken;
    const fadeOutMs = Math.round(Math.min(1800, state.crossfadeSec * 450));
    const startMult = state.crossfadeMultiplier;
    animateCrossfade(startMult, 0.02, fadeOutMs, tok, () => {
      if (tok !== crossfadeToken) return;
      state.crossfadeMultiplier = 0.02;
      nextFn(tok);
    });
  }

  function finishCrossfadeFadeIn(tok, isStream) {
    if (isStream) {
      awaitingStreamFadeIn = true;
      clearTimeout(streamFadeInSafetyTimer);
      streamFadeInSafetyTimer = setTimeout(() => {
        triggerStreamFadeInIfWaiting();
      }, 2500);
      return;
    }
    const fadeInMs = Math.round(Math.min(2800, state.crossfadeSec * 650));
    animateCrossfade(0.02, 1, fadeInMs, tok);
  }

  function manageIdleSuspend() {
    const keepAwake = state.isPlaying || ambience.hasActiveLayer();
    if (!keepAwake && audioCtx && audioCtx.state === 'running' && !audioSuspendTimer) {
      audioSuspendTimer = setTimeout(() => {
        audioSuspendTimer = null;
        if (!state.isPlaying && !ambience.hasActiveLayer() && audioCtx && audioCtx.state === 'running') {
          audioCtx.suspend().catch(() => {});
        }
      }, 5000);
    } else if (keepAwake && audioSuspendTimer) {
      clearTimeout(audioSuspendTimer);
      audioSuspendTimer = null;
    }
  }

  function bindAudioElementEvents() {
    els.streamAudioEl.addEventListener('playing', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamAudioEl.getAttribute('src') || !rec || rec.id !== currentStreamRecId) return;
      streamReconnectCount = 0;
      clearTimeout(streamReconnectTimer);
      streamReconnectTimer = null;
      clearStreamWatchdog();
      state.streamBuffering = false;
      state.usingFallbackStream = false;
      triggerStreamFadeInIfWaiting();
      onPlaybackUI();
    });

    els.streamAudioEl.addEventListener('waiting', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamAudioEl.getAttribute('src') || !state.isPlaying || !rec || rec.id !== currentStreamRecId || state.usingFallbackStream) return;
      state.streamBuffering = true;
      armStreamWatchdog(rec, false, streamSessionId);
      onPlaybackUI();
    });

    els.streamAudioEl.addEventListener('stalled', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamAudioEl.getAttribute('src') || !state.isPlaying || !rec || rec.id !== currentStreamRecId || state.usingFallbackStream) return;
      armStreamWatchdog(rec, false, streamSessionId);
    });

    els.streamAudioEl.addEventListener('error', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamAudioEl.getAttribute('src') || !state.isPlaying || !rec || rec.type !== 'stream' || rec.id !== currentStreamRecId || state.usingFallbackStream) return;
      playFallbackDirectStream(rec);
    });

    els.streamFallbackEl.addEventListener('playing', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamFallbackEl.getAttribute('src') || !rec || rec.id !== currentStreamRecId) return;
      streamReconnectCount = 0;
      clearTimeout(streamReconnectTimer);
      streamReconnectTimer = null;
      clearStreamWatchdog();
      state.streamBuffering = false;
      triggerStreamFadeInIfWaiting();
      onPlaybackUI();
    });

    els.streamFallbackEl.addEventListener('waiting', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamFallbackEl.getAttribute('src') || !state.isPlaying || !rec || rec.id !== currentStreamRecId) return;
      state.streamBuffering = true;
      armStreamWatchdog(rec, true, streamSessionId);
      onPlaybackUI();
    });

    els.streamFallbackEl.addEventListener('stalled', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamFallbackEl.getAttribute('src') || !state.isPlaying || !rec || rec.id !== currentStreamRecId) return;
      armStreamWatchdog(rec, true, streamSessionId);
    });

    els.streamFallbackEl.addEventListener('error', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.streamFallbackEl.getAttribute('src') || !state.isPlaying || !rec || rec.type !== 'stream' || rec.id !== currentStreamRecId) return;
      scheduleStreamReconnect(rec);
    });

    els.customAudioEl.addEventListener('playing', () => {
      localConsecutiveErrors = 0;
      state.streamBuffering = false;
      onPlaybackUI();
    });

    els.customAudioEl.addEventListener('error', () => {
      const rec = records[state.activeRecordIndex];
      if (!els.customAudioEl.getAttribute('src') || !state.isPlaying || !rec || rec.type !== 'local') return;
      if (state.repeatMode === 'all' && records.length > 1 && localConsecutiveErrors < 3) {
        localConsecutiveErrors++;
        onToast(`Unable to play "${rec.title}". Skipping...`);
        onStepTrack(1);
        return;
      }
      localConsecutiveErrors = 0;
      state.streamBuffering = false;
      state.isPlaying = false;
      onPlaybackUI();
      onToast(`Unable to play "${rec.title}".`);
    });

    els.customAudioEl.addEventListener('ended', () => {
      const rec = records[state.activeRecordIndex];
      if (!state.isPlaying || !rec || rec.type !== 'local') return;
      if (onTrackEnded) {
        onTrackEnded();
      } else if (state.repeatMode === 'all') {
        onStepTrack(1);
      } else if (state.repeatMode === 'off') {
        state.isPlaying = false;
        els.customAudioEl.currentTime = 0;
        onPlaybackUI();
      }
    });

    els.customAudioEl.addEventListener('timeupdate', () => {
      const dur = els.customAudioEl.duration;
      const cur = els.customAudioEl.currentTime;
      if (!state.isUserSeeking) {
        els.trackCurrentTime.textContent = formatTime(cur);
        els.trackDuration.textContent = formatTime(dur);
      }
      if (Number.isFinite(dur) && dur > 0) {
        if (!state.isUserSeeking) {
          els.trackSeekSlider.value = String(Math.round((cur / dur) * 1000));
          els.trackSeekSlider.dispatchEvent(new Event('sync-fill'));
        }
        const rec = records[state.activeRecordIndex];
        const remaining = dur - cur;
        if (autoCrossfadeFired && remaining > state.crossfadeSec + 1) {
          autoCrossfadeFired = false;
        }
        // Only auto-crossfade to next track when Repeat Mode is 'all' and user is not scrubbing
        if (
          state.isPlaying &&
          state.repeatMode === 'all' &&
          !state.isUserSeeking &&
          !els.customAudioEl.seeking &&
          rec && rec.type === 'local' &&
          state.crossfadeSec > 0 &&
          dur > state.crossfadeSec + 2 &&
          remaining <= state.crossfadeSec &&
          remaining > 0.25 &&
          !autoCrossfadeFired
        ) {
          autoCrossfadeFired = true;
          if (onTrackEnded) onTrackEnded();
          else onStepTrack(1);
        }
      }
    });

    els.customAudioEl.addEventListener('loadedmetadata', () => {
      els.trackDuration.textContent = formatTime(els.customAudioEl.duration);
      els.trackCurrentTime.textContent = formatTime(0);
      if (!state.isUserSeeking) {
        els.trackSeekSlider.value = '0';
        els.trackSeekSlider.dispatchEvent(new Event('sync-fill'));
      }
    });
  }

  function initMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => { if (!state.isPlaying) togglePlay(true); });
      navigator.mediaSession.setActionHandler('pause', () => { if (state.isPlaying) togglePlay(false); });
      navigator.mediaSession.setActionHandler('stop', () => { if (state.isPlaying) togglePlay(false); });
      navigator.mediaSession.setActionHandler('previoustrack', () => onStepTrack(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => onStepTrack(1));
    } catch (_) {}
  }

  function updateMediaSession(metaOverride) {
    if (!('mediaSession' in navigator)) return;
    const rec = records[state.activeRecordIndex];
    if (!rec) return;
    try {
      const title = (metaOverride && metaOverride.title) || rec.title;
      const artist = (metaOverride && metaOverride.artist) || rec.subtitle || 'VINYL ROOM';
      const cover = (metaOverride && metaOverride.cover) || rec.cover;
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist,
        album: 'VINYL ROOM • Desktop Studio',
        artwork: cover ? [{ src: cover, sizes: '512x512', type: 'image/jpeg' }] : []
      });
      navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
    } catch (_) {}
  }

  function getAnalyserNodes() {
    return { audioCtx, analyser, freqData, timeData };
  }

  function resumeIfNeeded() {
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  return {
    ambience,
    initAudioEngine,
    getSpeedMultiplier,
    applyEQPreset,
    applySpeedSettings,
    applyCrossfadeSetting,
    syncAudioVolumes,
    cancelCrossfade,
    startCrossfadeTransition,
    finishCrossfadeFadeIn,
    setSleepTimer,
    togglePlay,
    reconnectActiveStream,
    restartLocalTrack,
    resetAutoCrossfade,
    playChime,
    bindAudioElementEvents,
    initMediaSessionHandlers,
    updateMediaSession,
    getAnalyserNodes,
    resumeIfNeeded,
    manageIdleSuspend,
    setIOSAudioSession
  };
}
