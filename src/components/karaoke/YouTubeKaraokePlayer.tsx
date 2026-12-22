import React, { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { AlertTriangle, RefreshCw, Play, Pause } from 'lucide-react';

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady?: () => void;
    __ytApiPromise?: Promise<void>;
  }
}

export interface YouTubePlayerHandle {
  seekTo: (seconds: number, autoPlay?: boolean) => void;
  play: () => void;
  pause: () => void;
  togglePlay: () => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getPreciseCurrentTime: () => number;
}

interface YouTubeKaraokePlayerProps {
  videoId: string;
  alternativeVideoIds?: string[];
  playbackRate: number;
  onTimeUpdate: (currentTimeSec: number, isPlaying: boolean) => void;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onDurationReady?: (durationSec: number) => void;
  onVideoSwitched?: (newVideoId: string) => void;
  compact?: boolean;
  fitContainer?: boolean;
}

function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT && window.YT.Player) return Promise.resolve();
  if (window.__ytApiPromise) return window.__ytApiPromise;

  window.__ytApiPromise = new Promise<void>((resolve) => {
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prevReady) prevReady();
      resolve();
    };
    const existingScript = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      document.head.appendChild(tag);
    }
    // Safety poll in case YT already finished loading
    const check = setInterval(() => {
      if (window.YT && window.YT.Player) {
        clearInterval(check);
        resolve();
      }
    }, 150);
  });

  return window.__ytApiPromise;
}

