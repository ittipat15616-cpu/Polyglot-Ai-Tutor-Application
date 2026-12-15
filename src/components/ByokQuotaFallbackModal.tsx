import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { Zap, Key, Clock, AlertCircle, Sparkles, X, ArrowRight, RotateCcw } from 'lucide-react';
import { loadUserSubscription, getTotalCredits } from '../services/subscriptionService';
import {
  ByokQuotaFeature,
  BYOK_DAILY_LIMITS,
  getByokCycleInfo,
  getByokRefreshIntervalDays,
} from '../services/byokService';
import { isAdminEmail, isSuperAdminEmail, type UserSubscriptionState } from '../types/subscription';
import { auth } from '../firebase';

export type QuotaFallbackReason =
  | 'byok_daily_exhausted'
  | 'byok_google_429'
  | 'byok_google_503'
  | 'no_byok_credit_confirm'
  | 'insufficient_credits';

interface ByokQuotaFallbackModalProps {
  isOpen: boolean;
  onClose: () => void;
  feature: ByokQuotaFeature;
  reason: QuotaFallbackReason;
  creditCost: number;
  customTitle?: string;
  customSubtitle?: string;
  onUseCredits: () => void;
  /** Optional handler to retry the pending action using BYOK again (shown on byok_google_503 with a short cooldown) */
  onRetryByok?: () => void;
  retryCooldownSec?: number;
  isBusy?: boolean;
}

const FEATURE_META: Record<ByokQuotaFeature, { labelTh: string; unitTh: string }> = {
  vocab_exam: { labelTh: 'ตรวจข้อสอบคำศัพท์', unitTh: 'ครั้ง' },
  mock_test: { labelTh: 'ตรวจข้อสอบจำลองสอบ (AI)', unitTh: 'ครั้ง' },
  karaoke_translate: { labelTh: 'แปลเพลงใหม่จาก YouTube', unitTh: 'เพลง' },
  karaoke_explain: { labelTh: 'อธิบายคำศัพท์ในเพลงคาราโอเกะ (AI)', unitTh: 'คำ' },
  cinema_translate: { labelTh: 'แปลซับโรงหนังภาษา (ชุดละ ≤60 บรรทัด / 2,500 ตัวอักษร)', unitTh: 'ชุด' },
  cinema_summary: { labelTh: 'สรุปเนื้อหาคลิปโรงหนังภาษาไว้คุยกับ AI', unitTh: 'คลิป' },
  video_subtitle: { labelTh: 'ถอดเสียง/ใส่ซับวิดีโอ MP4 ด้วย AI (≤ 5 นาที)', unitTh: 'ช่วง' },
  reading_analyze: { labelTh: 'วิเคราะห์และแปลบทความส่วนตัว', unitTh: 'บทความ' },
  roleplay_custom: { labelTh: 'สร้างด่านจำลองสถานการณ์เอง (AI)', unitTh: 'ด่าน' },
  roleplay_report: { labelTh: 'สรุปบทเรียนหลังคอล / ชีทสรุป AI', unitTh: 'ครั้ง' },
  shadowing_analyze: { labelTh: 'วิเคราะห์เสียงฝึกพูดตามประโยค (AI)', unitTh: 'ครั้ง' },
  translate_ai: { labelTh: 'แปลภาษา AI เจาะลึก (Smart Translator)', unitTh: 'ครั้ง' },
  community_plot_twist: { labelTh: 'AI Director สร้างโจทย์หักมุม (Plot Twist)', unitTh: 'ครั้ง' },
  community_room_ai: { labelTh: 'อาจารย์ AI แชทกลุ่ม / ประเมินจบ Roleplay คู่', unitTh: 'ครั้ง' },
};

