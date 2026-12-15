import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  X,
  Copy,
  Check,
  Radio,
  AlertCircle,
  Loader2,
  Key,
} from 'lucide-react';
import { auth } from '../../firebase';
import { CinemaLanguage } from '../../types/cinema';
import { getStoredByokKey } from '../../services/byokService';
import { applyServerSubscriptionSnapshot } from '../../services/subscriptionService';
import { openLoginModal } from '../../services/authHeaders';

interface LiveCaptionLine {
  id: string;
  text: string;
  reading?: string;
  thaiTranslation?: string;
  timestampMs: number;
}

interface CinemaLiveMicModalProps {
  isOpen: boolean;
  language: CinemaLanguage;
  onClose: () => void;
}

function downsampleTo16kPcmBase64(input: Float32Array, inputSampleRate: number): {
  base64: string;
  hasVoice: boolean;
} {
  const ratio = inputSampleRate / 16000;
  const outputLen = Math.max(1, Math.floor(input.length / ratio));
  const pcm16 = new Int16Array(outputLen);
  let energySum = 0;

  for (let i = 0; i < outputLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let acc = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      acc += input[j];
      count++;
    }
    const sample = count > 0 ? acc / count : input[start] || 0;
    energySum += sample * sample;
    const clamped = Math.max(-1, Math.min(1, sample));
    pcm16[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }

  const rms = Math.sqrt(energySum / outputLen);
  const bytes = new Uint8Array(pcm16.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return {
    base64: btoa(binary),
    hasVoice: rms > 0.014,
  };
}

const CinemaLiveMicModal: React.FC<CinemaLiveMicModalProps> = ({
  isOpen,
  language,
  onClose,
}) => {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'listening' | 'stopped'>('idle');
  const [interimText, setInterimText] = useState('');
  const [lines, setLines] = useState<LiveCaptionLine[]>([]);
  const [rateLabel, setRateLabel] = useState<string>('');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const timerRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const hasByokKey = Boolean(getStoredByokKey());

  const stopCapture = (sendStopToServer = true) => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {}
      processorRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch {}
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (wsRef.current) {
      try {
        if (sendStopToServer && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    setStatus((prev) => (prev === 'idle' ? 'idle' : 'stopped'));
  };

  useEffect(() => {
    if (!isOpen) {
      stopCapture(true);
      setStatus('idle');
      setInterimText('');
      setErrorMsg(null);
      setElapsedSec(0);
    }
    return () => stopCapture(true);
  }, [isOpen]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, interimText]);

  if (!isOpen) return null;

  const startLiveMic = async () => {
    setErrorMsg(null);
    if (!auth.currentUser) {
      openLoginModal();
      setErrorMsg('กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเริ่มฟังเสียงสดครับ');
      return;
    }

    setStatus('connecting');
    setElapsedSec(0);
    setInterimText('');

    try {
      const idToken = await auth.currentUser.getIdToken();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/cinema-live-caption`);
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'start',
            idToken,
            language,
            byokKey: getStoredByokKey() || undefined,
          })
        );
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'billing') {
            if (msg.rateLabel) setRateLabel(msg.rateLabel);
            if (msg.subscription) applyServerSubscriptionSnapshot(msg.subscription);
          } else if (msg.type === 'ready') {
            setStatus('listening');
            timerRef.current = window.setInterval(() => {
              setElapsedSec((s) => s + 1);
            }, 1000);

            // Start 16kHz PCM audio streaming
            const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
            const audioCtx = new AudioCtx();
            audioCtxRef.current = audioCtx;
            const source = audioCtx.createMediaStreamSource(stream);
            const processor = audioCtx.createScriptProcessor(4096, 1, 1);
            processorRef.current = processor;

            processor.onaudioprocess = (audioEvent) => {
              if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
              const input = audioEvent.inputBuffer.getChannelData(0);
              const { base64, hasVoice } = downsampleTo16kPcmBase64(input, audioCtx.sampleRate);
              wsRef.current.send(
                JSON.stringify({
                  type: 'audio',
                  data: base64,
                  hasVoice,
                })
              );
            };

            source.connect(processor);
            processor.connect(audioCtx.destination);
          } else if (msg.type === 'interim') {
            setInterimText(String(msg.text || ''));
          } else if (msg.type === 'final') {
            setInterimText('');
            setLines((prev) => [
              ...prev,
              {
                id: String(msg.lineId || Date.now()),
                text: String(msg.text || ''),
                timestampMs: Number(msg.timestampMs) || Date.now(),
              },
            ]);
          } else if (msg.type === 'translation') {
            setLines((prev) =>
              prev.map((line) =>
                line.id === msg.lineId
                  ? {
                      ...line,
                      reading: msg.reading || line.reading,
                      thaiTranslation: msg.thaiTranslation || line.thaiTranslation,
                    }
                  : line
              )
            );
          } else if (msg.type === 'stopped') {
            if (msg.message) setErrorMsg(msg.message);
            stopCapture(false);
          } else if (msg.type === 'error') {
            setErrorMsg(msg.message || 'ไม่สามารถเชื่อมต่อระบบฟังเสียงสดได้ครับ');
            stopCapture(false);
          }
        } catch {}
      };

      ws.onerror = () => {
        setErrorMsg('การเชื่อมต่อขัดข้อง กรุณาลองใหม่อีกครั้งครับ');
        stopCapture(false);
      };

      ws.onclose = () => {
        stopCapture(false);
      };
    } catch (err: any) {
      setErrorMsg(
        err?.name === 'NotAllowedError'
          ? 'กรุณาอนุญาตการใช้ไมโครโฟนในเบราว์เซอร์ก่อนเริ่มโหมดฟังเสียงสดครับ'
          : err?.message || 'ไม่สามารถเปิดไมโครโฟนได้ครับ'
      );
      stopCapture(false);
    }
  };

  const handleCopyAll = async () => {
    const text = lines
      .map((l) => [l.text, l.reading, l.thaiTranslation].filter(Boolean).join('\n'))
      .join('\n\n');
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;

  return (
    <div className="fixed inset-0 z-[90] bg-slate-900/65 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-2xl rounded-t-3xl sm:rounded-3xl border border-slate-200 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                status === 'listening'
                  ? 'bg-rose-600 text-white animate-pulse'
                  : 'bg-sky-100 text-sky-700'
              }`}
            >
              <Radio size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-slate-900 truncate">
                โหมดฟังเสียงสดผ่านไมค์ (Live Mic Caption)
              </h3>
              <p className="text-[11px] text-slate-500 tabular-nums">
                {rateLabel ||
                  (hasByokKey
                    ? 'ใช้คีย์ BYOK (อัตราเดียวกับคอลเสียง · หยุดอัตโนมัติเมื่อเงียบ 60 วิ)'
                    : '1 เครดิต / 30 วินาที · หยุดอัตโนมัติเมื่อเงียบ 60 วิ')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {status === 'listening' && (
              <span className="text-xs font-mono font-bold text-rose-600 tabular-nums">
                {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                stopCapture(true);
                onClose();
              }}
              className="w-9 h-9 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 flex items-center justify-center"
              aria-label="ปิด"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Live Captions Area */}
        <div
          ref={scrollRef}
          className="flex-1 min-h-[260px] max-h-[55vh] overflow-y-auto p-5 space-y-3 bg-slate-50/50"
        >
          {lines.length === 0 && !interimText && (
            <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center space-y-2.5 text-slate-500">
              <Mic size={34} className="text-slate-300" />
              <div className="text-sm font-bold text-slate-700">
                เปิดเสียงหนัง คลิป หรือซีรีส์ใกล้ไมค์ แล้วกด "เริ่มฟังเสียงสด"
              </div>
              <p className="text-xs max-w-md leading-relaxed">
                Gemini 3.5 Live Transcribe จะถอดคำพูดเป็นตัวอักษรแบบเรียลไทม์ พร้อมแสดงคำอ่านและคำแปลไทยอัตโนมัติทันทีที่จบแต่ละประโยค
              </p>
              {!hasByokKey && (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('open-byok-modal'))}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-600 hover:underline pt-1"
                >
                  <Key size={13} />
                  <span>เชื่อม BYOK เพื่อใช้อัตราประหยัด / ฟรีไม่อั้น</span>
                </button>
              )}
            </div>
          )}

          {lines.map((line) => (
            <div
              key={line.id}
              className="rounded-2xl bg-white border border-slate-200 p-3.5 space-y-1 shadow-2xs"
            >
              <div className="text-sm font-bold text-slate-900 leading-snug">{line.text}</div>
              {line.reading && (
                <div className="text-xs text-sky-700 font-medium">{line.reading}</div>
              )}
              {line.thaiTranslation ? (
                <div className="text-xs text-slate-600 pt-0.5">{line.thaiTranslation}</div>
              ) : (
                <div className="text-[11px] text-slate-400 italic">กำลังแปลไทย...</div>
              )}
            </div>
          ))}

          {interimText && (
            <div className="rounded-2xl bg-sky-50 border border-sky-200 p-3.5">
              <div className="text-[11px] font-bold text-sky-600 mb-0.5">กำลังฟัง...</div>
              <div className="text-sm font-semibold text-sky-950">{interimText}</div>
            </div>
          )}
        </div>

        {/* Error strip */}
        {errorMsg && (
          <div className="px-5 py-2.5 bg-rose-50 border-t border-rose-200 text-xs text-rose-700 flex items-center gap-2">
            <AlertCircle size={15} className="shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Controls Footer */}
        <div className="px-5 py-4 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
          {status === 'listening' ? (
            <button
              type="button"
              onClick={() => stopCapture(true)}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold inline-flex items-center gap-2 transition-colors"
            >
              <MicOff size={16} />
              <span>หยุดฟังเสียง</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={status === 'connecting'}
              onClick={startLiveMic}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-extrabold inline-flex items-center gap-2 transition-colors"
            >
              {status === 'connecting' ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <Mic size={16} />
              )}
              <span>{status === 'connecting' ? 'กำลังเชื่อมต่อ...' : 'เริ่มฟังเสียงสด'}</span>
            </button>
          )}

          {lines.length > 0 && (
            <button
              type="button"
              onClick={handleCopyAll}
              className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {copied ? <Check size={15} className="text-emerald-600" /> : <Copy size={15} />}
              <span>{copied ? 'คัดลอกบทพูดแล้ว' : `คัดลอกทั้งหมด (${lines.length} ประโยค)`}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default CinemaLiveMicModal;