export const YouTubeKaraokePlayer = forwardRef<YouTubePlayerHandle, YouTubeKaraokePlayerProps>(
  (
    {
      videoId,
      alternativeVideoIds = [],
      playbackRate,
      onTimeUpdate,
      onPlayStateChange,
      onDurationReady,
      onVideoSwitched,
      compact = false,
      fitContainer = false,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const playerRef = useRef<any>(null);
    const isPlayingRef = useRef(false);
    // High-precision clock interpolation refs (eliminates YouTube's ~250ms getCurrentTime stepping & prevents backwards jitter)
    const playbackRateRef = useRef<number>(playbackRate || 1);
    const anchorVideoTimeRef = useRef<number>(0);
    const anchorPerfNowRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() : Date.now());
    const lastRawYtTimeRef = useRef<number>(0);
    const lastEmittedSecRef = useRef<number>(0);

    const [activeVideoId, setActiveVideoId] = useState(videoId);
    const [altIndex, setAltIndex] = useState(0);
    const [embedError, setEmbedError] = useState<string | null>(null);
    const [isReady, setIsReady] = useState(false);
    const [isPlaying, setIsPlaying] = useState(false);

    const onTimeUpdateRef = useRef(onTimeUpdate);
    onTimeUpdateRef.current = onTimeUpdate;
    const onPlayStateChangeRef = useRef(onPlayStateChange);
    onPlayStateChangeRef.current = onPlayStateChange;
    const onDurationReadyRef = useRef(onDurationReady);
    onDurationReadyRef.current = onDurationReady;
    const onVideoSwitchedRef = useRef(onVideoSwitched);
    onVideoSwitchedRef.current = onVideoSwitched;
    const alternativeVideoIdsRef = useRef(alternativeVideoIds);
    alternativeVideoIdsRef.current = alternativeVideoIds;
    const triedVideoIdsRef = useRef<Set<string>>(new Set([videoId]));

    const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

    const setClockAnchor = (videoSec: number) => {
      const safeSec = Math.max(0, Number.isFinite(videoSec) ? videoSec : 0);
      anchorVideoTimeRef.current = safeSec;
      anchorPerfNowRef.current = nowMs();
      lastRawYtTimeRef.current = safeSec;
      lastEmittedSecRef.current = safeSec;
    };

    const computeInterpolatedTime = (): number => {
      const p = playerRef.current;
      let rawYt = anchorVideoTimeRef.current;
      if (p && typeof p.getCurrentTime === 'function') {
        try {
          const polled = Number(p.getCurrentTime());
          if (Number.isFinite(polled) && polled >= 0) {
            rawYt = polled;
          }
        } catch {}
      }

      if (!isPlayingRef.current) {
        // When paused, freeze immediately without advancing (only snap if user scrubbed YouTube slider while paused)
        if (Math.abs(rawYt - lastRawYtTimeRef.current) > 0.08) {
          setClockAnchor(rawYt);
          return rawYt;
        }
        return lastEmittedSecRef.current;
      }

      const tNow = nowMs();
      const rate = playbackRateRef.current || 1;
      const elapsedSec = Math.max(0, (tNow - anchorPerfNowRef.current) / 1000);
      const predicted = anchorVideoTimeRef.current + elapsedSec * rate;

      const ytTicked = Math.abs(rawYt - lastRawYtTimeRef.current) > 0.001;
      const drift = rawYt - predicted;

      if (Math.abs(drift) > 0.45) {
        // Explicit seek, stall, or buffer jump -> snap cleanly to YouTube truth
        anchorVideoTimeRef.current = rawYt;
        anchorPerfNowRef.current = tNow;
        lastRawYtTimeRef.current = rawYt;
        lastEmittedSecRef.current = rawYt;
        return rawYt;
      }

      if (ytTicked) {
        // Gently absorb drift forward while enforcing strict monotonicity (NEVER moves backwards on YT ticks!)
        const blended = Math.max(lastEmittedSecRef.current, Math.max(0, predicted + drift * 0.25));
        anchorVideoTimeRef.current = blended;
        anchorPerfNowRef.current = tNow;
        lastRawYtTimeRef.current = rawYt;
        lastEmittedSecRef.current = blended;
        return blended;
      }

      // Smooth forward extrapolation between YT ticks, capped to 0.45s ahead in case video silently buffers
      const clamped = Math.min(predicted, rawYt + 0.45 * Math.max(1, rate));
      const monotonic = Math.max(lastEmittedSecRef.current, Math.max(0, clamped));
      lastEmittedSecRef.current = monotonic;
      return monotonic;
    };

    useEffect(() => {
      triedVideoIdsRef.current = new Set([videoId]);
      setActiveVideoId(videoId);
      setAltIndex(0);
      setEmbedError(null);
      setClockAnchor(0);
    }, [videoId]);

    useImperativeHandle(ref, () => ({
      seekTo(seconds: number, autoPlay = true) {
        const p = playerRef.current;
        if (!p || typeof p.seekTo !== 'function') return;
        const safeSec = Math.max(0, seconds);
        setClockAnchor(safeSec);
        p.seekTo(safeSec, true);
        if (autoPlay && typeof p.playVideo === 'function') {
          p.playVideo();
        }
        onTimeUpdateRef.current(safeSec, autoPlay || isPlayingRef.current);
      },
      play() {
        playerRef.current?.playVideo?.();
      },
      pause() {
        playerRef.current?.pauseVideo?.();
      },
      togglePlay() {
        if (isPlayingRef.current) {
          playerRef.current?.pauseVideo?.();
        } else {
          playerRef.current?.playVideo?.();
        }
      },
      setPlaybackRate(rate: number) {
        const currentInterpolated = computeInterpolatedTime();
        playbackRateRef.current = rate || 1;
        anchorVideoTimeRef.current = currentInterpolated;
        anchorPerfNowRef.current = nowMs();
        try {
          playerRef.current?.setPlaybackRate?.(rate);
        } catch {}
      },
      getCurrentTime() {
        try {
          return Number(playerRef.current?.getCurrentTime?.()) || 0;
        } catch {
          return 0;
        }
      },
      getPreciseCurrentTime() {
        return computeInterpolatedTime();
      },
    }));

    useEffect(() => {
      let cancelled = false;
      setIsReady(false);
      setEmbedError(null);
      setClockAnchor(0);

      loadYouTubeIframeApi().then(() => {
        if (cancelled || !containerRef.current) return;

        // Destroy previous player cleanly
        if (playerRef.current) {
          try {
            playerRef.current.destroy();
          } catch {}
          playerRef.current = null;
        }

        // Create a dedicated mount node inside containerRef so React DOM never conflicts with YT's iframe replacement
        containerRef.current.innerHTML = '';
        const mountEl = document.createElement('div');
        mountEl.className = 'w-full h-full';
        containerRef.current.appendChild(mountEl);

        playerRef.current = new window.YT.Player(mountEl, {
          videoId: activeVideoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            enablejsapi: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (e: any) => {
              if (cancelled) return;
              setIsReady(true);
              try {
                e.target.setPlaybackRate(playbackRateRef.current);
                const dur = Number(e.target.getDuration?.()) || 0;
                if (dur > 0) onDurationReadyRef.current?.(dur);
              } catch {}
            },
            onStateChange: (e: any) => {
              if (cancelled) return;
              const playing = e.data === window.YT?.PlayerState?.PLAYING;
              isPlayingRef.current = playing;
              setIsPlaying(playing);
              onPlayStateChangeRef.current?.(playing);
              try {
                const t = Number(e.target.getCurrentTime?.()) || 0;
                // Avoid tiny backward snap when pausing right between YT ticks
                const safeT =
                  !playing && Math.abs(t - lastEmittedSecRef.current) < 0.25
                    ? lastEmittedSecRef.current
                    : t;
                setClockAnchor(safeT);
                onTimeUpdateRef.current(safeT, playing);
              } catch {}
            },
            onPlaybackRateChange: (e: any) => {
              if (cancelled) return;
              const newRate = Number(e?.data);
              if (Number.isFinite(newRate) && newRate > 0) {
                const cur = computeInterpolatedTime();
                playbackRateRef.current = newRate;
                anchorVideoTimeRef.current = cur;
                anchorPerfNowRef.current = nowMs();
              }
            },
            onError: (e: any) => {
              if (cancelled) return;
              const code = Number(e?.data);
              triedVideoIdsRef.current.add(activeVideoId);

              // Auto-switch silently to next untried backup video on embed/unavailable error (101/150/100/2/5)
              const nextIdx = alternativeVideoIdsRef.current.findIndex(
                (id) => id && !triedVideoIdsRef.current.has(id)
              );
              if (nextIdx !== -1) {
                const nextId = alternativeVideoIdsRef.current[nextIdx];
                triedVideoIdsRef.current.add(nextId);
                setAltIndex(nextIdx + 1);
                setEmbedError(null);
                setActiveVideoId(nextId);
                onVideoSwitchedRef.current?.(nextId);
                return;
              }

              // All backups exhausted -> show recovery UI
              if (code === 101 || code === 150 || code === 100 || code === 2) {
                setEmbedError('วิดีโอต้นฉบับนี้ปิดการเล่นแบบฝัง (Embed) บน YouTube');
              } else {
                setEmbedError('ไม่สามารถโหลดวิดีโอนี้ได้ชั่วคราว');
              }
            },
          },
        });
      });

      return () => {
        cancelled = true;
        if (playerRef.current) {
          try {
            playerRef.current.destroy();
          } catch {}
          playerRef.current = null;
        }
      };
    }, [activeVideoId]);

    // Update playback speed seamlessly without reloading video and re-anchor clock cleanly
    useEffect(() => {
      const cur = computeInterpolatedTime();
      playbackRateRef.current = playbackRate || 1;
      anchorVideoTimeRef.current = cur;
      anchorPerfNowRef.current = nowMs();

      if (isReady && playerRef.current?.setPlaybackRate) {
        try {
          playerRef.current.setPlaybackRate(playbackRate);
        } catch {}
      }
    }, [playbackRate, isReady]);

    // High-precision 60fps requestAnimationFrame interpolation loop for silky karaoke word sweep
    useEffect(() => {
      let rafId = 0;
      let lastEmitMs = 0;

      const tick = (frameMs: number) => {
        if (isPlayingRef.current && playerRef.current) {
          // Emit at ~45-60fps (every >=16ms) for smooth CSS gradient sweep without excessive React churn
          if (frameMs - lastEmitMs >= 16) {
            lastEmitMs = frameMs;
            const preciseSec = computeInterpolatedTime();
            onTimeUpdateRef.current(preciseSec, true);
          }
        }
        rafId = window.requestAnimationFrame(tick);
      };

      rafId = window.requestAnimationFrame(tick);
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }, []);

    const handleSwitchBackupVideo = () => {
      if (altIndex < alternativeVideoIds.length) {
        const nextId = alternativeVideoIds[altIndex];
        setAltIndex((i) => i + 1);
        setEmbedError(null);
        setActiveVideoId(nextId);
        onVideoSwitched?.(nextId);
      }
    };

    const hasBackup = altIndex < alternativeVideoIds.length;

    return (
      <div
        className={`relative aspect-video shrink-0 overflow-hidden bg-slate-900 border border-slate-200 shadow-sm ${
          fitContainer ? 'w-[min(100cqw,calc(100cqh*16/9))]' : 'w-full'
        } ${compact ? 'rounded-xl' : 'rounded-2xl'}`}
      >
        <div ref={containerRef} className="w-full h-full" />

        {/* Embed-disabled auto-recovery overlay */}
        {embedError && (
          <div className="absolute inset-0 z-20 bg-white/95 backdrop-blur-xs flex flex-col items-center justify-center p-5 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center">
              <AlertTriangle size={24} />
            </div>
            <div className="space-y-1 max-w-xs">
              <p className="text-sm font-bold text-slate-900">{embedError}</p>
              <p className="text-xs text-slate-500">
                ไม่ต้องกังวลครับ ระบบเตรียมคลิปสำรองของเพลงเดียวกันไว้ให้แล้ว
              </p>
            </div>
            {hasBackup ? (
              <button
                type="button"
                onClick={handleSwitchBackupVideo}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition-all"
              >
                <RefreshCw size={14} />
                <span>สลับวิดีโอสำรองอัตโนมัติ</span>
              </button>
            ) : (
              <p className="text-xs text-rose-600 font-medium">
                กรุณากลับไปค้นหาคลิปเวอร์ชัน Lyric Video อื่นของเพลงนี้แทนครับ
              </p>
            )}
          </div>
        )}

        {/* Quick Play/Pause pill indicator on bottom corner when ready (optional unobtrusive status) */}
        {isReady && !embedError && (
          <button
            type="button"
            onClick={() => (isPlaying ? playerRef.current?.pauseVideo?.() : playerRef.current?.playVideo?.())}
            className="sr-only"
            aria-label={isPlaying ? 'หยุดเพลง' : 'เล่นเพลง'}
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          </button>
        )}
      </div>
    );
  }
);

YouTubeKaraokePlayer.displayName = 'YouTubeKaraokePlayer';
export default YouTubeKaraokePlayer;