export const ByokQuotaFallbackModal: React.FC<ByokQuotaFallbackModalProps> = ({
  isOpen,
  onClose,
  feature,
  reason,
  creditCost,
  customTitle,
  customSubtitle,
  onUseCredits,
  onRetryByok,
  retryCooldownSec = 5,
  isBusy = false,
}) => {
  const [totalCredits, setTotalCredits] = useState<number>(0);
  const [subState, setSubState] = useState<UserSubscriptionState | null>(null);
  const [cooldownRemaining, setCooldownRemaining] = useState<number>(0);

  useEffect(() => {
    if (!isOpen) return;
    loadUserSubscription().then((s) => {
      setSubState(s);
      setTotalCredits(getTotalCredits(s));
    });
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || reason !== 'byok_google_503') {
      setCooldownRemaining(0);
      return;
    }
    const initial = Math.max(0, Math.floor(retryCooldownSec));
    setCooldownRemaining(initial);
    if (initial <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownRemaining((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isOpen, reason, retryCooldownSec]);

  if (!isOpen) return null;

  const meta = FEATURE_META[feature];
  const dailyLimit = BYOK_DAILY_LIMITS[feature];
  const hasEnoughCredits = totalCredits >= creditCost;
  const email = auth.currentUser?.email;
  const isRegularAdmin = Boolean(email && isAdminEmail(email) && !isSuperAdminEmail(email));
  const refreshDays = subState
    ? getByokRefreshIntervalDays(subState.tier, isRegularAdmin, Boolean(subState.lifetimeByokUnlimited))
    : undefined;
  const cycleInfo = getByokCycleInfo(refreshDays);
  const resetLabel = cycleInfo.nextResetLabelThai;
  const canUpgradeCadence = cycleInfo.refreshIntervalDays > 1;

  let title = customTitle || '';
  let description = customSubtitle || '';

  if (!title) {
    if (reason === 'byok_daily_exhausted') {
      title = `ใช้สิทธิ์ฟรี BYOK ครบ ${dailyLimit}/${dailyLimit} ${meta.unitTh} ของ${cycleInfo.currentCycleNounThai}แล้ว`;
      description =
        cycleInfo.refreshIntervalDays === 1
          ? `สิทธิ์ฟรีสำหรับ "${meta.labelTh}" จะรีเซ็ตอัตโนมัติเวลา ${resetLabel} แต่คุณสามารถเลือกใช้เครดิตในแอปเพื่อทำต่อได้ทันที`
          : `แพ็กเกจปัจจุบันรีเฟรชโควตา BYOK ${cycleInfo.cadenceLabelThai} (รอบถัดไป ${resetLabel}) สามารถใช้เครดิตทำต่อทันที หรืออัปเกรดแพ็กเกจเพื่อรีเฟรชสิทธิ์เต็มใหม่ทันทีครับ`;
    } else if (reason === 'byok_google_429') {
      title = 'Google API Key ส่วนตัวติดขีดจำกัดชั่วคราว (429)';
      description = `คีย์ฟรีจาก Google AI Studio ของคุณใช้ครบโควตารอบนี้แล้ว (รีเซ็ต 15:00 น.) คุณสามารถสลับมาใช้เครดิตในแอปเพื่อดำเนินการต่อได้ทันทีโดยไม่เสียคำตอบเดิม`;
    } else if (reason === 'byok_google_503') {
      title = 'คีย์ฟรี BYOK ติดคิวหนาแน่นชั่วคราว (503)';
      description = `เซิร์ฟเวอร์ Pool ฟรีของ Google กำลังมีผู้ใช้งานหนาแน่น (ไม่มีการหักเครดิตหรือโควตาของคุณ) คุณสามารถสลับมาใช้เครดิตในแอปผ่านคีย์เซิร์ฟเวอร์เพื่อทำต่อได้ทันที หรือรอสักครู่แล้วลองใหม่ด้วยคีย์ฟรีครับ`;
    } else if (reason === 'insufficient_credits') {
      title = 'เครดิต AI ในแอปไม่เพียงพอ';
      description = `การ${meta.labelTh}ใช้ ${creditCost} เครดิต (คงเหลือ ${totalCredits} เครดิต) คุณสามารถเติมเครดิต หรือเชื่อม Gemini API Key ส่วนตัว (BYOK) เพื่อรับสิทธิ์ฟรี ${dailyLimit} ${meta.unitTh} / ${cycleInfo.perCycleUnitThai} ได้ครับ`;
    } else {
      title = `ยืนยันการใช้ ${creditCost} เครดิตสำหรับ${meta.labelTh}`;
      description =
        feature === 'karaoke_translate'
          ? `เมื่อแปลและบันทึกสำเร็จแล้ว ระบบจะเก็บลงคลังกลางเพื่อให้เปิดใช้งานซ้ำฟรีตลอดไป หรือคุณสามารถเชื่อม BYOK ฟรีเพื่อรับสิทธิ์ฟรี ${dailyLimit} ${meta.unitTh} / ${cycleInfo.perCycleUnitThai}`
          : `คุณยังไม่ได้เชื่อมคีย์ฟรี BYOK หรือต้องการใช้สิทธิ์ผ่านเซิร์ฟเวอร์ระบบ (${creditCost} เครดิต/ครั้ง) — หรือเชื่อมคีย์ฟรี BYOK เพื่อรับสิทธิ์ฟรี ${dailyLimit} ${meta.unitTh} / ${cycleInfo.perCycleUnitThai}`;
    }
  }

  const isWarningStyle =
    reason === 'byok_google_429' || reason === 'byok_google_503' || reason === 'insufficient_credits';

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      <div className="fixed inset-0 z-[1000050] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 12 }}
          className="relative w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden"
        >
          {/* Header */}
          <div className="px-6 pt-6 pb-4 flex items-start justify-between gap-3 border-b border-slate-100">
            <div className="flex items-start gap-3">
              <div
                className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                  isWarningStyle
                    ? 'bg-amber-50 text-amber-600 border border-amber-200'
                    : 'bg-indigo-50 text-indigo-600 border border-indigo-200'
                }`}
              >
                {isWarningStyle ? <AlertCircle size={22} /> : <Zap size={22} />}
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 leading-snug">{title}</h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">{description}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
              aria-label="ปิดหน้าต่าง"
            >
              <X size={18} />
            </button>
          </div>

          {/* Credit Status Card */}
          <div className="p-6 space-y-4">
            <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-4 flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-slate-500">ค่าบริการเมื่อใช้เซิร์ฟเวอร์ระบบ</div>
                <div className="text-lg font-extrabold text-slate-900 mt-0.5 flex items-center gap-1.5 tabular-nums">
                  <Zap size={18} className="text-amber-500" />
                  <span>{creditCost} เครดิต</span>
                </div>
              </div>
              <div className="text-right">
                <div className="text-xs font-medium text-slate-500">เครดิตคงเหลือของคุณ</div>
                <div
                  className={`text-lg font-extrabold mt-0.5 tabular-nums ${
                    hasEnoughCredits ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {totalCredits} เครดิต
                </div>
              </div>
            </div>

            {(reason === 'byok_daily_exhausted' || reason === 'byok_google_429') && (
              <div className="flex items-center gap-2 text-xs text-slate-600 bg-indigo-50/60 border border-indigo-100 rounded-xl px-3.5 py-2.5">
                <Clock size={14} className="text-indigo-500 shrink-0" />
                <span>
                  สิทธิ์ BYOK แพ็กของคุณรีเฟรช<strong>{cycleInfo.cadenceLabelThai}</strong> · รอบถัดไป <strong>{resetLabel}</strong>
                </span>
              </div>
            )}

            {reason === 'byok_google_503' && (
              <div className="flex items-center gap-2 text-xs text-amber-800 bg-amber-50/80 border border-amber-200/80 rounded-xl px-3.5 py-2.5">
                <Clock size={14} className="text-amber-600 shrink-0" />
                <span>
                  คีย์เซิร์ฟเวอร์ระบบใช้ช่องทางแบบชำระเงินแยกจาก Pool ฟรี ช่วยให้ข้ามคิว 503 และทำต่อได้ทันที
                </span>
              </div>
            )}

            {/* Primary CTA */}
            <div className="space-y-2.5 pt-1">
              {hasEnoughCredits ? (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onUseCredits}
                  className="w-full py-3 px-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 active:scale-[0.99] text-white font-bold text-sm shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  <Zap size={16} />
                  <span>
                    {reason === 'byok_google_503'
                      ? `สลับใช้ ${creditCost} เครดิตทำต่อทันที (คีย์เซิร์ฟเวอร์)`
                      : `ใช้ ${creditCost} เครดิตในแอปทำต่อทันที`}
                  </span>
                  <ArrowRight size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    window.dispatchEvent(new CustomEvent('open-subscription-modal', { detail: { tab: 'topup' } }));
                  }}
                  className="w-full py-3 px-4 rounded-2xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-sm shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Sparkles size={16} />
                  <span>เติมเครดิต / ดูแพ็กเกจสมาชิก</span>
                </button>
              )}

              {/* Retry with BYOK button on 503 with short cooldown to avoid RPM spam */}
              {reason === 'byok_google_503' && onRetryByok && (
                <button
                  type="button"
                  disabled={isBusy || cooldownRemaining > 0}
                  onClick={onRetryByok}
                  className="w-full py-2.5 px-4 rounded-2xl bg-slate-100 hover:bg-slate-200/80 border border-slate-200 text-slate-800 font-bold text-xs transition-all flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer tabular-nums"
                >
                  <RotateCcw size={14} />
                  <span>
                    {cooldownRemaining > 0
                      ? `รอสักครู่ (${cooldownRemaining} วิ) เพื่อลองใหม่ด้วยคีย์ฟรี BYOK`
                      : 'ลองใหม่อีกครั้งด้วยคีย์ฟรี BYOK'}
                  </span>
                </button>
              )}

              {/* Offer Upgrade for instant BYOK refresh & faster cadence */}
              {reason === 'byok_daily_exhausted' && canUpgradeCadence && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    window.dispatchEvent(new CustomEvent('open-subscription-modal', { detail: { tab: 'tiers' } }));
                  }}
                  className="w-full py-2.5 px-4 rounded-2xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Sparkles size={14} />
                  <span>อัปเกรดแพ็กเกจ — รีเฟรชสิทธิ์ BYOK เต็มทันที & ถี่ขึ้น</span>
                </button>
              )}

              {/* Offer BYOK setup if user does not have BYOK yet */}
              {(reason === 'no_byok_credit_confirm' || reason === 'insufficient_credits') && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    window.dispatchEvent(new CustomEvent('open-byok-modal'));
                  }}
                  className="w-full py-2.5 px-4 rounded-2xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Key size={14} />
                  <span>เชื่อมคีย์ฟรี BYOK (ใช้ฟรี {dailyLimit} {meta.unitTh} / {cycleInfo.perCycleUnitThai})</span>
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="w-full py-2.5 px-4 rounded-2xl text-slate-500 hover:text-slate-700 hover:bg-slate-100 font-semibold text-xs transition-colors cursor-pointer"
              >
                ยกเลิก
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>,
    document.body
  );
};

export default ByokQuotaFallbackModal;
