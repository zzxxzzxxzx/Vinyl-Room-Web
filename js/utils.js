// ==========================================
// SHARED UTILITIES & SECURITY HELPERS
// ==========================================

export function clamp(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeUrl(raw, { allowRelativeAsset = false, allowBlob = false, allowImageData = false, requireHttps = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (allowRelativeAsset && /^assets\/[A-Za-z0-9_.\-\/]+$/.test(s) && !s.includes('..')) {
    return s;
  }
  if (allowBlob && s.startsWith('blob:')) {
    return s;
  }
  if (allowImageData && /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(s)) {
    return s;
  }
  try {
    const u = new URL(s);
    if (requireHttps) {
      return u.protocol === 'https:' ? u.href : '';
    }
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : '';
  } catch (_) {
    return '';
  }
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const r = Math.floor(sec % 60);
  return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
}

export function debounce(fn, waitMs = 150) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

export function getTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'label.cursor-pointer',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

export function createFocusTrap(containerEl) {
  let previousFocus = null;

  function getFocusable() {
    if (!containerEl) return [];
    return Array.from(containerEl.querySelectorAll(FOCUSABLE_SELECTOR)).filter(el => {
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') return false;
      return true;
    });
  }

  function handleKeydown(e) {
    if (e.key !== 'Tab') return;
    const focusables = getFocusable();
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !containerEl.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !containerEl.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  }

  return {
    activate() {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener('keydown', handleKeydown);
      requestAnimationFrame(() => {
        const focusables = getFocusable();
        if (focusables.length > 0) focusables[0].focus();
      });
    },
    deactivate() {
      document.removeEventListener('keydown', handleKeydown);
      if (previousFocus && typeof previousFocus.focus === 'function' && document.contains(previousFocus)) {
        try { previousFocus.focus(); } catch (_) {}
      }
      previousFocus = null;
    }
  };
}
