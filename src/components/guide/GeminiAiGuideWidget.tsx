import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Crown,
  Eye,
  EyeOff,
  Key,
  Laptop,
  Lock,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  Smartphone,
  Sparkles,
  Tablet,
  Video,
  VideoOff,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import {
  acquireLiveSessionLock,
  releaseLiveSessionLock,
  forceStopActiveLiveSession,
  subscribeLiveSessionLock,
  type ActiveLiveSessionInfo,
} from '../../utils/liveSessionLock';
import { auth } from '../../firebase';
import { UserProfile } from '../LoginArea';
import {
  UserSubscriptionState,
  TIER_CONFIGS,
  isAdminEmail,
  isSuperAdminEmail,
} from '../../types/subscription';
import { getTotalCredits } from '../../services/subscriptionService';
import {
  getStoredByokKey,
  getByokCallRates,
  formatByokCallRateShort,
} from '../../services/byokService';
import {
  GuideDeviceClass,
  detectActualDeviceClass,
  isDeviceModeAllowed,
  scanVisibleControls,
  executeGuideToolAction,
  getTabLabelTh,
  captureTabletDomSnapshotBase64,
} from '../../utils/aiGuideCommandBus';

export interface GeminiAiGuideWidgetProps {
  currentUser: UserProfile | null;
  subscription: UserSubscriptionState | null;
  hasByok: boolean;
  activeTab: string;
  activeLang: 'EN' | 'CN' | 'TH';
  dueWordbookCount: number;
  openModals: string[];
  onRequestLogin: () => void;
  onOpenSubscription: (tab?: 'tiers' | 'lifetime' | 'credits') => void;
  onOpenByok: () => void;
  onSubscriptionUpdated: (next: UserSubscriptionState) => void;
  onNavigateTab: (tabId: string) => { ok: boolean; message: string };
  onSwitchLanguage: (lang: 'EN' | 'CN') => { ok: boolean; message: string };
  onOpenModal: (modal: string) => { ok: boolean; message: string };
}

const PAID_OR_TRIAL_TIERS = new Set([
  'TESTING',
  'STARTER',
  'BASIC',
  'PLUS',
  'PREMIUM',
  'PRO',
  'ULTRA',
]);

