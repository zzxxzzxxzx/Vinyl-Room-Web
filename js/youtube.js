// ==========================================
// STABILIZED YOUTUBE / YT MUSIC IFRAME ENGINE
// ==========================================

import { formatTime } from './utils.js';

export function parseYouTubeUrl(rawUrl) {
  const cleaned = (rawUrl || '').trim();
  if (!cleaned) return null;
  try {
    const u = new URL(cleaned.startsWith('http') ? cleaned : 'https://' + cleaned);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (!['youtube.com', 'music.youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) {
      return null;
    }
    let videoId = '';
    let listId = u.searchParams.get('list') || '';
    if (host === 'youtu.be') {
      videoId = u.pathname.replace(/^\//, '').split('/')[0] || '';
    } else if (u.pathname.startsWith('/shorts/')) {
      videoId = u.pathname.split('/')[2] || '';
    } else {
      videoId = u.searchParams.get('v') || '';
    }
    if (videoId && !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) videoId = '';
    if (listId && !/^[A-Za-z0-9_-]{10,64}$/.test(listId)) listId = '';
    const isAutoMix = /^RD/i.test(listId);
    if (isAutoMix && videoId) listId = '';
    if (!videoId && !listId) return null;
    const rawIdx = Number(u.searchParams.get('index'));
    const startIndex = Number.isFinite(rawIdx) && rawIdx > 0 ? rawIdx - 1 : 0;
    return { videoId, listId, startIndex, isMusicHost: host === 'music.youtube.com' };
  } catch (_) {
    return null;
  }
}

export function createYouTubeController({
  state,
  records,
  els,
  onToast,
  onSaveCustomStations,
  onPlaybackUI,
  onRenderList,
  onSyncMarquees,
  onUpdateMediaSession
}) {
  let ytPlayer = null;
  let ytReady = false;
  let ytApiLoading = false;
  let ytApiTimeout = null;
  let ytPendingRec = null;
  let ytProgressTimer = null;
  let ytLoadWatchdog = null;
  let ytLoadedListId = '';
  let ytLoadedVideoId = '';
  let ytPlaylistConfigured = false;
  let ytPlaylistFallbackTried = false;
  let ytShuffleEnabled = false;
  let ytConsecutiveErrors = 0;
  let ytStoppingInternal = false;
  let ytDockMinimized = true;

  const containerEl = document.getElementById('ytPlayerContainer');
  const labelEl = document.getElementById('ytDockLabel');
  const dotEl = document.getElementById('ytDockDot');
  const toggleBtn = document.getElementById('ytDockToggleBtn');
  const frameWrapEl = document.getElementById('ytPlayerFrameWrap');

  function setDockMode(mode) {
    if (!containerEl) return;
    if (mode === 'hidden') {
      containerEl.style.zIndex = '-1';
      containerEl.style.opacity = '0.01';
      containerEl.style.pointerEvents = 'none';
      containerEl.style.transform = 'scale(0.88)';
      containerEl.style.boxShadow = '';
      containerEl.style.borderColor = '';
      return;
    }
    containerEl.style.zIndex = '45';
    containerEl.style.pointerEvents = 'auto';
    containerEl.style.transform = 'scale(1)';
    if (mode === 'unlock') {
      containerEl.style.opacity = '1';
      containerEl.style.borderColor = 'rgba(251, 191, 36, 0.55)';
      containerEl.style.boxShadow = '0 12px 36px rgba(244, 63, 94, 0.28)';
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse shrink-0';
      if (ytDockMinimized) {
        containerEl.style.width = 'auto';
        containerEl.style.minWidth = '184px';
        containerEl.style.borderRadius = '9999px';
        if (frameWrapEl) { frameWrapEl.style.height = '1px'; frameWrapEl.style.opacity = '0.04'; }
        if (labelEl) labelEl.textContent = 'Expand to Play';
        if (toggleBtn) toggleBtn.textContent = 'Expand';
      } else {
        containerEl.style.width = '248px';
        containerEl.style.minWidth = '248px';
        containerEl.style.borderRadius = '16px';
        if (frameWrapEl) { frameWrapEl.style.height = '140px'; frameWrapEl.style.opacity = '1'; }
        if (labelEl) labelEl.textContent = 'Tap Play Inside';
        if (toggleBtn) toggleBtn.textContent = 'Hide';
      }
      return;
    }
    containerEl.style.borderColor = '';
    containerEl.style.boxShadow = '';
    if (ytDockMinimized) {
      containerEl.style.opacity = '0.94';
      containerEl.style.width = 'auto';
      containerEl.style.minWidth = '164px';
      containerEl.style.borderRadius = '9999px';
      if (frameWrapEl) { frameWrapEl.style.height = '1px'; frameWrapEl.style.opacity = '0.04'; }
      if (labelEl) labelEl.textContent = 'YouTube';
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0';
      if (toggleBtn) toggleBtn.textContent = 'Expand';
    } else {
      containerEl.style.opacity = '0.96';
      containerEl.style.width = '236px';
      containerEl.style.minWidth = '236px';
      containerEl.style.borderRadius = '16px';
      if (frameWrapEl) { frameWrapEl.style.height = '132px'; frameWrapEl.style.opacity = '1'; }
      if (labelEl) labelEl.textContent = 'YouTube Live';
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0';
      if (toggleBtn) toggleBtn.textContent = 'Hide';
    }
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      ytDockMinimized = !ytDockMinimized;
      const rec = records[state.activeRecordIndex];
      if (rec && rec.type === 'youtube') {
        const needsUnlock = Boolean(containerEl && containerEl.style.borderColor);
        setDockMode(needsUnlock ? 'unlock' : 'active');
      }
    });
  }

  function clearWatchdog() {
    if (ytLoadWatchdog) {
      clearTimeout(ytLoadWatchdog);
      ytLoadWatchdog = null;
    }
  }

  function stop() {
    clearWatchdog();
    if (ytProgressTimer) {
      clearInterval(ytProgressTimer);
      ytProgressTimer = null;
    }
    if (ytPlayer && ytReady) {
      ytStoppingInternal = true;
      try { ytPlayer.pauseVideo(); } catch (_) {}
      setTimeout(() => { ytStoppingInternal = false; }, 250);
    }
    const rec = records[state.activeRecordIndex];
    if (!rec || rec.type !== 'youtube') {
      setDockMode('hidden');
    }
  }

  function startProgressPoll() {
    if (ytProgressTimer) clearInterval(ytProgressTimer);
    ytProgressTimer = setInterval(() => {
      const rec = records[state.activeRecordIndex];
      if (!state.isPlaying || !rec || rec.type !== 'youtube' || !ytPlayer || !ytReady) return;
      try {
        const cur = ytPlayer.getCurrentTime();
        const dur = ytPlayer.getDuration();
        if (Number.isFinite(cur) && cur >= 0) {
          els.trackCurrentTime.textContent = formatTime(cur);
        }
        if (Number.isFinite(dur) && dur > 0) {
          els.trackDuration.textContent = formatTime(dur);
          els.trackSeekSlider.value = String(Math.round((cur / dur) * 1000));
          els.trackSeekSlider.dispatchEvent(new Event('sync-fill'));
        }
      } catch (_) {}
    }, 500);
  }

  function syncTrackMetadata() {
    const rec = records[state.activeRecordIndex];
    if (!rec || rec.type !== 'youtube' || !ytPlayer || !ytReady) return;
    try {
      const data = ytPlayer.getVideoData ? ytPlayer.getVideoData() : null;
      const plist = (rec.ytListId && ytPlayer.getPlaylist) ? ytPlayer.getPlaylist() : null;
      const pIdx = (rec.ytListId && ytPlayer.getPlaylistIndex) ? ytPlayer.getPlaylistIndex() : -1;
      const counterEl = document.getElementById('ytPlaylistCounter');
      if (counterEl && rec.ytListId) {
        if (Array.isArray(plist) && plist.length > 0 && pIdx >= 0) {
          counterEl.textContent = `PLAYLIST ${pIdx + 1} / ${plist.length}`;
        } else {
          counterEl.textContent = 'YT PLAYLIST';
        }
      }
      if (data && data.title) {
        const author = data.author ? ' • ' + data.author : '';
        const prefix = (Array.isArray(plist) && plist.length > 0 && pIdx >= 0)
          ? `Playlist ${pIdx + 1}/${plist.length}`
          : (rec.ytListId ? 'YouTube Playlist' : 'YouTube Music');
        const nextTitle = data.title;
        const nextSub = prefix + author;
        let changed = false;
        if (rec.title !== nextTitle) { rec.title = nextTitle; changed = true; }
        if (rec.subtitle !== nextSub) { rec.subtitle = nextSub; changed = true; }
        if (data.video_id) {
          ytLoadedVideoId = data.video_id;
          const thumb = 'https://i.ytimg.com/vi/' + data.video_id + '/hqdefault.jpg';
          if (rec.cover !== thumb) {
            rec.cover = thumb;
            els.vinylCoverImg.src = thumb;
            changed = true;
          }
        }
        if (changed) {
          els.nowPlayingTitle.textContent = rec.title;
          const clone = document.getElementById('nowPlayingTitleClone');
          if (clone) clone.textContent = rec.title;
          els.nowPlayingSub.textContent = rec.subtitle;
          if (rec.isCustom) onSaveCustomStations();
          onUpdateMediaSession();
          onRenderList();
          requestAnimationFrame(onSyncMarquees);
        }
      }
    } catch (_) {}
  }

  function armWatchdog(rec, attempt = 1) {
    clearWatchdog();
    ytLoadWatchdog = setTimeout(() => {
      const active = records[state.activeRecordIndex];
      if (!state.isPlaying || !active || active.id !== rec.id || !ytPlayer || !ytReady) return;
      try {
        const pState = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
        if (pState === window.YT.PlayerState.PLAYING) {
          clearWatchdog();
          return;
        }
        if (pState === window.YT.PlayerState.BUFFERING && attempt < 4) {
          armWatchdog(rec, attempt + 1);
          return;
        }
        if (pState === -1 && rec.ytListId && rec.ytVideoId && !ytPlaylistFallbackTried) {
          ytPlaylistFallbackTried = true;
          ytLoadedListId = '';
          ytLoadedVideoId = rec.ytVideoId;
          ytPlayer.loadVideoById({ videoId: rec.ytVideoId, startSeconds: 0 });
          armWatchdog(rec, 1);
          return;
        }
        if (attempt === 1) {
          try { ytPlayer.playVideo(); } catch (_) {}
          armWatchdog(rec, 2);
          return;
        }
        state.streamBuffering = false;
        setDockMode('unlock');
        if (els.statusText) els.statusText.textContent = 'Tap YT Player';
        onToast('Tap Expand on the YouTube bar to start playback.');
      } catch (_) {}
    }, attempt === 1 ? 2600 : 3200);
  }

  function initPlayerInstance() {
    if (ytPlayer || !window.YT || !window.YT.Player) return;
    if (ytApiTimeout) {
      clearTimeout(ytApiTimeout);
      ytApiTimeout = null;
    }
    ytPlayer = new window.YT.Player('ytPlayerHost', {
      width: '100%',
      height: '100%',
      playerVars: {
        autoplay: 0,
        controls: 1,
        playsinline: 1,
        fs: 0,
        rel: 0,
        modestbranding: 1,
        enablejsapi: 1,
        ...(location.protocol.startsWith('http') ? { origin: location.origin } : {})
      },
      events: {
        onReady: () => {
          ytReady = true;
          try {
            const ifr = ytPlayer.getIframe && ytPlayer.getIframe();
            if (ifr) {
              ifr.style.width = '100%';
              ifr.style.height = '100%';
              ifr.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
              ifr.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
            }
          } catch (_) {}
          if (ytPendingRec && state.isPlaying) {
            const target = ytPendingRec;
            ytPendingRec = null;
            loadAndPlay(target);
          }
        },
        onStateChange: (e) => {
          const rec = records[state.activeRecordIndex];
          if (!rec || rec.type !== 'youtube') return;
          if (e.data === window.YT.PlayerState.PLAYING) {
            clearWatchdog();
            ytConsecutiveErrors = 0;
            state.streamBuffering = false;
            state.isPlaying = true;
            setDockMode('active');
            if (rec.ytListId && !ytPlaylistConfigured) {
              ytPlaylistConfigured = true;
              try {
                ytPlayer.setLoop(true);
                if (ytShuffleEnabled) ytPlayer.setShuffle(true);
              } catch (_) {}
            }
            syncTrackMetadata();
            startProgressPoll();
            onPlaybackUI();
          } else if (e.data === window.YT.PlayerState.BUFFERING) {
            state.streamBuffering = true;
            onPlaybackUI();
          } else if (e.data === window.YT.PlayerState.CUED) {
            if (state.isPlaying && !ytStoppingInternal) {
              try { ytPlayer.playVideo(); } catch (_) {}
            }
          } else if (e.data === window.YT.PlayerState.PAUSED) {
            if (!ytStoppingInternal && state.isPlaying && !state.streamBuffering) {
              clearWatchdog();
              state.isPlaying = false;
              onPlaybackUI();
            }
          } else if (e.data === window.YT.PlayerState.ENDED) {
            if (!rec.ytListId) {
              clearWatchdog();
              state.isPlaying = false;
              state.streamBuffering = false;
              onPlaybackUI();
            }
          }
        },
        onError: (e) => {
          const rec = records[state.activeRecordIndex];
          if (!rec || rec.type !== 'youtube') return;
          if (rec.ytListId && ytPlayer && ytReady && ytConsecutiveErrors < 5) {
            ytConsecutiveErrors++;
            onToast('Skipping embed-restricted track in playlist...');
            setTimeout(() => {
              try { ytPlayer.nextVideo(); } catch (_) {}
            }, 350);
            return;
          }
          clearWatchdog();
          ytLoadedListId = '';
          ytLoadedVideoId = '';
          state.streamBuffering = false;
          state.isPlaying = false;
          onPlaybackUI();
          if (e.data === 101 || e.data === 150) {
            onToast('This track disables external playback. Try another link.');
          } else {
            onToast('Video not found or unavailable to play.');
          }
        }
      }
    });
  }

  function ensureApi() {
    if (window.YT && window.YT.Player) {
      initPlayerInstance();
      return;
    }
    if (ytApiLoading) return;
    ytApiLoading = true;
    window.onYouTubeIframeAPIReady = () => {
      ytApiLoading = false;
      initPlayerInstance();
    };
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = () => {
      ytApiLoading = false;
      state.streamBuffering = false;
      state.isPlaying = false;
      onPlaybackUI();
      onToast('Failed to load YouTube API. Check network or ad blocker.');
    };
    document.head.appendChild(tag);
    if (ytApiTimeout) clearTimeout(ytApiTimeout);
    ytApiTimeout = setTimeout(() => {
      if (!ytReady) {
        ytApiLoading = false;
        if (ytPendingRec && state.isPlaying) {
          state.streamBuffering = false;
          state.isPlaying = false;
          onPlaybackUI();
          onToast('YouTube connection timed out. Tap Play to retry.');
        }
      }
    }, 10000);
  }

  function loadAndPlay(rec) {
    setDockMode('active');
    if (!ytPlayer || !ytReady) {
      ytPendingRec = rec;
      state.streamBuffering = true;
      onPlaybackUI();
      ensureApi();
      return;
    }
    clearWatchdog();
    ytStoppingInternal = false;
    ytPlaylistFallbackTried = false;
    state.streamBuffering = true;
    onPlaybackUI();
    try {
      const targetVol = Math.round(state.volumes.music * state.sleepFadeMultiplier * state.crossfadeMultiplier * 100);
      ytPlayer.setVolume(targetVol);
      if (state.muted) ytPlayer.mute();
      else ytPlayer.unMute();

      ytConsecutiveErrors = 0;
      const pState = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
      const hasMedia = pState === window.YT.PlayerState.PAUSED || pState === window.YT.PlayerState.CUED || pState === window.YT.PlayerState.PLAYING;
      const sameSingle = Boolean(hasMedia && rec.ytVideoId && !rec.ytListId && ytLoadedVideoId === rec.ytVideoId);
      const samePlaylist = Boolean(hasMedia && rec.ytListId && ytLoadedListId === rec.ytListId);

      if (sameSingle || samePlaylist) {
        ytPlayer.playVideo();
      } else if (rec.ytListId) {
        ytLoadedListId = rec.ytListId;
        ytLoadedVideoId = '';
        ytPlaylistConfigured = false;
        ytPlayer.loadPlaylist({
          list: rec.ytListId,
          listType: 'playlist',
          index: rec.ytStartIndex || 0
        });
      } else if (rec.ytVideoId) {
        ytLoadedListId = '';
        ytLoadedVideoId = rec.ytVideoId;
        ytPlaylistConfigured = false;
        ytPlayer.loadVideoById({ videoId: rec.ytVideoId, startSeconds: 0 });
      }
      startProgressPoll();
      armWatchdog(rec, 1);
    } catch (_) {
      clearWatchdog();
      ytLoadedListId = '';
      ytLoadedVideoId = '';
      state.streamBuffering = false;
      state.isPlaying = false;
      onPlaybackUI();
      onToast('Unable to start this YouTube link.');
    }
  }

  function syncVolume(effectiveVol, muted) {
    if (ytPlayer && ytReady) {
      try {
        ytPlayer.setVolume(Math.round(effectiveVol * 100));
        if (muted) ytPlayer.mute();
        else ytPlayer.unMute();
      } catch (_) {}
    }
  }

  function seekRatio(ratio) {
    if (!ytPlayer || !ytReady) return false;
    try {
      const dur = ytPlayer.getDuration();
      if (Number.isFinite(dur) && dur > 0) {
        ytPlayer.seekTo(Math.max(0, Math.min(dur, ratio * dur)), true);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function seekBySeconds(deltaSec) {
    if (!ytPlayer || !ytReady) return false;
    try {
      const cur = ytPlayer.getCurrentTime();
      const dur = ytPlayer.getDuration();
      if (Number.isFinite(cur) && Number.isFinite(dur) && dur > 0) {
        ytPlayer.seekTo(Math.max(0, Math.min(dur, cur + deltaSec)), true);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function getProgressRatio() {
    if (!ytPlayer || !ytReady || typeof ytPlayer.getDuration !== 'function') return null;
    try {
      const dur = ytPlayer.getDuration();
      const cur = ytPlayer.getCurrentTime();
      if (Number.isFinite(dur) && dur > 0) {
        return Math.max(0, Math.min(1, cur / dur));
      }
    } catch (_) {}
    return null;
  }

  function stepPlaylist(delta) {
    if (!ytPlayer || !ytReady) return false;
    try {
      if (delta > 0) ytPlayer.nextVideo();
      else ytPlayer.previousVideo();
      setTimeout(syncTrackMetadata, 350);
      return true;
    } catch (_) {
      return false;
    }
  }

  function toggleShuffle() {
    ytShuffleEnabled = !ytShuffleEnabled;
    if (ytPlayer && ytReady) {
      try { ytPlayer.setShuffle(ytShuffleEnabled); } catch (_) {}
    }
    return ytShuffleEnabled;
  }

  function isShuffleEnabled() {
    return ytShuffleEnabled;
  }

  return {
    ensureApi,
    loadAndPlay,
    stop,
    syncVolume,
    seekRatio,
    seekBySeconds,
    getProgressRatio,
    stepPlaylist,
    toggleShuffle,
    isShuffleEnabled
  };
}
