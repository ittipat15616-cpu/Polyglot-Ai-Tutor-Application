import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  FileText,
  Film,
  Mic,
  Play,
  Upload,
  X,
  CheckCircle2,
  ClipboardPaste,
} from 'lucide-react';
import { CinemaRawCaptionLine, CuratedCinemaClip } from '../../types/cinema';
import { parsePlainScriptToCaptions, parseSrtOrVtt } from '../../utils/cinemaUtils';

interface CinemaNoCcModalProps {
  isOpen: boolean;
  videoTitle: string;
  durationSec: number;
  similarCcClips: CuratedCinemaClip[];
  onClose: () => void;
  onSelectSimilarClip: (clip: CuratedCinemaClip) => void;
  onImportCaptions: (lines: CinemaRawCaptionLine[], method: 'srt_import' | 'script_paste') => void;
  onSwitchToLocalMp4: () => void;
  onOpenLiveMicCaption: () => void;
}

const CinemaNoCcModal: React.FC<CinemaNoCcModalProps> = ({
  isOpen,
  videoTitle,
  durationSec,
  similarCcClips,
  onClose,
  onSelectSimilarClip,
  onImportCaptions,
  onSwitchToLocalMp4,
  onOpenLiveMicCaption,
}) => {
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [scriptInput, setScriptInput] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleSrtFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setParseError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseSrtOrVtt(text);
      if (parsed.length === 0) {
        setParseError('ไม่พบข้อความซับไตเติลในไฟล์นี้ กรุณาตรวจสอบว่าเป็นไฟล์ .srt หรือ .vtt ที่ถูกต้องครับ');
        return;
      }
      onImportCaptions(parsed, 'srt_import');
    } catch {
      setParseError('ไม่สามารถอ่านไฟล์ซับนี้ได้ กรุณาลองใหม่อีกครั้งครับ');
    }
  };

  const handleSubmitScript = () => {
    setParseError(null);
    const trimmed = scriptInput.trim();
    if (!trimmed) {
      setParseError('กรุณาวางบทพูดหรือเนื้อหาซับไตเติลก่อนครับ');
      return;
    }
    const isTimed = trimmed.includes('-->');
    const lines = isTimed
      ? parseSrtOrVtt(trimmed)
      : parsePlainScriptToCaptions(trimmed, 0, Math.min(300, durationSec || 240));
    if (lines.length === 0) {
      setParseError('ไม่สามารถแยกบรรทัดบทพูดจากข้อความที่วางได้ครับ');
      return;
    }
    onImportCaptions(lines, isTimed ? 'srt_import' : 'script_paste');
  };

  return (
    <div className="fixed inset-0 z-[85] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white w-full sm:max-w-xl rounded-t-3xl sm:rounded-3xl border border-slate-200 shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50/70">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0 mt-0.5">
              <AlertCircle size={20} />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-extrabold text-slate-900 leading-snug">
                คลิป YouTube นี้ไม่มีซับไตเติล (CC)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5 line-clamp-1">{videoTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 flex items-center justify-center shrink-0"
            aria-label="ปิด"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          <p className="text-xs text-slate-600 leading-relaxed">
            ไม่ต้องกังวลครับ (รองรับทั้งคอม iPad และมือถือ) คุณเลือกทางออกได้ทันที 4 วิธีด้านล่าง:
          </p>

          {/* Option 1: Similar CC-available clips */}
          {similarCcClips.length > 0 && (
            <div className="rounded-2xl border border-slate-200 p-4 space-y-3 bg-slate-50/50">
              <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
                <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                <span>ทางเลือกที่ 1 · เปลี่ยนไปดูคลิปที่มีซับ (CC) พร้อมแปลทันที</span>
              </div>
              <div className="space-y-2">
                {similarCcClips.map((clip) => (
                  <button
                    key={clip.id}
                    type="button"
                    onClick={() => onSelectSimilarClip(clip)}
                    className="w-full text-left flex items-center gap-3 p-2.5 rounded-xl bg-white border border-slate-200 hover:border-sky-400 transition-all"
                  >
                    <img
                      src={clip.thumbnailUrl}
                      alt={clip.title}
                      className="w-16 h-10 rounded-lg object-cover shrink-0 bg-slate-100"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold text-slate-900 truncate">{clip.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {clip.levelBadge} · {clip.durationLabel} · มีซับ CC
                      </div>
                    </div>
                    <Play size={14} className="text-sky-600 shrink-0" fill="currentColor" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Option 2: Import SRT/VTT or Paste Script */}
          <div className="rounded-2xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
              <FileText size={15} className="text-sky-600 shrink-0" />
              <span>ทางเลือกที่ 2 · นำเข้าไฟล์ซับ (.srt / .vtt) หรือวางบทพูดเอง</span>
            </div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              แปลด้วย AI เพียง 1 เครดิต/ชุดซับ (≤60 บรรทัด) หรือใช้โควตา BYOK ฟรี 5 ชุด/รอบ
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".srt,.vtt,.txt"
                onChange={handleSrtFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors"
              >
                <Upload size={15} />
                <span>เลือกไฟล์ .SRT / .VTT</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-2 transition-colors"
              >
                <ClipboardPaste size={15} />
                <span>{showPasteBox ? 'ซ่อนช่องวางบทพูด' : 'วางบทพูดเอง'}</span>
              </button>
            </div>

            {showPasteBox && (
              <div className="space-y-2 pt-1">
                <textarea
                  value={scriptInput}
                  onChange={(e) => setScriptInput(e.target.value)}
                  rows={5}
                  placeholder="วางเนื้อหาไฟล์ SRT หรือพิมพ์บทพูดทีละบรรทัด เช่น&#10;Anna: Are you ready to go?&#10;Tom: Give me five more minutes!"
                  className="w-full rounded-xl border border-slate-300 p-3 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
                <button
                  type="button"
                  onClick={handleSubmitScript}
                  className="w-full min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold"
                >
                  ใช้บทพูดนี้เข้าสู่ห้องโรงหนังภาษา
                </button>
              </div>
            )}

            {parseError && (
              <div className="text-xs text-rose-600 font-semibold">{parseError}</div>
            )}
          </div>

          {/* Option 3 & 4 side by side */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={onSwitchToLocalMp4}
              className="text-left rounded-2xl border border-slate-200 hover:border-sky-400 p-4 space-y-1.5 transition-all bg-white"
            >
              <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
                <Film size={15} className="text-sky-600 shrink-0" />
                <span>ทางเลือกที่ 3 · เปิดไฟล์ MP4 ในเครื่อง</span>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                ระบบตัดเฉพาะเสียงช่วงละ 5 นาทีส่งให้ AI ถอดเสียง+แปลไทยอัตโนมัติ (5 เครดิต หรือ BYOK 1 ช่วง/รอบ)
              </p>
            </button>

            <button
              type="button"
              onClick={onOpenLiveMicCaption}
              className="text-left rounded-2xl border border-slate-200 hover:border-sky-400 p-4 space-y-1.5 transition-all bg-white"
            >
              <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
                <Mic size={15} className="text-rose-600 shrink-0" />
                <span>ทางเลือกที่ 4 · ฟังเสียงสดผ่านไมค์</span>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                เปิดเสียงจากลำโพงหรืออีกเครื่อง ให้ Gemini Live ถอดคำพูด+แปลไทยสดๆ (1 เครดิต/30 วิ หรือ BYOK)
              </p>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CinemaNoCcModal;
