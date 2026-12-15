import React from 'react';
import { ClipboardCheck, Compass, Layers, HelpCircle, ArrowRight, X } from 'lucide-react';
import { PlacementLang } from '../../types/placement';

interface PlacementWelcomeModalProps {
  isOpen: boolean;
  activeLang: PlacementLang;
  onStartPlacement: (lang: PlacementLang) => void;
  onDismiss: () => void;
}

export const PlacementWelcomeModal: React.FC<PlacementWelcomeModalProps> = ({
  isOpen,
  activeLang,
  onStartPlacement,
  onDismiss,
}) => {
  if (!isOpen) return null;

  const isCN = activeLang === 'CN';
  const accentBtn = isCN
    ? 'bg-rose-600 hover:bg-rose-700 text-white'
    : 'bg-indigo-600 hover:bg-indigo-700 text-white';
  const accentIconBg = isCN
    ? 'bg-rose-50 text-rose-600 border-rose-100'
    : 'bg-indigo-50 text-indigo-600 border-indigo-100';

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="placement-welcome-title"
    >
      <div className="relative w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
        <button
          type="button"
          onClick={onDismiss}
          aria-label="ปิดหน้าต่างแนะนำ"
          className="absolute top-4 right-4 p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="p-6 sm:p-8">
          <div className={`w-12 h-12 rounded-xl border flex items-center justify-center mb-5 ${accentIconBg}`}>
            <ClipboardCheck className="w-6 h-6" />
          </div>

          <p className="text-xs font-semibold tracking-wide uppercase text-slate-500 mb-1.5">
            แบบทดสอบวัดระดับภาษาก่อนเริ่มเรียน · ฟรีทุกคน
          </p>
          <h2
            id="placement-welcome-title"
            className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight leading-snug"
          >
            ไม่แน่ใจว่าควรเริ่มเรียนจากระดับไหนดี?
          </h2>
          <p className="mt-2.5 text-sm sm:text-[15px] text-slate-600 leading-relaxed">
            ลองทำแบบทดสอบวัดระดับมาตรฐาน 30 ข้อ เพื่อหาจุดเริ่มต้นที่พอดีกับพื้นฐานของคุณ
            ไม่เริ่มง่ายจนน่าเบื่อ และไม่ยากเกินไปจนท้อใจ
          </p>

          <div className="mt-5 space-y-3 border-y border-slate-100 py-4">
            <div className="flex items-start gap-3">
              <Compass className="w-4 h-4 mt-0.5 text-slate-500 shrink-0" />
              <p className="text-sm text-slate-700 leading-relaxed">
                <span className="font-semibold text-slate-900">วัดผลจริง 6 ทักษะ</span> —
                ครอบคลุมบริบทคำศัพท์ ไวยากรณ์ บทสนทนา การอ่านจับใจความ คำเชื่อม และสำนวน
              </p>
            </div>
            <div className="flex items-start gap-3">
              <HelpCircle className="w-4 h-4 mt-0.5 text-slate-500 shrink-0" />
              <p className="text-sm text-slate-700 leading-relaxed">
                <span className="font-semibold text-slate-900">ไม่จับเวลา & กดข้ามเมื่อไม่แน่ใจได้</span> —
                ลดการเดาสุ่มเพื่อให้ผลประเมินสะท้อนระดับจริงมากที่สุด
              </p>
            </div>
              <div className="flex items-start gap-3">
              <Layers className="w-4 h-4 mt-0.5 text-slate-500 shrink-0" />
              <p className="text-sm text-slate-700 leading-relaxed">
                <span className="font-semibold text-slate-900">ทำฟรีทุกชุด พร้อมกราฟติดตามพัฒนาการ</span> —
                ครบทั้งอังกฤษ (A1–C2) และจีน (HSK 1–6) ผลสอบเป็นคำแนะนำอิสระ ไม่ล็อกหน้าเรียนอื่นๆ
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={() => onStartPlacement(activeLang)}
              className={`flex-1 inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 rounded-xl font-semibold text-sm transition-colors ${accentBtn}`}
            >
              <span>เริ่มวัดระดับภาษา (ฟรี)</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onDismiss}
              className="sm:w-auto inline-flex items-center justify-center min-h-[46px] px-4 py-2.5 rounded-xl font-medium text-sm text-slate-600 bg-slate-100 hover:bg-slate-200/80 transition-colors"
            >
              รู้ระดับตัวเองแล้ว / ข้ามไปก่อน
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
