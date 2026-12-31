// ==========================================
// STABILIZED YOUTUBE / YT MUSIC IFRAME ENGINE
// ==========================================

import { formatTime } from './utils.js';

function parseStartSeconds(u) {
  const raw = u.searchParams.get('t') || u.searchParams.get('start') || '';
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) return Math.max(0, Math.min(86400, Number(raw)));
  const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
  if (!m) return 0;
  const total = (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
  return Number.isFinite(total) ? Math.max(0, Math.min(86400, total)) : 0;
}

export function parseYouTubeUrl(rawUrl) {
  const cleaned = (rawUrl || '').trim();
  if (!cleaned) return null;
  try {
    const u = new URL(cleaned.startsWith('http') ? cleaned : 'https://' + cleaned);
    const host = u.hostname.replace(/^(www|m)\./i, '').toLowerCase();
    if (!['youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(host)) {
      return null;
    }
    let videoId = '';
    let listId = u.searchParams.get('list') || '';
    const pathParts = u.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be') {
      videoId = pathParts[0] || '';
    } else if (['shorts', 'live', 'embed', 'v'].includes((pathParts[0] || '').toLowerCase())) {
      videoId = pathParts[1] || '';
    } else {
      videoId = u.searchParams.get('v') || '';
    }
    if (videoId && !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) videoId = '';
    if (listId && !/^[A-Za-z0-9_-]{10,64}$/.test(listId)) listId = '';
    // Keep official YT Music RDCLAK playlists; drop ephemeral radio mixes when a videoId exists
    const isEphemeralMix = /^RD(?!CLAK)/i.test(listId);
    if (isEphemeralMix && videoId) listId = '';
    if (!videoId && !listId) return null;
    const rawIdx = Number(u.searchParams.get('index'));
    const startIndex = Number.isFinite(rawIdx) && rawIdx > 0 ? Math.floor(rawIdx) - 1 : 0;
    const startSeconds = parseStartSeconds(u);
    return {
      videoId,
      listId,
      startIndex,
      startSeconds,
      isMusicHost: host === 'music.youtube.com'
    };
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
  onUpdateMediaSession,
  onTrackEnded
}) {
  let ytPlayer = null;
  let ytReady = false;
  let ytApiLoading = false;
  let ytApiScriptEl = null;
  let ytApiTimeout = null;
  let ytPendingRec = null;
  let ytProgressTimer = null;
  let ytLoadWatchdog = null;
  let ytStopTimer = null;
  let ytErrorSkipTimer = null;
  let ytMetaSyncTimer = null;
  let ytPollTick = 0;

  let ytLoadedListId = '';
  let ytLoadedVideoId = '';
  let ytLastMetaVideoId = '';
  let ytLastMetaPlaylistIdx = -1;
  let ytPlaylistAppliedListId = '';
  let ytLastLoopApplied = null;
  let ytLastShuffleApplied = null;
  let ytPlaylistFallbackTried = false;
  let ytHtml5RetryTried = false;
  let ytShuffleEnabled = Boolean(state.shuffle);
  let ytConsecutiveErrors = 0;
  let ytStoppingInternal = false;
  let ytDockMinimized = true;
  let ytNeedsUnlock = false;

  // Track repeat-one guard for playlists (since YouTube auto-advances between playlist items)
  let ytLockedPlaylistIndex = -1;
  let ytUserSteppedAt = 0;
  let ytLastCurSec = 0;
  let ytLastDurSec = 0;
  let ytReplayingOne = false;

  const containerEl = document.getElementById('ytPlayerContainer');
  const labelEl = document.getElementById('ytDockLabel');
  const dotEl = document.getElementById('ytDockDot');
  const toggleBtn = document.getElementById('ytDockToggleBtn');
  const frameWrapEl = document.getElementById('ytPlayerFrameWrap');

  function getActiveRec() {
    return records[state.activeRecordIndex] || null;
  }

  function clearWatchdog() {
    if (ytLoadWatchdog) {
      clearTimeout(ytLoadWatchdog);
      ytLoadWatchdog = null;
    }
  }

  function clearTransientTimers() {
    clearWatchdog();
    if (ytErrorSkipTimer) {
      clearTimeout(ytErrorSkipTimer);
      ytErrorSkipTimer = null;
    }
    if (ytMetaSyncTimer) {
      clearTimeout(ytMetaSyncTimer);
      ytMetaSyncTimer = null;
    }
  }

  function setDockMode(mode) {
    if (!containerEl) return;
    if (mode === 'hidden') {
      ytNeedsUnlock = false;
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
      ytNeedsUnlock = true;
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
    ytNeedsUnlock = false;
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
      const rec = getActiveRec();
      if (rec && rec.type === 'youtube') {
        setDockMode(ytNeedsUnlock ? 'unlock' : 'active');
      }
    });
  }

  function applyPlaylistModes(rec, { force = false } = {}) {
    if (!rec || !rec.ytListId || !ytPlayer || !ytReady) return;
    const wantLoop = state.repeatMode === 'all';
    const wantShuffle = Boolean(ytShuffleEnabled);
    if (force || ytPlaylistAppliedListId !== rec.ytListId || ytLastLoopApplied !== wantLoop) {
      try {
        ytPlayer.setLoop(wantLoop);
        ytLastLoopApplied = wantLoop;
      } catch (_) {}
    }
    if (force || ytPlaylistAppliedListId !== rec.ytListId || ytLastShuffleApplied !== wantShuffle) {
      try {
        ytPlayer.setShuffle(wantShuffle);
        ytLastShuffleApplied = wantShuffle;
      } catch (_) {}
    }
    ytPlaylistAppliedListId = rec.ytListId;
  }

  function stop() {
    ytPendingRec = null;
    ytReplayingOne = false;
    clearTransientTimers();
    if (ytProgressTimer) {
      clearInterval(ytProgressTimer);
      ytProgressTimer = null;
    }
    if (ytStopTimer) {
      clearTimeout(ytStopTimer);
      ytStopTimer = null;
    }
    if (ytPlayer && ytReady) {
      ytStoppingInternal = true;
      try { ytPlayer.pauseVideo(); } catch (_) {}
      ytStopTimer = setTimeout(() => {
        ytStoppingInternal = false;
        ytStopTimer = null;
      }, 300);
    }
    const rec = getActiveRec();
    if (!rec || rec.type !== 'youtube') {
      setDockMode('hidden');
    }
  }

  function startProgressPoll() {
    if (ytProgressTimer) clearInterval(ytProgressTimer);
    ytPollTick = 0;
    ytProgressTimer = setInterval(() => {
      const rec = getActiveRec();
      if (!state.isPlaying || !rec || rec.type !== 'youtube' || !ytPlayer || !ytReady) return;
      try {
        const cur = ytPlayer.getCurrentTime();
        const dur = ytPlayer.getDuration();
        if (Number.isFinite(cur) && cur >= 0) {
          ytLastCurSec = cur;
          if (!state.isUserSeeking) {
            els.trackCurrentTime.textContent = formatTime(cur);
          }
        }
        if (Number.isFinite(dur) && dur > 0) {
          ytLastDurSec = dur;
          if (!state.isUserSeeking) {
            els.trackDuration.textContent = formatTime(dur);
            els.trackSeekSlider.value = String(Math.round((Math.min(cur, dur) / dur) * 1000));
            els.trackSeekSlider.dispatchEvent(new Event('sync-fill'));
          }
        }
        // Detect playlist track changes even before a state event fires
        ytPollTick++;
        if (ytPollTick % 3 === 0) {
          const data = ytPlayer.getVideoData ? ytPlayer.getVideoData() : null;
          const pIdx = (rec.ytListId && ytPlayer.getPlaylistIndex) ? ytPlayer.getPlaylistIndex() : -1;
          if ((data && data.video_id && data.video_id !== ytLastMetaVideoId) || pIdx !== ytLastMetaPlaylistIdx) {
            syncTrackMetadata();
          }
        }
      } catch (_) {}
    }, 500);
  }

  function syncTrackMetadata() {
    const rec = getActiveRec();
    if (!rec || rec.type !== 'youtube' || !ytPlayer || !ytReady) return;
    try {
      const data = ytPlayer.getVideoData ? ytPlayer.getVideoData() : null;
      const plist = (rec.ytListId && ytPlayer.getPlaylist) ? ytPlayer.getPlaylist() : null;
      const pIdx = (rec.ytListId && ytPlayer.getPlaylistIndex) ? ytPlayer.getPlaylistIndex() : -1;
      ytLastMetaPlaylistIdx = pIdx;

      const counterEl = document.getElementById('ytPlaylistCounter');
      if (counterEl && rec.ytListId) {
        if (Array.isArray(plist) && plist.length > 0 && pIdx >= 0) {
          counterEl.textContent = `PLAYLIST ${pIdx + 1} / ${plist.length}`;
        } else {
          counterEl.textContent = 'YT PLAYLIST';
        }
      }
      if (rec.ytListId && pIdx >= 0 && state.repeatMode !== 'one') {
        ytLockedPlaylistIndex = pIdx;
      } else if (rec.ytListId && pIdx >= 0 && ytLockedPlaylistIndex === -1) {
        ytLockedPlaylistIndex = pIdx;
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
          ytLastMetaVideoId = data.video_id;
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

  function scheduleMetaSync(delayMs = 350) {
    if (ytMetaSyncTimer) clearTimeout(ytMetaSyncTimer);
    ytMetaSyncTimer = setTimeout(() => {
      ytMetaSyncTimer = null;
      syncTrackMetadata();
    }, delayMs);
  }

  function armWatchdog(rec, attempt = 1) {
    clearWatchdog();
    const waitMs = attempt === 1 ? 3500 : 3800;
    ytLoadWatchdog = setTimeout(() => {
      const active = getActiveRec();
      if (!state.isPlaying || !active || active.type !== 'youtube' || active.id !== rec.id || !ytPlayer || !ytReady) return;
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
        // Fallback to single videoId if a playlist URL fails to load
        if (pState === -1 && rec.ytListId && rec.ytVideoId && !ytPlaylistFallbackTried && attempt >= 2) {
          ytPlaylistFallbackTried = true;
          ytLoadedListId = '';
          ytLoadedVideoId = rec.ytVideoId;
          ytPlaylistAppliedListId = '';
          ytPlayer.loadVideoById({
            videoId: rec.ytVideoId,
            startSeconds: rec.ytStartSeconds || 0
          });
          armWatchdog(rec, 1);
          return;
        }
        if (pState === -1 && attempt < 3) {
          try { ytPlayer.playVideo(); } catch (_) {}
          armWatchdog(rec, attempt + 1);
          return;
        }
        if (pState === window.YT.PlayerState.CUED && attempt === 1) {
          try { ytPlayer.playVideo(); } catch (_) {}
          armWatchdog(rec, 2);
          return;
        }
        state.streamBuffering = false;
        setDockMode('unlock');
        if (els.statusText) els.statusText.textContent = 'Tap YT Player';
        onToast('Tap Expand on the YouTube bar to start playback.');
      } catch (_) {}
    }, waitMs);
  }

  function applyVolumeNow() {
    if (!ytPlayer || !ytReady) return;
    try {
      const effectiveVol = Math.max(0, Math.min(1, state.volumes.music * state.sleepFadeMultiplier * state.crossfadeMultiplier));
      ytPlayer.setVolume(Math.round(effectiveVol * 100));
      if (state.muted) ytPlayer.mute();
      else ytPlayer.unMute();
    } catch (_) {}
  }

  function handleVideoEnded(rec) {
    clearWatchdog();
    ytReplayingOne = false;
    if (state.repeatMode === 'one') {
      try {
        ytReplayingOne = true;
        if (rec.ytListId && ytLockedPlaylistIndex >= 0 && ytPlayer.getPlaylistIndex) {
          const curIdx = ytPlayer.getPlaylistIndex();
          if (curIdx !== ytLockedPlaylistIndex && ytPlayer.playVideoAt) {
            ytPlayer.playVideoAt(ytLockedPlaylistIndex);
          } else {
            ytPlayer.seekTo(0, true);
            ytPlayer.playVideo();
          }
        } else {
          ytPlayer.seekTo(0, true);
          ytPlayer.playVideo();
        }
        ytLastCurSec = 0;
        setTimeout(() => { ytReplayingOne = false; }, 1200);
        return;
      } catch (_) {
        ytReplayingOne = false;
      }
    }

    if (state.repeatMode === 'off') {
      state.isPlaying = false;
      state.streamBuffering = false;
      ytLastCurSec = 0;
      onPlaybackUI();
      return;
    }

    // repeatMode === 'all'
    if (rec.ytListId) {
      // Some playlists ignore setLoop(true) on short/single-item lists
      try {
        const plist = ytPlayer.getPlaylist ? ytPlayer.getPlaylist() : null;
        if (Array.isArray(plist) && plist.length > 1 && ytPlayer.playVideoAt) {
          ytPlayer.playVideoAt(0);
          scheduleMetaSync(400);
          return;
        }
      } catch (_) {}
    }
    if (onTrackEnded) {
      onTrackEnded();
    } else {
      try {
        ytPlayer.seekTo(0, true);
        ytPlayer.playVideo();
      } catch (_) {
        state.isPlaying = false;
        state.streamBuffering = false;
        onPlaybackUI();
      }
    }
  }

  function initPlayerInstance() {
    if (ytPlayer || !window.YT || !window.YT.Player) return;
    if (ytApiTimeout) {
      clearTimeout(ytApiTimeout);
      ytApiTimeout = null;
    }
    const hostEl = document.getElementById('ytPlayerHost');
    if (!hostEl) return;

    ytPlayer = new window.YT.Player('ytPlayerHost', {
      width: '100%',
      height: '100%',
      playerVars: {
        autoplay: 0,
        controls: 1,
        playsinline: 1,
        fs: 0,
        rel: 0,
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
          applyVolumeNow();
          const active = getActiveRec();
          if (ytPendingRec && state.isPlaying && active && active.type === 'youtube' && active.id === ytPendingRec.id) {
            const target = ytPendingRec;
            ytPendingRec = null;
            loadAndPlay(target);
          } else {
            ytPendingRec = null;
          }
        },
        onStateChange: (e) => {
          const rec = getActiveRec();
          if (!rec || rec.type !== 'youtube') return;

          if (e.data === window.YT.PlayerState.PLAYING) {
            clearWatchdog();
            if (ytErrorSkipTimer) { clearTimeout(ytErrorSkipTimer); ytErrorSkipTimer = null; }
            ytConsecutiveErrors = 0;
            ytHtml5RetryTried = false;
            state.streamBuffering = false;
            state.isPlaying = true;
            setDockMode('active');
            applyVolumeNow();

            // Guard repeat-one inside playlists if YouTube auto-advanced at track end
            if (rec.ytListId && state.repeatMode === 'one' && !ytReplayingOne && ytPlayer.getPlaylistIndex) {
              try {
                const nowIdx = ytPlayer.getPlaylistIndex();
                const nearEnd = ytLastDurSec > 0 && (ytLastDurSec - ytLastCurSec) <= 3.0;
                const userSteppedRecently = (Date.now() - ytUserSteppedAt) < 3500;
                if (ytLockedPlaylistIndex >= 0 && nowIdx >= 0 && nowIdx !== ytLockedPlaylistIndex) {
                  if (nearEnd && !userSteppedRecently && ytPlayer.playVideoAt) {
                    ytReplayingOne = true;
                    ytPlayer.playVideoAt(ytLockedPlaylistIndex);
                    setTimeout(() => { ytReplayingOne = false; }, 1200);
                    return;
                  }
                  // User manually switched track inside the iframe — follow the user's pick
                  ytLockedPlaylistIndex = nowIdx;
                } else if (ytLockedPlaylistIndex === -1 && nowIdx >= 0) {
                  ytLockedPlaylistIndex = nowIdx;
                }
              } catch (_) {}
            } else if (rec.ytListId && ytPlayer.getPlaylistIndex) {
              try {
                const nowIdx = ytPlayer.getPlaylistIndex();
                if (nowIdx >= 0) ytLockedPlaylistIndex = nowIdx;
              } catch (_) {}
            }

            if (rec.ytListId) {
              applyPlaylistModes(rec);
            }
            syncTrackMetadata();
            startProgressPoll();
            onPlaybackUI();
          } else if (e.data === window.YT.PlayerState.BUFFERING) {
            state.streamBuffering = true;
            onPlaybackUI();
          } else if (e.data === window.YT.PlayerState.CUED) {
            syncTrackMetadata();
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
            handleVideoEnded(rec);
          }
        },
        onError: (e) => {
          const rec = getActiveRec();
          if (!rec || rec.type !== 'youtube') return;

          // Single retry on transient HTML5 player error (code 5)
          if (e.data === 5 && !ytHtml5RetryTried && ytPlayer && ytReady) {
            ytHtml5RetryTried = true;
            const retryId = rec.id;
            if (ytErrorSkipTimer) clearTimeout(ytErrorSkipTimer);
            ytErrorSkipTimer = setTimeout(() => {
              ytErrorSkipTimer = null;
              const cur = getActiveRec();
              if (!state.isPlaying || !cur || cur.id !== retryId) return;
              try {
                ytPlayer.playVideo();
              } catch (_) {}
            }, 600);
            return;
          }

          if (rec.ytListId && ytPlayer && ytReady && ytConsecutiveErrors < 5) {
            ytConsecutiveErrors++;
            const skipRecId = rec.id;
            onToast('Skipping unavailable track in playlist...');
            if (ytErrorSkipTimer) clearTimeout(ytErrorSkipTimer);
            ytErrorSkipTimer = setTimeout(() => {
              ytErrorSkipTimer = null;
              const cur = getActiveRec();
              if (!state.isPlaying || !cur || cur.id !== skipRecId) return;
              try {
                ytUserSteppedAt = Date.now();
                ytPlayer.nextVideo();
                scheduleMetaSync(450);
              } catch (_) {}
            }, 400);
            return;
          }

          clearTransientTimers();
          ytLoadedListId = '';
          ytLoadedVideoId = '';
          ytPlaylistAppliedListId = '';
          state.streamBuffering = false;
          state.isPlaying = false;
          onPlaybackUI();

          if (e.data === 101 || e.data === 150) {
            onToast('This track disables external playback. Try another link.');
          } else if (e.data === 153) {
            onToast('YouTube blocked embed referrer. Open via http://localhost or https://.');
          } else if (e.data === 100) {
            onToast('Video was removed or is private.');
          } else if (e.data === 2) {
            onToast('Invalid YouTube video or playlist ID.');
          } else {
            onToast('Video not found or unavailable to play.');
          }
        }
      }
    });
  }

  function removeApiScript() {
    if (ytApiScriptEl && ytApiScriptEl.parentNode) {
      ytApiScriptEl.parentNode.removeChild(ytApiScriptEl);
    }
    ytApiScriptEl = null;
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
    removeApiScript();
    const tag = document.createElement('script');
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.onerror = () => {
      ytApiLoading = false;
      removeApiScript();
      if (ytApiTimeout) {
        clearTimeout(ytApiTimeout);
        ytApiTimeout = null;
      }
      if (ytPendingRec) {
        ytPendingRec = null;
        state.streamBuffering = false;
        state.isPlaying = false;
        onPlaybackUI();
      }
      onToast('Failed to load YouTube API. Check network or ad blocker.');
    };
    ytApiScriptEl = tag;
    document.head.appendChild(tag);
    if (ytApiTimeout) clearTimeout(ytApiTimeout);
    ytApiTimeout = setTimeout(() => {
      ytApiTimeout = null;
      if (!ytReady) {
        ytApiLoading = false;
        removeApiScript();
        if (ytPendingRec && state.isPlaying) {
          ytPendingRec = null;
          state.streamBuffering = false;
          state.isPlaying = false;
          onPlaybackUI();
          onToast('YouTube connection timed out. Tap Play to retry.');
        }
      }
    }, 12000);
  }

  function loadAndPlay(rec) {
    setDockMode('active');
    if (ytStopTimer) {
      clearTimeout(ytStopTimer);
      ytStopTimer = null;
    }
    clearTransientTimers();
    ytStoppingInternal = false;
    ytReplayingOne = false;
    ytPlaylistFallbackTried = false;
    ytHtml5RetryTried = false;

    if (!ytPlayer || !ytReady) {
      ytPendingRec = rec;
      state.streamBuffering = true;
      onPlaybackUI();
      ensureApi();
      return;
    }

    ytPendingRec = null;
    state.streamBuffering = true;
    onPlaybackUI();
    try {
      applyVolumeNow();
      ytConsecutiveErrors = 0;

      const pState = ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
      const hasMedia =
        pState === window.YT.PlayerState.PAUSED ||
        pState === window.YT.PlayerState.CUED ||
        pState === window.YT.PlayerState.PLAYING ||
        pState === window.YT.PlayerState.ENDED;
      const sameSingle = Boolean(hasMedia && rec.ytVideoId && !rec.ytListId && ytLoadedVideoId === rec.ytVideoId && !ytLoadedListId);
      const samePlaylist = Boolean(hasMedia && rec.ytListId && ytLoadedListId === rec.ytListId);

      if (sameSingle || samePlaylist) {
        if (pState === window.YT.PlayerState.ENDED) {
          ytPlayer.seekTo(0, true);
        }
        if (rec.ytListId) applyPlaylistModes(rec);
        ytPlayer.playVideo();
      } else if (rec.ytListId) {
        ytLoadedListId = rec.ytListId;
        ytLoadedVideoId = '';
        ytLastMetaVideoId = '';
        ytLastMetaPlaylistIdx = -1;
        ytPlaylistAppliedListId = '';
        ytLastLoopApplied = null;
        ytLastShuffleApplied = null;
        ytLockedPlaylistIndex = rec.ytStartIndex || 0;
        ytLastCurSec = 0;
        ytLastDurSec = 0;
        ytPlayer.loadPlaylist({
          list: rec.ytListId,
          listType: 'playlist',
          index: rec.ytStartIndex || 0
        });
      } else if (rec.ytVideoId) {
        ytLoadedListId = '';
        ytLoadedVideoId = rec.ytVideoId;
        ytLastMetaVideoId = '';
        ytLastMetaPlaylistIdx = -1;
        ytPlaylistAppliedListId = '';
        ytLastLoopApplied = null;
        ytLastShuffleApplied = null;
        ytLockedPlaylistIndex = -1;
        ytLastCurSec = 0;
        ytLastDurSec = 0;
        ytPlayer.loadVideoById({
          videoId: rec.ytVideoId,
          startSeconds: rec.ytStartSeconds || 0
        });
      }
      startProgressPoll();
      armWatchdog(rec, 1);
    } catch (_) {
      clearTransientTimers();
      ytLoadedListId = '';
      ytLoadedVideoId = '';
      ytPlaylistAppliedListId = '';
      state.streamBuffering = false;
      state.isPlaying = false;
      onPlaybackUI();
      onToast('Unable to start this YouTube link.');
    }
  }

  function restartCurrent() {
    const rec = getActiveRec();
    if (!rec || rec.type !== 'youtube' || !ytPlayer || !ytReady) return false;
    try {
      ytLastCurSec = 0;
      ytPlayer.seekTo(0, true);
      ytPlayer.playVideo();
      return true;
    } catch (_) {
      return false;
    }
  }

  function retryIfPlaying() {
    const rec = getActiveRec();
    if (!rec || rec.type !== 'youtube' || !state.isPlaying) return;
    if (!ytReady) {
      ytPendingRec = rec;
      ensureApi();
      return;
    }
    try {
      const pState = ytPlayer && ytPlayer.getPlayerState ? ytPlayer.getPlayerState() : -1;
      if (pState !== window.YT.PlayerState.PLAYING) {
        loadAndPlay(rec);
      }
    } catch (_) {}
  }

  function syncVolume(effectiveVol, muted) {
    if (ytPlayer && ytReady) {
      try {
        ytPlayer.setVolume(Math.round(Math.max(0, Math.min(1, effectiveVol)) * 100));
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
        const target = Math.max(0, Math.min(dur, ratio * dur));
        ytLastCurSec = target;
        ytPlayer.seekTo(target, true);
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
        const target = Math.max(0, Math.min(dur, cur + deltaSec));
        ytLastCurSec = target;
        ytPlayer.seekTo(target, true);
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
    const rec = getActiveRec();
    if (!rec || !rec.ytListId || !ytPlayer || !ytReady) return false;
    try {
      const plist = ytPlayer.getPlaylist ? ytPlayer.getPlaylist() : null;
      if (Array.isArray(plist) && plist.length <= 1) return false;
      ytUserSteppedAt = Date.now();
      ytLastCurSec = 0;
      if (delta > 0) ytPlayer.nextVideo();
      else ytPlayer.previousVideo();
      scheduleMetaSync(400);
      return true;
    } catch (_) {
      return false;
    }
  }

  function setShuffle(enabled) {
    ytShuffleEnabled = Boolean(enabled);
    const rec = getActiveRec();
    if (rec && rec.ytListId && ytPlayer && ytReady) {
      try {
        ytPlayer.setShuffle(ytShuffleEnabled);
        ytLastShuffleApplied = ytShuffleEnabled;
      } catch (_) {}
    }
    return ytShuffleEnabled;
  }

  function syncRepeatMode() {
    const rec = getActiveRec();
    if (rec && rec.ytListId && ytPlayer && ytReady) {
      applyPlaylistModes(rec, { force: true });
    }
  }

  function toggleShuffle() {
    return setShuffle(!ytShuffleEnabled);
  }

  function isShuffleEnabled() {
    return ytShuffleEnabled;
  }

  return {
    ensureApi,
    loadAndPlay,
    stop,
    restartCurrent,
    retryIfPlaying,
    syncVolume,
    seekRatio,
    seekBySeconds,
    getProgressRatio,
    stepPlaylist,
    setShuffle,
    syncRepeatMode,
    toggleShuffle,
    isShuffleEnabled
  };
}
