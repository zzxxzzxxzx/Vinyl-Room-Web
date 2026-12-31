// ==========================================
// FOCUS / POMODORO TIMER MODULE
// ==========================================

import { formatTime, getTodayKey } from './utils.js';

export const POMODORO_PRESETS = {
  '25-5':  { label: '25 / 5',  focusMin: 25, breakMin: 5 },
  '50-10': { label: '50 / 10', focusMin: 50, breakMin: 10 },
  '15-3':  { label: '15 / 3',  focusMin: 15, breakMin: 3 }
};

export function createPomodoroController({ state, onSave, onChime, onToast, onBreakPauseMusic }) {
  let intervalId = null;
  let phase = 'focus'; // 'focus' | 'break'
  let running = false;
  let remainingSec = (state.pomodoro.focusMin || 25) * 60;
  let endTimestamp = 0;

  function ensureTodayStats() {
    const today = getTodayKey();
    if (state.pomodoro.lastDate !== today) {
      state.pomodoro.lastDate = today;
      state.pomodoro.completedToday = 0;
    }
  }

  function getTotalSecForPhase(p) {
    return (p === 'break' ? state.pomodoro.breakMin : state.pomodoro.focusMin) * 60;
  }

  function render() {
    const headerBadge = document.getElementById('focusHeaderLabel');
    const headerDot = document.getElementById('focusHeaderDot');
    const timeEl = document.getElementById('pomodoroTimeDisplay');
    const phaseEl = document.getElementById('pomodoroPhaseLabel');
    const startBtn = document.getElementById('pomodoroStartBtn');
    const countEl = document.getElementById('pomodoroCompletedCount');
    const pauseToggle = document.getElementById('pomodoroPauseOnBreak');

    ensureTodayStats();
    const formatted = formatTime(remainingSec);

    if (headerBadge) {
      headerBadge.textContent = running ? `${phase === 'break' ? 'BRK' : 'FOC'} ${formatted}` : 'Focus';
    }
    if (headerDot) {
      headerDot.className = running
        ? (phase === 'break'
          ? 'w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse shrink-0'
          : 'w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0')
        : 'w-1.5 h-1.5 rounded-full bg-white/35 shrink-0';
    }
    if (timeEl) timeEl.textContent = formatted;
    if (phaseEl) {
      phaseEl.textContent = phase === 'break' ? 'BREAK TIME' : 'DEEP FOCUS';
      phaseEl.className = phase === 'break'
        ? 'text-[10px] font-mono-num uppercase tracking-widest text-emerald-400'
        : 'text-[10px] font-mono-num uppercase tracking-widest text-amber-400';
    }
    if (startBtn) startBtn.textContent = running ? 'Pause' : 'Start';
    if (countEl) countEl.textContent = `${state.pomodoro.completedToday} done today`;
    if (pauseToggle) {
      pauseToggle.classList.toggle('on', Boolean(state.pomodoro.pauseOnBreak));
      pauseToggle.setAttribute('aria-checked', String(Boolean(state.pomodoro.pauseOnBreak)));
    }

    const activePreset = `${state.pomodoro.focusMin}-${state.pomodoro.breakMin}`;
    document.querySelectorAll('.pomo-preset-btn').forEach(btn => {
      const active = btn.getAttribute('data-pomo-preset') === activePreset;
      btn.classList.toggle('active', active);
      btn.classList.toggle('text-white', active);
      btn.classList.toggle('text-white/75', !active);
    });
  }

  function stopTick() {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
    }
  }

  function completePhase() {
    stopTick();
    running = false;
    onChime();

    if (phase === 'focus') {
      ensureTodayStats();
      state.pomodoro.completedToday = (state.pomodoro.completedToday || 0) + 1;
      phase = 'break';
      remainingSec = getTotalSecForPhase('break');
      onSave();
      if (state.pomodoro.pauseOnBreak) {
        onBreakPauseMusic();
      }
      onToast(`Focus session complete! Time for a ${state.pomodoro.breakMin}m break.`);
    } else {
      phase = 'focus';
      remainingSec = getTotalSecForPhase('focus');
      onToast(`Break finished! Ready for ${state.pomodoro.focusMin}m focus.`);
    }
    render();
  }

  function start() {
    if (running) {
      pause();
      return;
    }
    running = true;
    endTimestamp = Date.now() + remainingSec * 1000;
    stopTick();
    intervalId = setInterval(() => {
      const rem = Math.max(0, Math.ceil((endTimestamp - Date.now()) / 1000));
      remainingSec = rem;
      if (rem <= 0) {
        completePhase();
      } else {
        render();
      }
    }, 500);
    render();
  }

  function pause() {
    if (!running) return;
    remainingSec = Math.max(0, Math.ceil((endTimestamp - Date.now()) / 1000));
    running = false;
    stopTick();
    render();
  }

  function reset() {
    running = false;
    stopTick();
    remainingSec = getTotalSecForPhase(phase);
    render();
  }

  function skipPhase() {
    running = false;
    stopTick();
    phase = phase === 'focus' ? 'break' : 'focus';
    remainingSec = getTotalSecForPhase(phase);
    render();
    onToast(phase === 'break' ? 'Switched to Break phase' : 'Switched to Focus phase');
  }

  function setPreset(key) {
    const cfg = POMODORO_PRESETS[key];
    if (!cfg) return;
    state.pomodoro.focusMin = cfg.focusMin;
    state.pomodoro.breakMin = cfg.breakMin;
    running = false;
    stopTick();
    phase = 'focus';
    remainingSec = cfg.focusMin * 60;
    onSave();
    render();
  }

  function togglePauseOnBreak() {
    state.pomodoro.pauseOnBreak = !state.pomodoro.pauseOnBreak;
    onSave();
    render();
  }

  function bindEvents() {
    const startBtn = document.getElementById('pomodoroStartBtn');
    const resetBtn = document.getElementById('pomodoroResetBtn');
    const skipBtn = document.getElementById('pomodoroSkipBtn');
    const pauseToggle = document.getElementById('pomodoroPauseOnBreak');

    if (startBtn) startBtn.addEventListener('click', start);
    if (resetBtn) resetBtn.addEventListener('click', reset);
    if (skipBtn) skipBtn.addEventListener('click', skipPhase);
    if (pauseToggle) pauseToggle.addEventListener('click', togglePauseOnBreak);
    document.querySelectorAll('.pomo-preset-btn').forEach(btn => {
      btn.addEventListener('click', () => setPreset(btn.getAttribute('data-pomo-preset')));
    });
    render();
  }

  return { bindEvents, render, start, pause, reset, skipPhase, setPreset };
}
