import React, { useState } from 'react';
import { CheckCircle2, Flag, Loader2, X } from 'lucide-react';
import { submitKaraokeReport } from '../../services/telemetryService';

interface KaraokeReportModalProps {
  isOpen: boolean;
  songKey: string;
  songTitle: string;
  artist?: string;
  onClose: () => void;
}

const REPORT_REASONS: Array<{
  id: 'copyright' | 'inappropriate' | 'sync_error' | 'other';
  label: string;
  desc: string;
}> = [
  {
    id: 'copyright',
    label: 'แจ้งปัญหาลิขสิทธิ์ (DMCA / ขอให้นำออก)',
    desc: 'สำหรับเจ้าของลิขสิทธิ์หรือตัวแทนที่ประสงค์ให้นำเนื้อเพลงนี้ออกจากคลังชุมชน',
  },
  {
    id: 'inappropriate',
    label: 'เนื้อหาไม่เหมาะสมหรือไม่ตรงกับเพลง',
    desc: 'มีถ้อยคำหยาบคายผิดปกติ สแปม หรือเป็นเนื้อเพลงคนละเพลงกัน',
  },
  {
    id: 'sync_error',
    label: 'เนื้อเพลงหรือคำแปลผิดเพี้ยนมาก',
    desc: 'เนื้อร้องขาดหายจำนวนมากหรือคำแปลไม่ถูกต้องจนใช้งานไม่ได้',
  },
  {
    id: 'other',
    label: 'ปัญหาอื่นๆ',
    desc: 'ระบุรายละเอียดเพิ่มเติมด้านล่างเพื่อให้ทีมงานตรวจสอบ',
  },
];

export const KaraokeReportModal: React.FC<KaraokeReportModalProps> = ({
  isOpen,
  songKey,
  songTitle,
  artist,
  onClose,
}) => {
  const [reason, setReason] = useState<'copyright' | 'inappropriate' | 'sync_error' | 'other'>('copyright');
  const [details, setDetails] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await submitKaraokeReport({
        songKey,
        songTitle,
        artist,
        reason,
        details: details.trim(),
      });
      setSuccessMsg(res.message);
    } catch (err: any) {
      setErrorMsg(err?.message || 'ไม่สามารถส่งรายงานได้ในขณะนี้');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[115] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => !isSubmitting && onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Flag size={16} className="text-rose-600 shrink-0" />
            <h3 className="text-sm font-bold text-slate-900 truncate">รายงานปัญหาเพลงชุมชน</h3>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {successMsg ? (
          <div className="p-6 text-center space-y-3">
            <CheckCircle2 size={32} className="text-emerald-600 mx-auto" />
            <p className="text-sm font-bold text-slate-900">{successMsg}</p>
            <p className="text-xs text-slate-500">
              เพลง: {songTitle} {artist ? `· ${artist}` : ''}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="mt-2 px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
            >
              ปิดหน้าต่าง
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5">
              <div className="font-bold text-slate-900 truncate">{songTitle}</div>
              {artist && <div className="text-slate-500 truncate mt-0.5">{artist}</div>}
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-800">เลือกเหตุผลในการรายงาน</label>
              <div className="space-y-1.5">
                {REPORT_REASONS.map((item) => (
                  <label
                    key={item.id}
                    className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                      reason === item.id
                        ? 'bg-rose-50/60 border-rose-300'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="radio"
                      name="karaoke_report_reason"
                      checked={reason === item.id}
                      onChange={() => setReason(item.id)}
                      className="mt-0.5 accent-rose-600"
                    />
                    <div className="text-xs">
                      <div className="font-bold text-slate-900">{item.label}</div>
                      <div className="text-slate-500 mt-0.5">{item.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label className="font-bold text-slate-800">รายละเอียดเพิ่มเติม (ถ้ามี)</label>
                <span className="text-slate-400 tabular-nums">{details.length}/500</span>
              </div>
              <textarea
                value={details}
                onChange={(e) => setDetails(e.target.value.slice(0, 500))}
                rows={3}
                placeholder="เช่น อ้างอิงสิทธิ์เจ้าของลิขสิทธิ์ หรืออธิบายปัญหาที่พบ..."
                className="w-full px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 focus:bg-white focus:border-indigo-400 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-100 resize-none"
              />
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                {errorMsg}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
              >
                {isSubmitting ? <Loader2 size={13} className="animate-spin" /> : <Flag size={13} />}
                <span>ส่งรายงานให้แอดมิน</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default KaraokeReportModal;