function GeminiStarIcon({ size = 15, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M12 2C12.7 7.1 16.9 11.3 22 12C16.9 12.7 12.7 16.9 12 22C11.3 16.9 7.1 12.7 2 12C7.1 11.3 11.3 7.1 12 2Z"
        fill="currentColor"
      />
    </svg>
  );
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

function downsampleTo16kPcm(float32: Float32Array, inputSampleRate: number): Int16Array {
  if (inputSampleRate === 16000) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / 16000;
  const newLength = Math.max(1, Math.round(float32.length / ratio));
  const out = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < newLength) {
    const nextOffsetBuffer = Math.min(float32.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += float32[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    out[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function GeminiAiGuideWidget(props: GeminiAiGuideWidgetProps) {
  const {
    currentUser,
    subscription,
    hasByok,
    activeTab,
    activeLang,
    dueWordbookCount,
    openModals,
    onRequestLogin,
    onOpenSubscription,
    onOpenByok,
    onSubscriptionUpdated,
    onNavigateTab,
    onSwitchLanguage,
    onOpenModal,
  } = props;

  const [showSetupModal, setShowSetupModal] = useState(false);
  const [detectedDevice, setDetectedDevice] = useState(() => detectActualDeviceClass());
  const [selectedDevice, setSelectedDevice] = useState<GuideDeviceClass>(
    () => detectActualDeviceClass().actualClass
  );
  const [useByokMode, setUseByokMode] = useState<boolean>(false);

  // Live session state
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected'>('idle');
  const [activeDeviceMode, setActiveDeviceMode] = useState<GuideDeviceClass>('desktop');
  const [isMuted, setIsMuted] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [screenVisionActive, setScreenVisionActive] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [liveConflict, setLiveConflict] = useState<ActiveLiveSessionInfo | null>(null);
  const [billingLabel, setBillingLabel] = useState('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [aiStatusText, setAiStatusText] = useState('');
  const [lastActionToast, setLastActionToast] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [textCommand, setTextCommand] = useState('');

  // Mutable refs for real-time audio/WS closures
  const wsRef = useRef<WebSocket | null>(null);
  const isMutedRef = useRef(false);
  const screenVisionRef = useRef(false);
  const cameraActiveRef = useRef(false);
  const activeDeviceModeRef = useRef<GuideDeviceClass>('desktop');
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextPlaybackTimeRef = useRef<number>(0);
  const activeOutputSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoElRef = useRef<HTMLVideoElement | null>(null);
  const screenIntervalRef = useRef<number | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraVideoElRef = useRef<HTMLVideoElement | null>(null);
  const cameraPreviewRef = useRef<HTMLVideoElement | null>(null);
  const cameraIntervalRef = useRef<number | null>(null);
  const cleanupSessionRef = useRef<((preserveError?: boolean) => void) | null>(null);
  const actionToastTimerRef = useRef<number | null>(null);

  // Latest props ref so WS tool handlers never hold stale closures
  const latestHandlersRef = useRef({
    activeTab,
    activeLang,
    onNavigateTab,
    onSwitchLanguage,
    onOpenModal,
  });
  latestHandlersRef.current = {
    activeTab,
    activeLang,
    onNavigateTab,
    onSwitchLanguage,
    onOpenModal,
  };

  const isAdmin = isAdminEmail(currentUser?.email);
  const isRegularAdmin = isAdmin && !isSuperAdminEmail(currentUser?.email);
  const hasLifetimeAllPages = Boolean(subscription?.lifetimeAllPages);
  const hasLifetimeByok = Boolean(subscription?.lifetimeByokUnlimited);
  const tier = subscription?.tier || 'FREE';
  const hasGuideEntitlement =
    isAdmin || PAID_OR_TRIAL_TIERS.has(tier) || hasLifetimeAllPages;

  const byokRates = useMemo(
    () => getByokCallRates(tier, isRegularAdmin, hasLifetimeByok),
    [tier, isRegularAdmin, hasLifetimeByok]
  );

  const totalCredits = subscription ? getTotalCredits(subscription) : 0;
  const deviceChoiceValid = isDeviceModeAllowed(detectedDevice.actualClass, selectedDevice);
  const isAuthorizedDowngrade =
    detectedDevice.actualClass === 'desktop' && selectedDevice !== 'desktop';

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    screenVisionRef.current = screenVisionActive;
  }, [screenVisionActive]);

  useEffect(() => {
    cameraActiveRef.current = cameraActive;
  }, [cameraActive]);

  useEffect(() => {
    return subscribeLiveSessionLock((session) => {
      if (session && session.owner !== 'gemini_guide') {
        setLiveConflict(session);
      } else {
        setLiveConflict(null);
      }
    });
  }, []);

  // Bind live camera preview element whenever drawer expands while camera is active
  useEffect(() => {
    if (cameraActive && isExpanded && cameraPreviewRef.current && cameraStreamRef.current) {
      cameraPreviewRef.current.srcObject = cameraStreamRef.current;
      void cameraPreviewRef.current.play().catch(() => {});
    }
  }, [cameraActive, isExpanded]);

  // Call duration timer
  useEffect(() => {
    if (status !== 'connected') {
      setElapsedSec(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [status]);

  const showToast = useCallback((msg: string) => {
    setLastActionToast(msg);
    if (actionToastTimerRef.current) window.clearTimeout(actionToastTimerRef.current);
    actionToastTimerRef.current = window.setTimeout(() => {
      setLastActionToast(null);
    }, 3600);
  }, []);

  const buildCurrentAppContext = useCallback(() => {
    return {
      activeTab,
      activeTabLabel: getTabLabelTh(activeTab),
      activeLang,
      openModals,
      visibleControls: scanVisibleControls().slice(0, 28),
      userSummary: {
        displayName: currentUser?.name,
        tierName: TIER_CONFIGS[tier]?.name || tier,
        totalCredits,
        hasByok,
        dueWordbookCount,
      },
    };
  }, [activeTab, activeLang, openModals, currentUser?.name, tier, totalCredits, hasByok, dueWordbookCount]);

  // Push live app_context updates whenever user switches pages/languages/modals
  useEffect(() => {
    if (status !== 'connected' || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'app_context',
            context: buildCurrentAppContext(),
          })
        );
      }
    }, 280);
    return () => window.clearTimeout(timer);
  }, [status, activeTab, activeLang, openModals, buildCurrentAppContext]);

  const stopScreenVisionCapture = useCallback((notifyServer: boolean) => {
    if (screenIntervalRef.current) {
      window.clearInterval(screenIntervalRef.current);
      screenIntervalRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (screenVideoElRef.current) {
      screenVideoElRef.current.srcObject = null;
      screenVideoElRef.current = null;
    }
    setScreenVisionActive(false);
    screenVisionRef.current = false;

    if (
      notifyServer &&
      !cameraActiveRef.current &&
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(JSON.stringify({ type: 'screen_vision_toggle', enabled: false }));
    }
  }, []);

  const stopCameraCapture = useCallback((notifyServer: boolean) => {
    if (cameraIntervalRef.current) {
      window.clearInterval(cameraIntervalRef.current);
      cameraIntervalRef.current = null;
    }
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => t.stop());
      cameraStreamRef.current = null;
    }
    if (cameraVideoElRef.current) {
      cameraVideoElRef.current.srcObject = null;
      cameraVideoElRef.current = null;
    }
    if (cameraPreviewRef.current) {
      cameraPreviewRef.current.srcObject = null;
    }
    setCameraActive(false);
    cameraActiveRef.current = false;

    if (
      notifyServer &&
      !screenVisionRef.current &&
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN
    ) {
      wsRef.current.send(JSON.stringify({ type: 'screen_vision_toggle', enabled: false }));
    }
  }, []);

  const flushPlaybackQueue = useCallback(() => {
    activeOutputSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {}
    });
    activeOutputSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextPlaybackTimeRef.current = outputAudioCtxRef.current.currentTime;
    }
  }, []);

  const playPcm24kChunk = useCallback((base64Data: string) => {
    try {
      let ctx = outputAudioCtxRef.current;
      if (!ctx) {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        ctx = new AudioCtx({ sampleRate: 24000 });
        outputAudioCtxRef.current = ctx;
      }
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      const int16 = base64ToInt16Array(base64Data);
      if (int16.length === 0) return;

      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) {
        float32[i] = int16[i] / 32768;
      }

      const audioBuffer = ctx.createBuffer(1, float32.length, 24000);
      audioBuffer.getChannelData(0).set(float32);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startTime = Math.max(now + 0.015, nextPlaybackTimeRef.current);
      source.start(startTime);
      nextPlaybackTimeRef.current = startTime + audioBuffer.duration;

      activeOutputSourcesRef.current.add(source);
      source.onended = () => {
        activeOutputSourcesRef.current.delete(source);
      };
    } catch {
      // Ignore single malformed frame
    }
  }, []);

  const cleanupSession = useCallback(
    (preserveError?: boolean) => {
      stopScreenVisionCapture(false);
      stopCameraCapture(false);
      flushPlaybackQueue();

      if (processorRef.current) {
        try {
          processorRef.current.disconnect();
        } catch {}
        processorRef.current = null;
      }
      if (inputAudioCtxRef.current) {
        try {
          void inputAudioCtxRef.current.close();
        } catch {}
        inputAudioCtxRef.current = null;
      }
      if (outputAudioCtxRef.current) {
        try {
          void outputAudioCtxRef.current.close();
        } catch {}
        outputAudioCtxRef.current = null;
      }
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {}
        wsRef.current = null;
      }

      releaseLiveSessionLock('gemini_guide');
      setStatus('idle');
      setIsMuted(false);
      setAiStatusText('');
      if (!preserveError) setErrorBanner(null);
    },
    [flushPlaybackQueue, stopScreenVisionCapture, stopCameraCapture]
  );

  cleanupSessionRef.current = cleanupSession;

  // Ensure full cleanup on unmount
  useEffect(() => {
    return () => {
      cleanupSession();
      if (actionToastTimerRef.current) window.clearTimeout(actionToastTimerRef.current);
    };
  }, [cleanupSession]);

  const handleToggleCamera = useCallback(async () => {
    if (status !== 'connected') return;
    if (cameraActiveRef.current) {
      stopCameraCapture(true);
      showToast('ปิดกล้องแล้ว');
      return;
    }

    setErrorBanner(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorBanner('เบราว์เซอร์นี้ไม่รองรับการเปิดกล้อง');
      return;
    }

    try {
      // Mutually exclusive with Screen Vision so video frames never collide
      if (screenVisionRef.current) {
        stopScreenVisionCapture(false);
      }

      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      cameraStreamRef.current = camStream;

      const videoEl = document.createElement('video');
      videoEl.srcObject = camStream;
      videoEl.muted = true;
      videoEl.playsInline = true;
      await videoEl.play();
      cameraVideoElRef.current = videoEl;

      const track = camStream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          stopCameraCapture(true);
          showToast('ปิดกล้องแล้ว');
        };
      }

      setCameraActive(true);
      cameraActiveRef.current = true;
      wsRef.current?.send(JSON.stringify({ type: 'screen_vision_toggle', enabled: true }));

      const canvas = document.createElement('canvas');
      cameraIntervalRef.current = window.setInterval(() => {
        if (
          !cameraActiveRef.current ||
          !wsRef.current ||
          wsRef.current.readyState !== WebSocket.OPEN ||
          !cameraVideoElRef.current ||
          cameraVideoElRef.current.videoWidth === 0
        ) {
          return;
        }
        const vw = cameraVideoElRef.current.videoWidth;
        const vh = cameraVideoElRef.current.videoHeight;
        const maxW = 640;
        const scale = vw > maxW ? maxW / vw : 1;
        canvas.width = Math.round(vw * scale);
        canvas.height = Math.round(vh * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(cameraVideoElRef.current, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
        const base64 = dataUrl.split(',')[1];
        if (base64) {
          wsRef.current.send(JSON.stringify({ type: 'video', data: base64 }));
        }
      }, 1200);

      showToast('เปิดกล้องให้ AI ช่วยดูแล้ว (≤ 1 FPS)');
    } catch (err: any) {
      setErrorBanner(
        err?.name === 'NotAllowedError'
          ? 'กรุณาอนุญาตการใช้กล้องในเบราว์เซอร์เพื่อเปิดกล้องให้ AI ดูครับ'
          : 'ไม่สามารถเปิดกล้องได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ'
      );
    }
  }, [status, stopCameraCapture, stopScreenVisionCapture, showToast]);

  const handleToggleScreenVision = useCallback(async () => {
    if (status !== 'connected' || activeDeviceModeRef.current === 'mobile') return;
    if (screenVisionRef.current) {
      stopScreenVisionCapture(true);
      showToast('ปิดการส่งภาพหน้าจอให้ AI แล้ว');
      return;
    }

    setErrorBanner(null);
    // Stop camera if active so visual source is clean
    if (cameraActiveRef.current) {
      stopCameraCapture(false);
    }
    const mode = activeDeviceModeRef.current;

    if (mode === 'desktop') {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setErrorBanner('เบราว์เซอร์นี้ไม่รองรับการแชร์หน้าจอ (getDisplayMedia)');
        return;
      }
      try {
        const displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 1, max: 2 } },
          audio: false,
        });
        screenStreamRef.current = displayStream;

        const videoEl = document.createElement('video');
        videoEl.srcObject = displayStream;
        videoEl.muted = true;
        videoEl.playsInline = true;
        await videoEl.play();
        screenVideoElRef.current = videoEl;

        const track = displayStream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            stopScreenVisionCapture(true);
            showToast('หยุดแชร์หน้าจอแล้ว');
          };
        }

        setScreenVisionActive(true);
        screenVisionRef.current = true;
        wsRef.current?.send(JSON.stringify({ type: 'screen_vision_toggle', enabled: true }));

        const canvas = document.createElement('canvas');
        screenIntervalRef.current = window.setInterval(() => {
          if (
            !screenVisionRef.current ||
            !wsRef.current ||
            wsRef.current.readyState !== WebSocket.OPEN ||
            !screenVideoElRef.current ||
            screenVideoElRef.current.videoWidth === 0
          ) {
            return;
          }
          const vw = screenVideoElRef.current.videoWidth;
          const vh = screenVideoElRef.current.videoHeight;
          const maxW = 960;
          const scale = vw > maxW ? maxW / vw : 1;
          canvas.width = Math.round(vw * scale);
          canvas.height = Math.round(vh * scale);
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(screenVideoElRef.current, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
          const base64 = dataUrl.split(',')[1];
          if (base64) {
            wsRef.current.send(JSON.stringify({ type: 'video', data: base64 }));
          }
        }, 1200);

        showToast('เปิดให้ AI ดูหน้าจอสดแล้ว (≤ 1 FPS)');
      } catch {
        setErrorBanner('ยกเลิกการแชร์หน้าจอ หรือไม่ได้รับอนุญาตจากเบราว์เซอร์');
      }
      return;
    }

    // Tablet mode: CORS-safe DOM viewport snapshot every 2.5s
    setScreenVisionActive(true);
    screenVisionRef.current = true;
    wsRef.current?.send(JSON.stringify({ type: 'screen_vision_toggle', enabled: true }));

    const sendTabletFrame = () => {
      if (!screenVisionRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        return;
      }
      const b64 = captureTabletDomSnapshotBase64(
        latestHandlersRef.current.activeTab,
        latestHandlersRef.current.activeLang
      );
      if (b64) {
        wsRef.current.send(JSON.stringify({ type: 'video', data: b64 }));
      }
    };
    sendTabletFrame();
    screenIntervalRef.current = window.setInterval(sendTabletFrame, 2500);
    showToast('เปิดโหมดส่งภาพสรุปหน้าจอ (Tablet Snapshot) แล้ว');
  }, [status, stopScreenVisionCapture, stopCameraCapture, showToast]);

  const startGuideSession = async (forceSwitch = false) => {
    if (!currentUser || !auth.currentUser) {
      onRequestLogin();
      return;
    }

    if (forceSwitch) {
      forceStopActiveLiveSession();
    }

    const freshDetect = detectActualDeviceClass();
    setDetectedDevice(freshDetect);
    if (!isDeviceModeAllowed(freshDetect.actualClass, selectedDevice)) {
      setErrorBanner(
        'โหมดอุปกรณ์ที่เลือกไม่ตรงกับอุปกรณ์จริงที่ระบบตรวจพบ กรุณาเลือกให้ตรงตามอุปกรณ์จริงครับ'
      );
      return;
    }

    const storedByok = useByokMode ? getStoredByokKey() : null;
    if (useByokMode && (!storedByok || storedByok.trim().length <= 15)) {
      setErrorBanner('ไม่พบคีย์ BYOK ในเบราว์เซอร์นี้ กรุณาเชื่อมคีย์ก่อนหรือสลับใช้เครดิตในแอปครับ');
      return;
    }

    // Enforce global single-active Gemini Live lock
    const lock = acquireLiveSessionLock('gemini_guide', () => {
      cleanupSessionRef.current?.();
    });
    if (!lock.ok) {
      setErrorBanner(
        `ไม่สามารถเปิด Gemini AI Guide พร้อมกับ "${lock.active.labelTh}" ได้ กรุณาวางสายที่ค้างอยู่ก่อนครับ`
      );
      return;
    }

    setErrorBanner(null);
    setStatus('connecting');
    setActiveDeviceMode(selectedDevice);
    activeDeviceModeRef.current = selectedDevice;
    setShowSetupModal(false);
    setIsExpanded(selectedDevice !== 'mobile');

    try {
      // 1. Request Microphone upfront
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = micStream;

      // 2. Get fresh Firebase ID token
      const idToken = await auth.currentUser.getIdToken();

      // 3. Connect WebSocket to /live-guide
      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${window.location.host}/live-guide`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'auth',
            idToken,
            ...(storedByok ? { byokKey: storedByok.trim() } : {}),
            deviceMode: selectedDevice,
            actualDeviceClass: freshDetect.actualClass,
            screenVisionEnabled: false,
            appContext: buildCurrentAppContext(),
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);

          if (msg.type === 'ready') {
            setStatus('connected');
            setBillingLabel(msg.billingLabel || '');
            setAiStatusText('กำลังฟังคำสั่งของคุณ...');

            // Start 16kHz PCM microphone capture
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            const inCtx = new AudioCtx();
            inputAudioCtxRef.current = inCtx;
            const source = inCtx.createMediaStreamSource(micStream);
            const processor = inCtx.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (ev) => {
              if (isMutedRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
                return;
              }
              const input = ev.inputBuffer.getChannelData(0);
              const pcm16 = downsampleTo16kPcm(input, inCtx.sampleRate);
              const b64 = arrayBufferToBase64(pcm16.buffer as ArrayBuffer);
              wsRef.current.send(JSON.stringify({ type: 'audio', data: b64 }));
            };

            source.connect(processor);
            processor.connect(inCtx.destination);
            return;
          }

          if (msg.type === 'audio' && typeof msg.data === 'string') {
            playPcm24kChunk(msg.data);
            return;
          }

          if (msg.type === 'interrupted') {
            flushPlaybackQueue();
            return;
          }

          if (msg.type === 'output_transcript' && typeof msg.text === 'string') {
            setAiStatusText((prev) => {
              const combined = `${prev === 'กำลังฟังคำสั่งของคุณ...' ? '' : prev}${msg.text}`;
              return combined.slice(-180);
            });
            return;
          }

          if (msg.type === 'input_transcript' && typeof msg.text === 'string') {
            setAiStatusText(`คุณ: ${msg.text.slice(-120)}`);
            return;
          }

          if (msg.type === 'screen_vision_state') {
            if (!cameraActiveRef.current) {
              setScreenVisionActive(Boolean(msg.enabled));
            }
            if (msg.billingLabel) setBillingLabel(msg.billingLabel);
            return;
          }

          if (msg.type === 'subscription_update' && msg.subscription) {
            onSubscriptionUpdated(msg.subscription);
            return;
          }

          if (msg.type === 'tool_call' && typeof msg.id === 'string' && typeof msg.name === 'string') {
            const h = latestHandlersRef.current;
            const result = executeGuideToolAction(msg.name, msg.args || {}, {
              activeTab: h.activeTab,
              activeLang: h.activeLang,
              navigateToTab: h.onNavigateTab,
              switchLanguage: h.onSwitchLanguage,
              openModal: h.onOpenModal,
              onActionExecuted: showToast,
            });
            wsRef.current?.send(
              JSON.stringify({
                type: 'tool_result',
                id: msg.id,
                name: msg.name,
                result,
              })
            );
            return;
          }

          if (msg.type === 'upgrade_required') {
            setErrorBanner(msg.message || 'แพ็กเกจปัจจุบันยังไม่รองรับ Gemini AI Guide');
            cleanupSession(true);
            setShowSetupModal(true);
            return;
          }

          if (msg.type === 'insufficient_credits') {
            if (msg.subscription) onSubscriptionUpdated(msg.subscription);
            setErrorBanner(msg.message || 'เครดิตไม่เพียงพอสำหรับใช้งานต่อ');
            cleanupSession(true);
            return;
          }

          if (msg.type === 'device_mismatch' || msg.type === 'error') {
            setErrorBanner(msg.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อ Gemini AI Guide');
            cleanupSession(true);
            return;
          }

          if (msg.type === 'session_closed') {
            cleanupSession();
          }
        } catch {
          // Ignore invalid JSON frame
        }
      };

      ws.onerror = () => {
        setErrorBanner('การเชื่อมต่อเสียงขัดข้อง กรุณาลองเริ่มใหม่อีกครั้งครับ');
        cleanupSession(true);
      };

      ws.onclose = () => {
        cleanupSession(true);
      };
    } catch (err: any) {
      const msg =
        err?.name === 'NotAllowedError'
          ? 'กรุณาอนุญาตการใช้ไมโครโฟนในเบราว์เซอร์เพื่อคุยกับ Gemini AI Guide ครับ'
          : 'ไม่สามารถเริ่มไมโครโฟนหรือเชื่อมต่อผู้ช่วยได้ กรุณาลองใหม่อีกครั้งครับ';
      setErrorBanner(msg);
      cleanupSession(true);
    }
  };

  const handleSendTextCommand = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textCommand.trim();
    if (!trimmed || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
    setAiStatusText(`คุณ: ${trimmed}`);
    setTextCommand('');
  };

  const handleOpenTrigger = () => {
    if (!currentUser) {
      onRequestLogin();
      return;
    }
    if (status !== 'idle') {
      setIsExpanded((v) => !v);
      return;
    }
    const fresh = detectActualDeviceClass();
    setDetectedDevice(fresh);
    setSelectedDevice(fresh.actualClass);
    setUseByokMode(Boolean(hasByok));
    setErrorBanner(null);
    setShowSetupModal(true);
  };

  return (
    <>
      {/* Top-Bar Gemini AI Guide Trigger Button */}
      <button
        id="btn-gemini-ai-guide"
        data-ai-guide-ui="true"
        type="button"
        onClick={handleOpenTrigger}
        className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap shrink-0 border ${
          status === 'connected'
            ? 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-500 shadow-sm'
            : status === 'connecting'
            ? 'bg-indigo-100 text-indigo-700 border-indigo-200'
            : 'bg-white hover:bg-indigo-50 text-indigo-700 border-indigo-200 shadow-xs'
        }`}
        title="Gemini AI Guide — ผู้ช่วยเสียงอัจฉริยะ สั่งงานแอปด้วยเสียงและดูหน้าจอช่วยแนะนำ"
      >
        <GeminiStarIcon
          size={15}
          className={status === 'connected' ? 'text-sky-200' : 'text-indigo-600'}
        />
        <span className="hidden sm:inline">
          {status === 'connected'
            ? `Gemini Guide · ${formatDuration(elapsedSec)}`
            : status === 'connecting'
            ? 'กำลังเชื่อม Gemini...'
            : 'Gemini Guide'}
        </span>
        <span className="sm:hidden">
          {status === 'connected' ? formatDuration(elapsedSec) : 'Gemini'}
        </span>
        {!hasGuideEntitlement && currentUser && status === 'idle' && (
          <Lock size={11} className="text-slate-400" />
        )}
      </button>

      {/* Transient Error Banner (if disconnected with error outside modal) */}
      {errorBanner && !showSetupModal && status === 'idle' && (
        <div
          data-ai-guide-ui="true"
          className="fixed top-20 right-4 z-50 max-w-sm bg-white border border-rose-200 rounded-xl shadow-lg p-3.5 flex items-start gap-2.5 text-xs text-rose-800"
        >
          <AlertTriangle size={16} className="text-rose-600 shrink-0 mt-0.5" />
          <div className="flex-1 leading-relaxed font-medium">{errorBanner}</div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-slate-400 hover:text-slate-600 p-0.5 cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Pre-Launch Modal: Upgrade Gate OR Mandatory Device Honesty Gate + Billing Parity */}
      {showSetupModal && (
        <div
          data-ai-guide-ui="true"
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden">
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
                  <GeminiStarIcon size={18} />
                </div>
                <div>
                  <h2 className="text-sm font-black text-slate-900">Gemini AI Guide</h2>
                  <p className="text-xs text-slate-500">
                    ผู้ช่วยเสียงควบคุมแอปและนำทางสด (Gemini Live)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSetupModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {!hasGuideEntitlement ? (
              /* Upgrade Gate for FREE users */
              <div className="p-5 space-y-4">
                <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200 flex items-start gap-3">
                  <Lock size={20} className="text-amber-700 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h3 className="text-sm font-bold text-slate-900">
                      ฟีเจอร์นี้เปิดสิทธิ์ตั้งแต่แพ็กเกจ Starter 69฿/เดือน ขึ้นไป
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      สามารถสั่งงานเปลี่ยนหน้า สลับภาษา กรอกข้อความ กดปุ่มในแอปด้วยเสียง และให้ AI
                      ดูหน้าจอช่วยแนะนำแบบเรียลไทม์ — เปิดใช้งานได้ในแพ็กเกจทดลอง (Testing Plan),
                      Starter 69฿+, Basic, Plus และแพ็กเกจปลดล็อกทุกหน้าตลอดชีพครับ
                    </p>
                  </div>
                </div>

                <div className="text-xs text-slate-600 space-y-1.5 px-1">
                  <div className="font-bold text-slate-800">เงื่อนไขการคิดเครดิต (เท่ากับระบบวิดีโอคอล AI):</div>
                  <div>• โหมดเครดิตในแอป: 1 เครดิต / 30 วินาที (เสียง) หรือ 3 เครดิต / 30 วินาที (เปิดดูหน้าจอ)</div>
                  <div>• โหมด BYOK ส่วนตัว: คิดตามเรตแพ็กเกจ (Plus / Testing / ตลอดชีพครบชุด ฟรี 0 เครดิตไม่อั้น)</div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setShowSetupModal(false);
                      onOpenSubscription('lifetime');
                    }}
                    className="px-4 py-2.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-xs font-bold cursor-pointer"
                  >
                    ดูแพ็กเกจตลอดชีพ
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowSetupModal(false);
                      onOpenSubscription('tiers');
                    }}
                    className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Crown size={14} />
                    <span>อัปเกรดเริ่มต้น 69฿/เดือน</span>
                  </button>
                </div>
              </div>
            ) : (
              /* Entitled Flow: Billing Mode + Mandatory Device Honesty Gate */
              <div className="p-5 space-y-4 max-h-[82vh] overflow-y-auto">
                {/* Billing Mode Switch (Exact Call Parity) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-800">
                      1. วิธีคิดเครดิต (เรตเดียวกับวิดีโอคอล AI)
                    </span>
                    <span className="text-xs font-semibold text-slate-500 tabular-nums">
                      คงเหลือ {totalCredits.toLocaleString()} เครดิต
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setUseByokMode(false)}
                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                        !useByokMode
                          ? 'border-indigo-600 bg-indigo-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                        <Zap size={13} className="text-amber-500" />
                        <span>ใช้เครดิตในแอป</span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1 tabular-nums">
                        เสียง 1 เครดิต/30 วิ · ดูจอ 3 เครดิต/30 วิ
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (!hasByok) {
                          setShowSetupModal(false);
                          onOpenByok();
                          return;
                        }
                        setUseByokMode(true);
                      }}
                      className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                        useByokMode && hasByok
                          ? 'border-emerald-600 bg-emerald-50/70'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                        <Key size={13} className="text-emerald-600" />
                        <span>ใช้คีย์ BYOK ส่วนตัว</span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1 tabular-nums">
                        {hasByok
                          ? byokRates.isCallUnlimited
                            ? 'ฟรีไม่อั้น (0 เครดิต)'
                            : formatByokCallRateShort(byokRates)
                          : 'ยังไม่ได้เชื่อมต่อ — กดเพื่อตั้งค่า'}
                      </div>
                    </button>
                  </div>
                </div>

                {/* Mandatory Device Honesty Gate */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-xs font-bold text-slate-800">
                      2. เลือกอุปกรณ์ที่คุณกำลังใช้งานอยู่จริง (จำเป็น)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      ตรวจพบ: <strong className="text-slate-700">{detectedDevice.labelTh}</strong>
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {[
                      {
                        id: 'desktop' as GuideDeviceClass,
                        title: 'คอมพิวเตอร์',
                        desc: 'แชร์จอสด + สั่งกด/พิมพ์เต็มรูปแบบ',
                        icon: Laptop,
                      },
                      {
                        id: 'tablet' as GuideDeviceClass,
                        title: 'ไอแพด/แท็บเล็ต',
                        desc: 'ภาพสรุปจอ + สั่งกด/พิมพ์ในแอป',
                        icon: Tablet,
                      },
                      {
                        id: 'mobile' as GuideDeviceClass,
                        title: 'โทรศัพท์มือถือ',
                        desc: 'แถบเสียงกะทัดรัด + นำทางด้วยเสียง',
                        icon: Smartphone,
                      },
                    ].map((opt) => {
                      const Icon = opt.icon;
                      const selected = selectedDevice === opt.id;
                      const allowed = isDeviceModeAllowed(detectedDevice.actualClass, opt.id);
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSelectedDevice(opt.id)}
                          className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-1.5 ${
                            selected
                              ? allowed
                                ? 'border-indigo-600 bg-indigo-50/70'
                                : 'border-rose-500 bg-rose-50/70'
                              : 'border-slate-200 bg-white hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <Icon
                              size={17}
                              className={
                                selected
                                  ? allowed
                                    ? 'text-indigo-600'
                                    : 'text-rose-600'
                                  : 'text-slate-500'
                              }
                            />
                            {detectedDevice.actualClass === opt.id && (
                              <span className="text-[10px] font-bold text-indigo-700">เครื่องนี้</span>
                            )}
                          </div>
                          <div>
                            <div className="text-xs font-bold text-slate-900">{opt.title}</div>
                            <div className="text-[10px] text-slate-500 leading-snug mt-0.5">
                              {opt.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {!deviceChoiceValid ? (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-start gap-2">
                      <AlertTriangle size={15} className="text-rose-600 shrink-0 mt-0.5" />
                      <div className="leading-relaxed">
                        <strong>โหมดไม่ตรงกับอุปกรณ์จริง:</strong> ระบบตรวจพบว่าคุณกำลังใช้{' '}
                        <strong>{detectedDevice.labelTh}</strong> จึงไม่สามารถเปิดโหมดที่สูงกว่าฮาร์ดแวร์จริงได้
                        กรุณาเลือกให้ตรงกับอุปกรณ์จริงของคุณครับ (เฉพาะคอมพิวเตอร์เท่านั้นที่สามารถเลือกดาวน์เกรดโหมดได้)
                      </div>
                    </div>
                  ) : isAuthorizedDowngrade ? (
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-center gap-2">
                      <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />
                      <span>
                        อนุญาตโหมดดาวน์เกรดจากคอมพิวเตอร์เป็น{' '}
                        <strong>{selectedDevice === 'tablet' ? 'ไอแพด/แท็บเล็ต' : 'โทรศัพท์มือถือ'}</strong>
                      </span>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500">
                      ข้อมูลเครื่อง: {detectedDevice.signalsSummary} · AI จะไม่เห็นหน้าจอของคุณจนกว่าคุณจะกดปุ่ม
                      "ให้ AI ดูหน้าจอนี้" ด้วยตัวเอง
                    </div>
                  )}
                </div>

                {liveConflict && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="flex items-start gap-2">
                      <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                      <div className="leading-relaxed">
                        กำลังใช้งาน <strong>{liveConflict.labelTh}</strong> อยู่ ระบบไม่อนุญาตให้เปิด Gemini Live ซ้อนกัน 2 สายครับ
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!deviceChoiceValid}
                      onClick={() => void startGuideSession(true)}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-[11px] font-bold whitespace-nowrap cursor-pointer shrink-0"
                    >
                      วางสายเดิมแล้วเปิด Guide
                    </button>
                  </div>
                )}

                {errorBanner && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
                    {errorBanner}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setShowSetupModal(false)}
                    className="px-4 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold cursor-pointer"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="button"
                    disabled={!deviceChoiceValid || Boolean(liveConflict)}
                    onClick={() => void startGuideSession(false)}
                    className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Sparkles size={14} />
                    <span>เริ่มคุยกับ Gemini AI Guide</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Top-Right Persistent Tab-Like Control Bar (Always Accessible Across All Pages) */}
      {status !== 'idle' && (
        <div
          data-ai-guide-ui="true"
          className="fixed top-16 right-3 sm:right-4 z-50 w-[340px] sm:w-[372px] max-w-[calc(100vw-1.5rem)] transition-all"
        >
          <div className="bg-slate-900/95 backdrop-blur-md text-white rounded-2xl border border-slate-700/80 shadow-2xl overflow-hidden">
            {/* Compact Top-Right Control Tab: Status + 3 Explicit Controls (Mic, Camera, Hang Up) */}
            <div className="px-3 py-2 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setIsExpanded((v) => !v)}
                className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer group"
                title={isExpanded ? 'ย่อแผงรายละเอียด' : 'ขยายแผงรายละเอียด'}
              >
                <div className="w-8 h-8 rounded-xl bg-indigo-600 flex items-center justify-center shrink-0">
                  <GeminiStarIcon size={15} className="text-sky-100" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold truncate">Gemini Guide</span>
                    <span className="text-[11px] text-sky-300 font-mono tabular-nums">
                      {status === 'connecting' ? '...' : formatDuration(elapsedSec)}
                    </span>
                    {isExpanded ? (
                      <ChevronUp size={13} className="text-slate-400 group-hover:text-white shrink-0" />
                    ) : (
                      <ChevronDown size={13} className="text-slate-400 group-hover:text-white shrink-0" />
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {billingLabel ||
                      (status === 'connecting' ? 'กำลังเชื่อมต่อ...' : 'พร้อมรับคำสั่งเสียง')}
                  </div>
                </div>
              </button>

              <div className="flex items-center gap-1 shrink-0">
                {/* 1. Mic Toggle */}
                <button
                  type="button"
                  disabled={status !== 'connected'}
                  onClick={() => setIsMuted((m) => !m)}
                  className={`px-2.5 py-2 rounded-xl text-[11px] font-bold transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                    isMuted
                      ? 'bg-amber-600 hover:bg-amber-700 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                  }`}
                  title={isMuted ? 'เปิดไมโครโฟน' : 'ปิดไมโครโฟน'}
                >
                  {isMuted ? <MicOff size={14} /> : <Mic size={14} />}
                  <span className="hidden sm:inline">{isMuted ? 'ปิดไมค์' : 'ไมค์'}</span>
                </button>

                {/* 2. Camera Toggle */}
                <button
                  type="button"
                  disabled={status !== 'connected'}
                  onClick={() => void handleToggleCamera()}
                  className={`px-2.5 py-2 rounded-xl text-[11px] font-bold transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                    cameraActive
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                  }`}
                  title={cameraActive ? 'ปิดกล้อง' : 'เปิดกล้องให้ AI ช่วยดู'}
                >
                  {cameraActive ? <Video size={14} /> : <VideoOff size={14} />}
                  <span className="hidden sm:inline">{cameraActive ? 'กล้องเปิด' : 'กล้อง'}</span>
                </button>

                {/* 3. Hang Up */}
                <button
                  type="button"
                  onClick={() => cleanupSession()}
                  className="px-2.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  title="วางสาย Gemini Guide"
                >
                  <PhoneOff size={14} />
                  <span className="hidden sm:inline">วางสาย</span>
                </button>
              </div>
            </div>

            {/* Expandable Drawer Directly Below Top-Right Bar */}
            {isExpanded && (
              <div className="px-3 pb-3 pt-2 border-t border-slate-800 space-y-2.5">
                {/* Live Self Camera Preview (when camera is ON) */}
                {cameraActive && (
                  <div className="relative rounded-xl overflow-hidden bg-black border border-emerald-500/40 aspect-video max-h-36 w-full">
                    <video
                      ref={cameraPreviewRef}
                      muted
                      playsInline
                      autoPlay
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-emerald-600/90 text-[10px] font-bold text-white">
                      กล้องสด · ส่งภาพให้ AI
                    </span>
                  </div>
                )}

                {/* Opt-In Screen Vision Toggle (Desktop & Tablet ONLY) */}
                {activeDeviceMode !== 'mobile' && (
                  <button
                    type="button"
                    disabled={status !== 'connected'}
                    onClick={() => void handleToggleScreenVision()}
                    className={`w-full py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-40 ${
                      screenVisionActive
                        ? 'bg-emerald-600/20 border border-emerald-500/50 text-emerald-200'
                        : 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200'
                    }`}
                  >
                    {screenVisionActive ? <Eye size={14} /> : <EyeOff size={14} />}
                    <span>
                      {screenVisionActive
                        ? activeDeviceMode === 'desktop'
                          ? 'AI กำลังดูหน้าจอสดของคุณ (กดเพื่อหยุด)'
                          : 'AI กำลังดูภาพสรุปหน้าจอ Tablet (กดเพื่อหยุด)'
                        : 'ให้ AI ดูหน้าจอนี้'}
                    </span>
                  </button>
                )}

                <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-200 leading-relaxed min-h-[44px] flex items-start gap-2">
                  <Volume2 size={14} className="text-indigo-400 shrink-0 mt-0.5" />
                  <span className="line-clamp-3">
                    {aiStatusText ||
                      `อยู่ที่หน้า ${getTabLabelTh(activeTab)} · พูดสั่งเปิดหน้า เปลี่ยนภาษา หรือถามวิธีใช้งานได้เลย`}
                  </span>
                </div>

                {errorBanner && (
                  <div className="p-2 rounded-lg bg-rose-950/80 border border-rose-800 text-[11px] text-rose-200">
                    {errorBanner}
                  </div>
                )}

                <form onSubmit={handleSendTextCommand} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={textCommand}
                    onChange={(e) => setTextCommand(e.target.value)}
                    placeholder="หรือพิมพ์คำสั่ง เช่น พาไปหน้าชุมชน..."
                    className="flex-1 bg-slate-800 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
                  />
                  <button
                    type="submit"
                    disabled={!textCommand.trim() || status !== 'connected'}
                    className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white cursor-pointer"
                    title="ส่งคำสั่งข้อความ"
                  >
                    <Send size={14} />
                  </button>
                </form>
              </div>
            )}
          </div>

          {/* Action Toast directly beneath top-right bar */}
          {lastActionToast && (
            <div className="mt-2 px-3 py-2 rounded-xl bg-indigo-900 text-white text-xs font-semibold shadow-lg flex items-center gap-2">
              <CheckCircle2 size={14} className="text-emerald-300 shrink-0" />
              <span className="truncate">{lastActionToast}</span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
