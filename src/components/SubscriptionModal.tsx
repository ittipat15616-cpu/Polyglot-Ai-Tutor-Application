import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  CheckCircle,
  Zap,
  Shield,
  Crown,
  Sparkles,
  Upload,
  CheckCircle2,
  AlertCircle,
  Copy,
  Coins,
  HelpCircle,
  Key,
  Infinity as InfinityIcon,
  Calendar,
  Info,
  XCircle,
  LockOpen,
} from 'lucide-react';
import generatePayload from 'promptpay-qr';
import QRCode from 'qrcode';
import {
  SubscriptionTier,
  BillingCycle,
  LifetimePackageId,
  LifetimePackageConfig,
  TIER_CONFIGS,
  PAID_TIER_IDS,
  LIFETIME_PACKAGES,
  ANNUAL_CYCLES_COUNT,
  getAnnualTierPrice,
  TOPUP_OPTIONS,
  PROMPTPAY_CONFIG,
  UserSubscriptionState,
  isAdminEmail,
  isSuperAdminEmail,
} from '../types/subscription';
import {
  loadUserSubscription,
  upgradeTier,
  getTotalCredits,
  setOwnerTestCredits,
  setOwnerLifetimeFlags,
  getServerTierPrices,
  hasPartnerDiscount,
} from '../services/subscriptionService';
import CountdownTimer from './CountdownTimer';
import { verifyPaymentSlip } from '../services/slipVerification';
import { soundFx } from '../utils/soundEffects';
import { auth } from '../firebase';
import { showConfirm } from './AppDialogProvider';
import { openTutorialGuide } from '../utils/tutorialContext';
import { openLegalModal } from './LegalCenterModal';
import { trackFunnelEvent } from '../services/telemetryService';

interface SubscriptionModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubscriptionUpdated?: (state: UserSubscriptionState) => void;
  initialTab?: 'tiers' | 'lifetime' | 'topup';
}

interface SelectedPaymentItem {
  type: 'tier' | 'lifetime' | 'topup';
  tierId?: 'STARTER' | 'BASIC' | 'PLUS';
  billingCycle?: BillingCycle;
  lifetimePackageId?: LifetimePackageId;
  topupAmount?: number;
  topupCredits?: number;
  price: number;
  title: string;
  subtitle?: string;
}

function formatThaiShortDate(ts?: number | null): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: '2-digit',
    });
  } catch {
    return '-';
  }
}

export default function SubscriptionModal({
  isOpen,
  onClose,
  onSubscriptionUpdated,
  initialTab,
}: SubscriptionModalProps) {
  const [subState, setSubState] = useState<UserSubscriptionState | null>(null);
  const [activeTab, setActiveTab] = useState<'tiers' | 'lifetime' | 'topup'>('tiers');
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('monthly');

  // Selected Payment Item
  const [paymentItem, setPaymentItem] = useState<SelectedPaymentItem | null>(null);

  // QR Code canvas reference
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Upload Slip State
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<{ success: boolean; message: string } | null>(null);
  const [copiedAccount, setCopiedAccount] = useState(false);

  useEffect(() => {
    if (isOpen) {
      if (initialTab) {
        setActiveTab(initialTab);
      }
      setPaymentItem(null);
      setVerifyResult(null);
      refreshState();
      trackFunnelEvent('paywall_open');
    }
  }, [isOpen, initialTab]);

  const refreshState = async () => {
    const s = await loadUserSubscription(true);
    setSubState(s);
    if (onSubscriptionUpdated) onSubscriptionUpdated(s);
  };

  // Generate QR Code when payment item changes
  useEffect(() => {
    if (paymentItem && qrCanvasRef.current) {
      try {
        const payload = generatePayload(PROMPTPAY_CONFIG.phoneNumber, { amount: paymentItem.price });
        QRCode.toCanvas(qrCanvasRef.current, payload, {
          width: 240,
          margin: 2,
          color: {
            dark: '#0f172a',
            light: '#ffffff',
          },
        });
      } catch (e) {
        console.error('Error generating QR payload:', e);
      }
    }
  }, [paymentItem]);

  if (!isOpen) return null;

  const totalCredits = subState ? getTotalCredits(subState) : 0;
  const user = auth.currentUser;
  const isPartner = hasPartnerDiscount();
  const serverTierPrices = getServerTierPrices();
  const isSuperAdmin = Boolean(user && isSuperAdminEmail(user.email));
  const isRegularAdmin = Boolean(user && isAdminEmail(user.email) && !isSuperAdmin);
  const hasLifetimeAllPages = Boolean(subState?.lifetimeAllPages);
  const hasLifetimeByok = Boolean(subState?.lifetimeByokUnlimited);
  const hasBothLifetime = hasLifetimeAllPages && hasLifetimeByok;

  const getTierMonthlyDisplayPrice = (tierKey: SubscriptionTier, fallbackPrice: number) => {
    if (tierKey === 'STARTER' || tierKey === 'BASIC' || tierKey === 'PLUS') {
      return serverTierPrices[tierKey] ?? fallbackPrice;
    }
    return fallbackPrice;
  };

  const promptLoginIfGuest = async (actionText: string): Promise<boolean> => {
    if (user) return true;
    const goLogin = await showConfirm({
      title: 'กรุณาเข้าสู่ระบบก่อน',
      message: `กรุณาเข้าสู่ระบบด้วยบัญชี Google เพื่อ${actionText}`,
      confirmLabel: 'เข้าสู่ระบบด้วย Google',
      cancelLabel: 'ปิด',
      tone: 'info',
    });
    if (goLogin) {
      onClose();
      window.dispatchEvent(new CustomEvent('request-login-modal'));
    }
    return false;
  };

  const handleSelectTier = async (tierKey: SubscriptionTier) => {
    const cfg = TIER_CONFIGS[tierKey];

    if (isSuperAdmin) {
      soundFx.playVictory();
      const targetCycle: BillingCycle =
        tierKey === 'STARTER' || tierKey === 'BASIC' || tierKey === 'PLUS' ? billingCycle : 'monthly';
      const newState = await upgradeTier(tierKey, targetCycle);
      setSubState(newState);
      if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
      return;
    }

    if (tierKey !== 'STARTER' && tierKey !== 'BASIC' && tierKey !== 'PLUS') return;

    const monthlyPrice = getTierMonthlyDisplayPrice(tierKey, cfg.price);
    const finalPrice = billingCycle === 'annual' ? getAnnualTierPrice(monthlyPrice) : monthlyPrice;

    setVerifyResult(null);
    setPaymentItem({
      type: 'tier',
      tierId: tierKey,
      billingCycle,
      price: finalPrice,
      title:
        billingCycle === 'annual'
          ? `สมัครแพ็กเกจ ${cfg.name} รายปี (12 รอบ × 30 วัน)`
          : `สมัครแพ็กเกจ ${cfg.name} รายเดือน (30 วัน)`,
      subtitle:
        billingCycle === 'annual'
          ? `รับ ${cfg.dailyCredits} เครดิตทันที และรีเซ็ตเครดิตเต็มก้อนอัตโนมัติทุก 30 วัน รวม ${ANNUAL_CYCLES_COUNT} รอบ (รวม ${cfg.dailyCredits * ANNUAL_CYCLES_COUNT} เครดิต/ปี • ไม่กระทบเครดิตไม่หมดอายุเดิม)`
          : `รับ ${cfg.dailyCredits} เครดิตทันที ใช้งานได้ 30 วัน (ปลดล็อกทุกหน้า 100%)`,
    });
  };

  const handleSelectLifetime = async (pkg: LifetimePackageConfig) => {
    if (isSuperAdmin) {
      soundFx.playVictory();
      const newState = await setOwnerLifetimeFlags({
        lifetimeAllPages: pkg.grantsAllPages ? true : hasLifetimeAllPages,
        lifetimeByokUnlimited: pkg.grantsByokUnlimited ? true : hasLifetimeByok,
      });
      setSubState(newState);
      if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
      return;
    }

    setVerifyResult(null);
    setPaymentItem({
      type: 'lifetime',
      lifetimePackageId: pkg.id,
      price: pkg.price,
      title: `ซื้อแพ็กเกจตลอดชีพ: ${pkg.name}`,
      subtitle: `จ่ายครั้งเดียวจบ • รับสิทธิ์ถาวรทันที + โบนัส ${pkg.bonusCredits} เครดิตแบบไม่มีวันหมดอายุ`,
    });
  };

  const handleSelectTopup = (opt: (typeof TOPUP_OPTIONS)[0]) => {
    setVerifyResult(null);
    setPaymentItem({
      type: 'topup',
      topupAmount: opt.amount,
      topupCredits: opt.amount + opt.bonus,
      price: opt.amount,
      title: `เติมเครดิต AI ${opt.amount + opt.bonus} เครดิต (ไม่หมดอายุ)`,
      subtitle: 'เครดิตจะถูกเก็บแยกในกระเป๋าไม่หมดอายุ ไม่หายเมื่อรีเซ็ตรอบหรือหมดอายุแพ็กเกจ',
    });
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !paymentItem) return;

    const file = files[0];
    setIsVerifying(true);
    setVerifyResult(null);

    try {
      const res = await verifyPaymentSlip(file, {
        itemType: paymentItem.type,
        tierId: paymentItem.type === 'tier' ? paymentItem.tierId : undefined,
        billingCycle: paymentItem.type === 'tier' ? paymentItem.billingCycle : undefined,
        lifetimePackageId: paymentItem.type === 'lifetime' ? paymentItem.lifetimePackageId : undefined,
        topupAmount: paymentItem.type === 'topup' ? paymentItem.topupAmount : undefined,
      });
      setVerifyResult(res);

      if (res.success) {
        soundFx.playVictory();
        const newState = res.subscription || (await loadUserSubscription(true));
        setSubState(newState);
        if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
      } else {
        soundFx.playWrong('MATCH');
      }
    } catch {
      setVerifyResult({ success: false, message: 'เกิดข้อผิดพลาดในการอ่านสลิป กรุณาลองใหม่อีกครั้ง' });
      soundFx.playWrong('MATCH');
    } finally {
      setIsVerifying(false);
    }
  };

  const copyPromptPayNumber = () => {
    navigator.clipboard.writeText(PROMPTPAY_CONFIG.phoneNumber);
    setCopiedAccount(true);
    setTimeout(() => setCopiedAccount(false), 2000);
  };

  const isAnnualActive =
    subState?.billingCycle === 'annual' &&
    (subState.tier === 'STARTER' || subState.tier === 'BASIC' || subState.tier === 'PLUS');

  const handleOpenTutorial = () => {
    const startKey = paymentItem
      ? 'modal_subscription_payment'
      : activeTab === 'tiers'
      ? 'modal_subscription'
      : 'modal_subscription_lifetime';
    openTutorialGuide(startKey, {
      modalLayer: true,
      topicKeys: ['modal_subscription', 'modal_subscription_lifetime', 'modal_subscription_payment'],
    });
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 backdrop-blur-md overflow-y-auto">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 15 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 15 }}
          className="relative w-full max-w-5xl bg-white rounded-3xl shadow-2xl overflow-hidden my-4 sm:my-6 border border-slate-100 flex flex-col max-h-[92vh]"
        >
          {/* Header */}
          <div className="bg-gradient-to-r from-indigo-600 via-indigo-700 to-purple-800 text-white p-5 sm:p-6 relative shrink-0">
            <div className="absolute top-4 right-4 flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleOpenTutorial}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
                title="แนะนำวิธีใช้หน้าแพ็กเกจและเครดิต"
                aria-label="แนะนำวิธีใช้หน้าแพ็กเกจและเครดิต"
              >
                <HelpCircle size={14} className="shrink-0" />
                <span className="hidden sm:inline">แนะนำวิธีใช้</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-2 text-white/75 hover:text-white hover:bg-white/10 rounded-full transition-all cursor-pointer shrink-0"
                aria-label="ปิดหน้าต่างแพ็กเกจ"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pr-24 sm:pr-40">
              <div>
                <div className="flex items-center gap-2 mb-1 flex-wrap">
                  <Crown className="text-amber-300 shrink-0" size={24} />
                  <h2 className="text-xl sm:text-2xl font-bold">แพ็กเกจสมาชิก • ตลอดชีพ & กระเป๋าเครดิต AI</h2>
                </div>
                <p className="text-indigo-100 text-xs sm:text-sm">
                  เลือกได้ทั้งรายเดือน รายปี (ประหยัด 2 เดือน) แพ็กตลอดชีพจ่ายครั้งเดียวจบ หรือเติมเครดิตไม่หมดอายุ
                </p>

                {/* Active Permanent Perks Summary */}
                {(hasLifetimeAllPages || hasLifetimeByok) && (
                  <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                    {hasLifetimeAllPages && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-amber-400/20 border border-amber-300/40 text-amber-200 text-[11px] font-bold">
                        <LockOpen size={12} /> ปลดล็อกทุกหน้าตลอดชีพ
                      </span>
                    )}
                    {hasLifetimeByok && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-400/20 border border-emerald-300/40 text-emerald-200 text-[11px] font-bold">
                        <Key size={12} /> BYOK คอล & ส่งไฟล์ฟรีตลอดชีพ
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Wallet Summary */}
              {subState && (
                <div
                  id="tutorial-sub-wallet"
                  className="flex items-center gap-3 bg-white/10 backdrop-blur-md border border-white/20 px-4 py-2.5 rounded-2xl shrink-0"
                >
                  <div className="text-right">
                    <div className="text-[11px] text-indigo-200">เครดิตคงเหลือรวม</div>
                    <div className="text-xl font-extrabold text-amber-300 flex items-center justify-end gap-1 tabular-nums">
                      <Zap size={18} /> {totalCredits.toLocaleString()} เครดิต
                    </div>
                  </div>
                  <div className="h-9 w-px bg-white/20" />
                  <div className="text-left text-xs space-y-0.5">
                    <div className="text-indigo-100 tabular-nums">
                      ⚡ {isAnnualActive ? 'รอบรายปี (30 วัน)' : 'แพ็กเกจ (30 วัน)'}:{' '}
                      <span className="font-bold text-white">
                        {subState.dailyCredits}/{subState.maxDailyCredits}
                      </span>
                    </div>
                    {subState.maxDailyCredits > 0 &&
                      subState.expiresAt &&
                      !isRegularAdmin &&
                      !(isSuperAdmin && subState.tier === 'ULTRA') && (
                        <div className="text-[10px] text-indigo-200 flex flex-wrap items-center gap-x-2">
                          <span>
                            หมดอายุ:{' '}
                            <CountdownTimer
                              expiresAt={subState.expiresAt}
                              onExpire={() => loadUserSubscription().then(setSubState)}
                            />
                          </span>
                          {isAnnualActive && subState.nextCreditResetAt && (
                            <span className="text-amber-200 font-semibold">
                              • รีเซ็ตถัดไป {formatThaiShortDate(subState.nextCreditResetAt)}
                            </span>
                          )}
                        </div>
                      )}
                    <div className="text-indigo-100 tabular-nums">
                      💰 ไม่หมดอายุ (เติมเอง/โบนัส):{' '}
                      <span className="font-bold text-emerald-300">{subState.purchasedCredits.toLocaleString()}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 3 Clean Navigation Tabs */}
            <div
              id="tutorial-sub-tabs"
              className="flex flex-wrap gap-1.5 mt-5 bg-black/25 p-1.5 rounded-2xl w-fit max-w-full"
            >
              <button
                type="button"
                onClick={() => {
                  setActiveTab('tiers');
                  setPaymentItem(null);
                }}
                className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'tiers' ? 'bg-white text-indigo-900 shadow-md' : 'text-white/85 hover:text-white'
                }`}
              >
                <Crown size={15} />
                <span>รายเดือน / รายปี</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('lifetime');
                  setPaymentItem(null);
                }}
                className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'lifetime' ? 'bg-white text-indigo-900 shadow-md' : 'text-white/85 hover:text-white'
                }`}
              >
                <InfinityIcon size={15} />
                <span>ตลอดชีพ (จ่ายครั้งเดียว)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('topup');
                  setPaymentItem(null);
                }}
                className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                  activeTab === 'topup' ? 'bg-white text-indigo-900 shadow-md' : 'text-white/85 hover:text-white'
                }`}
              >
                <Coins size={15} />
                <span>เติมเครดิต (ไม่หมดอายุ)</span>
              </button>
            </div>
          </div>

          {/* Main Content Area */}
          <div className="p-5 sm:p-6 overflow-y-auto flex-1 bg-slate-50/60">
            {paymentItem ? (
              /* Payment PromptPay QR Screen */
              <div className="max-w-xl mx-auto bg-white p-6 rounded-3xl border border-slate-200 shadow-lg flex flex-col items-center">
                <div className="flex items-center justify-between w-full mb-4">
                  <button
                    type="button"
                    onClick={() => setPaymentItem(null)}
                    className="text-sm font-semibold text-slate-500 hover:text-indigo-600 flex items-center gap-1 cursor-pointer"
                  >
                    ← เลือกแพ็กเกจอื่น
                  </button>
                  <span className="text-xs font-bold px-3 py-1 bg-emerald-100 text-emerald-800 rounded-full">
                    สแกน QR PromptPay
                  </span>
                </div>

                <h3 className="text-lg font-bold text-slate-800 text-center mb-1">{paymentItem.title}</h3>
                {paymentItem.subtitle && (
                  <p className="text-xs text-slate-500 text-center max-w-md mb-2 leading-relaxed">
                    {paymentItem.subtitle}
                  </p>
                )}
                <div className="text-3xl font-black text-indigo-600 mb-4 tabular-nums">
                  ฿{paymentItem.price.toLocaleString()}.00{' '}
                  <span className="text-sm font-normal text-slate-500">บาท</span>
                </div>

                {/* PromptPay QR Canvas Container */}
                <div
                  id="tutorial-sub-payment-qr"
                  className="p-4 bg-gradient-to-b from-blue-900 to-indigo-950 rounded-2xl flex flex-col items-center shadow-md mb-4 border border-blue-800"
                >
                  <div className="bg-white p-3 rounded-xl shadow-inner mb-2">
                    <canvas ref={qrCanvasRef} width={240} height={240} className="w-56 h-56" />
                  </div>
                  <div className="text-white text-center text-xs font-medium">
                    <div>{PROMPTPAY_CONFIG.accountName}</div>
                    <div className="flex items-center justify-center gap-1 mt-1 text-amber-300 font-mono text-sm font-bold">
                      พร้อมเพย์: {PROMPTPAY_CONFIG.phoneNumber}
                      <button
                        type="button"
                        onClick={copyPromptPayNumber}
                        className="hover:text-white p-1 cursor-pointer"
                        title="คัดลอกเบอร์"
                      >
                        <Copy size={14} />
                      </button>
                    </div>
                    {copiedAccount && <span className="text-[10px] text-emerald-400">คัดลอกเบอร์แล้ว!</span>}
                  </div>
                </div>

                {/* Slip Upload & Verification Section */}
                <div
                  id="tutorial-sub-payment-slip"
                  className="w-full bg-slate-50 p-4 rounded-2xl border border-slate-200 flex flex-col items-center"
                >
                  <div className="text-sm font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <Upload size={16} className="text-indigo-600" /> แนบรูปสลิปเพื่อยืนยันระบบอัตโนมัติ (ฟรี 0฿)
                  </div>
                  <p className="text-xs text-slate-500 text-center mb-3">
                    ระบบจะตรวจสอบยอดโอนตรงตามแพ็กเกจ เช็กสลิปซ้ำ และอัปเดตสิทธิ์ให้บัญชีคุณทันที
                  </p>

                  <label className="w-full cursor-pointer flex flex-col items-center justify-center p-4 border-2 border-dashed border-indigo-300 hover:border-indigo-500 rounded-xl bg-indigo-50/50 hover:bg-indigo-50 transition-all">
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleFileUpload}
                      disabled={isVerifying}
                      className="hidden"
                    />
                    {isVerifying ? (
                      <div className="flex items-center gap-2 text-indigo-700 font-semibold text-sm">
                        <div className="w-4 h-4 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                        กำลังสแกนและตรวจสอบสลิป...
                      </div>
                    ) : (
                      <div className="text-center">
                        <span className="text-indigo-600 font-bold text-sm block">📸 อัปโหลดรูปสลิปโอนเงินที่นี่</span>
                        <span className="text-slate-400 text-xs">รองรับไฟล์ JPG, PNG จากแอปธนาคารทุกแห่ง</span>
                      </div>
                    )}
                  </label>

                  {/* Verification Results Alert */}
                  {verifyResult && (
                    <div
                      className={`mt-4 w-full p-3.5 rounded-xl text-sm font-semibold flex items-start gap-2.5 ${
                        verifyResult.success
                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                          : 'bg-rose-50 text-rose-800 border border-rose-200'
                      }`}
                    >
                      {verifyResult.success ? (
                        <CheckCircle2 className="text-emerald-600 shrink-0 mt-0.5" size={18} />
                      ) : (
                        <AlertCircle className="text-rose-600 shrink-0 mt-0.5" size={18} />
                      )}
                      <div>
                        <div>{verifyResult.message}</div>
                        {verifyResult.success && (
                          <div className="mt-1.5 text-xs font-normal">
                            ระบบอัปเดตสิทธิ์การใช้งานลงในบัญชี Google ของคุณเรียบร้อยแล้ว!
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="mt-4 pt-3 border-t border-slate-100 text-center text-[11px] text-slate-500 leading-relaxed">
                    การชำระเงินถือว่าคุณรับทราบ{' '}
                    <button
                      type="button"
                      onClick={() => openLegalModal('refund')}
                      className="text-indigo-600 hover:underline font-semibold"
                    >
                      นโยบายการคืนเงิน
                    </button>{' '}
                    (ไม่คืนเงินหลังเปิดสิทธิ์ ยกเว้นระบบขัดข้องหรือโอนซ้ำ) และ{' '}
                    <button
                      type="button"
                      onClick={() => openLegalModal('terms')}
                      className="text-indigo-600 hover:underline font-semibold"
                    >
                      ข้อกำหนดการใช้งาน
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div>
                {/* Owner Simulation Panel (Super Admin Only — accessible on Tiers & Lifetime tabs) */}
                {isSuperAdmin && activeTab !== 'topup' && (
                  <div className="mb-5 p-4 rounded-2xl bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 border-2 border-amber-300 shadow-sm space-y-3">
                    <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-amber-500 to-orange-500 text-white flex items-center justify-center font-black text-lg shadow-sm shrink-0">
                          👑
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-black text-sm text-slate-900">
                              แผงควบคุมจำลองแพลน & สิทธิ์ตลอดชีพ (Owner Simulator)
                            </span>
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-amber-200 text-amber-900 border border-amber-300">
                              Owner Only
                            </span>
                          </div>
                          <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                            สลับจำลองรายเดือน/รายปีที่การ์ด หรือเปิด-ปิดสวิตช์สิทธิ์ตลอดชีพด้านล่างเพื่อทดสอบทุกเงื่อนไขได้เหมือนลูกค้าจริง
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            const newState = await setOwnerTestCredits(0, 0);
                            setSubState(newState);
                            if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
                            soundFx.playCorrect('MATCH');
                          }}
                          className="px-2.5 py-1.5 rounded-xl bg-rose-100 hover:bg-rose-200 text-rose-800 border border-rose-300 font-bold text-xs transition-all cursor-pointer"
                        >
                          ⚡ ทดสอบ 0 เครดิต
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const newState = await setOwnerTestCredits(10000);
                            setSubState(newState);
                            if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
                            soundFx.playVictory();
                          }}
                          className="px-2.5 py-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border border-emerald-300 font-bold text-xs transition-all cursor-pointer"
                        >
                          ⚡ เติม 10,000 เครดิต
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const newState = await upgradeTier('TESTING');
                            setSubState(newState);
                            if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
                            soundFx.playCorrect('MATCH');
                          }}
                          className="px-2.5 py-1.5 rounded-xl bg-teal-100 hover:bg-teal-200 text-teal-800 border border-teal-300 font-bold text-xs transition-all cursor-pointer"
                        >
                          🧪 จำลอง Testing 1 เดือน
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await upgradeTier('ULTRA');
                            const finalState = await setOwnerTestCredits(10000);
                            setSubState(finalState);
                            if (onSubscriptionUpdated) onSubscriptionUpdated(finalState);
                            soundFx.playVictory();
                          }}
                          className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white font-extrabold text-xs transition-all flex items-center gap-1 shadow-sm cursor-pointer"
                        >
                          <Crown size={12} />
                          <span>รีเซ็ต Owner VIP</span>
                        </button>
                      </div>
                    </div>

                    {/* Owner Lifetime Flag Toggles */}
                    <div className="pt-2.5 border-t border-amber-200/80 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-bold text-amber-900 mr-1">จำลอง Flag ตลอดชีพ:</span>
                      <button
                        type="button"
                        onClick={async () => {
                          const newState = await setOwnerLifetimeFlags({
                            lifetimeAllPages: !hasLifetimeAllPages,
                          });
                          setSubState(newState);
                          if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
                          soundFx.playCorrect('MATCH');
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
                          hasLifetimeAllPages
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                            : 'bg-white text-slate-700 border-amber-300 hover:bg-amber-100/70'
                        }`}
                      >
                        <LockOpen size={13} />
                        <span>ปลดล็อกทุกหน้าตลอดชีพ: {hasLifetimeAllPages ? 'ON' : 'OFF'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const newState = await setOwnerLifetimeFlags({
                            lifetimeByokUnlimited: !hasLifetimeByok,
                          });
                          setSubState(newState);
                          if (onSubscriptionUpdated) onSubscriptionUpdated(newState);
                          soundFx.playCorrect('MATCH');
                        }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
                          hasLifetimeByok
                            ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                            : 'bg-white text-slate-700 border-amber-300 hover:bg-amber-100/70'
                        }`}
                      >
                        <Key size={13} />
                        <span>BYOK คอลไม่อั้นตลอดชีพ: {hasLifetimeByok ? 'ON' : 'OFF'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {activeTab === 'tiers' ? (
                  /* TAB 1: Monthly / Annual Subscription Plans */
                  <div>
                    {subState?.tier === 'TESTING' && subState.expiresAt && (
                      <div className="mb-4 p-4 rounded-2xl bg-gradient-to-r from-teal-50 to-emerald-50 border border-teal-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-start sm:items-center gap-2.5">
                          <span className="px-2.5 py-1 rounded-lg bg-teal-600 text-white font-bold text-xs shrink-0">
                            ทดลองฟรี 1 เดือน (30 วัน)
                          </span>
                          <div className="text-xs text-teal-950 font-medium">
                            คุณกำลังใช้งานสิทธิ์ทดลองเข้าใช้งานทุกหน้าฟรี (เหลือเวลา{' '}
                            <span className="font-bold text-teal-800 font-mono">
                              <CountdownTimer
                                expiresAt={subState.expiresAt}
                                onExpire={() => loadUserSubscription().then(setSubState)}
                              />
                            </span>
                            )
                          </div>
                        </div>
                        <span className="text-[11px] text-teal-700 font-medium bg-white/70 px-2.5 py-1 rounded-lg border border-teal-100 self-start sm:self-auto">
                          💡 สิทธิ์คอล AI, ส่งไฟล์ฟรีไม่อั้น & รีเฟรชโควตา BYOK ทุกวัน เหมือนแพ็ก Plus ตลอด 30 วัน (ไม่มีเครดิตฟรีแถม)
                        </span>
                      </div>
                    )}

                    {subState?.tier === 'FREE' && subState?.trialUnavailableOnDevice && !isSuperAdmin && (
                      <div className="mb-4 p-3.5 rounded-2xl bg-slate-100/80 border border-slate-200 flex items-start gap-2.5 text-xs text-slate-700">
                        <AlertCircle className="text-slate-500 shrink-0 mt-0.5" size={16} />
                        <div className="leading-relaxed">
                          <span className="font-bold text-slate-900">
                            อุปกรณ์นี้เคยรับสิทธิ์ทดลองฟรี 1 เดือนไปแล้วกับบัญชีอื่น:
                          </span>{' '}
                          คุณยังสามารถใช้งานหลายบัญชีบนเครื่องนี้ได้ตามปกติ โดยบัญชีนี้เริ่มต้นที่{' '}
                          <span className="font-bold text-indigo-700">Free Plan</span> (หรือเลือกอัปเกรดแพ็กเกจ / ตลอดชีพ /
                          เติมเครดิตได้ตลอดเวลา)
                        </div>
                      </div>
                    )}

                    {/* Segmented Monthly / Annual Billing Toggle */}
                    <div
                      id="tutorial-sub-billing-toggle"
                      className="mb-5 bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3"
                    >
                      <div>
                        <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                          <Calendar size={17} className="text-indigo-600" />
                          เลือกรูปแบบแพ็กเกจสมาชิก (ปลดล็อกทุกหน้า + เครดิต AI ทุก 30 วัน)
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {billingCycle === 'annual'
                            ? 'รายปีคิดราคาเพียง 10 เดือน ใช้ยาว 12 รอบ × 30 วัน (360 วัน) • รีเซ็ตเครดิตเต็มก้อนอัตโนมัติทุก 30 วัน โดยเครดิตไม่หมดอายุเดิมไม่หายแน่นอน'
                            : 'รายเดือนจ่ายทีละ 30 วัน รับเครดิตเต็มก้อนทันที และเครดิตไม่หมดอายุที่เติมแยกไว้จะไม่หายเมื่อแพ็กเกจหมดอายุ'}
                        </p>
                      </div>

                      <div className="inline-flex items-center p-1 rounded-xl bg-slate-100 border border-slate-200 shrink-0 self-start md:self-auto">
                        <button
                          type="button"
                          onClick={() => setBillingCycle('monthly')}
                          className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                            billingCycle === 'monthly'
                              ? 'bg-white text-indigo-700 shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          รายเดือน (30 วัน)
                        </button>
                        <button
                          type="button"
                          onClick={() => setBillingCycle('annual')}
                          className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                            billingCycle === 'annual'
                              ? 'bg-indigo-600 text-white shadow-sm'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          <span>รายปี (12 รอบ)</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-black ${
                              billingCycle === 'annual'
                                ? 'bg-amber-300 text-slate-950'
                                : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            ประหยัด 2 เดือน
                          </span>
                        </button>
                      </div>
                    </div>

                    {/* BYOK Promotion Banner */}
                    <div
                      id="tutorial-sub-byok-banner"
                      className="mb-5 p-3.5 rounded-2xl bg-gradient-to-r from-slate-900 via-indigo-950 to-purple-950 text-white flex flex-col sm:flex-row items-center justify-between gap-3 shadow-sm border border-indigo-800/40"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-xl bg-amber-400/20 border border-amber-400/40 flex items-center justify-center text-amber-300 shrink-0">
                          <Key size={18} />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-xs text-white">มี Gemini API Key ส่วนตัว? (โหมด BYOK)</span>
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-400 text-slate-950">
                              Plus / BYOK ตลอดชีพ คอลฟรีไม่อั้น
                            </span>
                          </div>
                          <p className="text-[11px] text-indigo-200/90 mt-0.5">
                            เรตคอล & รอบรีเฟรชโควตา BYOK: Free 1 cr/2 นาที (ทุก 5 วัน) • Starter 1 cr/3 นาที (ทุก 3 วัน) • Basic 1
                            cr/5 นาที (ทุก 2 วัน) • Plus / ทดลอง 1 เดือน / BYOK ตลอดชีพ 0 cr ไม่อั้น (ทุกวัน) — อัปเกรดแล้วรีเฟรชเต็มทันที
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          window.dispatchEvent(new CustomEvent('open-byok-modal'));
                        }}
                        className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-bold text-xs shadow-xs transition-all whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
                      >
                        <Key size={13} />
                        ตั้งค่า API Key
                      </button>
                    </div>

                    {/* 3 Paid Tiers Grid */}
                    <div id="tutorial-sub-tier-grid" className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {PAID_TIER_IDS.map((tierKey) => {
                        const cfg = TIER_CONFIGS[tierKey];
                        const isCurrentTier = subState?.tier === tierKey;
                        const currentUserCycle: BillingCycle =
                          subState?.billingCycle === 'annual' ? 'annual' : 'monthly';
                        const isCurrentExact = isCurrentTier && currentUserCycle === billingCycle;
                        const isRecommended = tierKey === 'BASIC';

                        const baseMonthly = cfg.price;
                        const displayMonthly = getTierMonthlyDisplayPrice(tierKey, baseMonthly);
                        const fullTwelveMonths = displayMonthly * ANNUAL_CYCLES_COUNT;
                        const annualPrice = getAnnualTierPrice(displayMonthly);
                        const annualSavings = fullTwelveMonths - annualPrice;
                        const avgPerMonth = (annualPrice / ANNUAL_CYCLES_COUNT).toFixed(1).replace(/\.0$/, '');
                        const activePrice = billingCycle === 'annual' ? annualPrice : displayMonthly;

                        return (
                          <motion.div
                            key={tierKey}
                            whileHover={{ y: -3 }}
                            className={`bg-white rounded-2xl p-5 border shadow-sm flex flex-col justify-between relative overflow-hidden transition-all ${
                              isCurrentTier
                                ? 'ring-2 ring-indigo-600 border-indigo-500'
                                : isRecommended
                                ? 'border-emerald-400 ring-1 ring-emerald-200 shadow-md'
                                : 'border-slate-200 hover:border-indigo-300'
                            }`}
                          >
                            {isCurrentTier ? (
                              <div className="absolute top-0 right-0 bg-indigo-600 text-white text-[10px] font-bold px-3 py-1 rounded-bl-xl shadow flex items-center gap-1">
                                {isSuperAdmin
                                  ? `👑 จำลอง${currentUserCycle === 'annual' ? 'รายปี' : 'รายเดือน'}`
                                  : `แพ็กปัจจุบัน (${currentUserCycle === 'annual' ? 'รายปี' : 'รายเดือน'})`}
                              </div>
                            ) : isRecommended ? (
                              <div className="absolute top-0 right-0 bg-emerald-600 text-white text-[10px] font-bold px-3 py-1 rounded-bl-xl shadow-xs">
                                ยอดนิยม
                              </div>
                            ) : null}

                            <div>
                              <div className="flex items-center justify-between mb-2">
                                <span className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${cfg.badgeColor}`}>
                                  {cfg.name}
                                </span>
                                {billingCycle === 'annual' && (
                                  <span className="text-[11px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
                                    ประหยัด ฿{annualSavings.toLocaleString()}
                                  </span>
                                )}
                              </div>

                              {/* Price Display */}
                              <div className="my-3 tabular-nums">
                                <div className="flex items-baseline gap-1.5 flex-wrap">
                                  {billingCycle === 'annual' ? (
                                    <>
                                      <span className="line-through text-slate-400 text-base font-bold">
                                        ฿{fullTwelveMonths.toLocaleString()}
                                      </span>
                                      <span className="text-3xl font-black text-slate-900">
                                        ฿{annualPrice.toLocaleString()}
                                      </span>
                                      <span className="text-xs text-slate-500 font-medium">/ ปี (12 รอบ)</span>
                                    </>
                                  ) : (
                                    <>
                                      {isPartner && displayMonthly < baseMonthly ? (
                                        <>
                                          <span className="line-through text-slate-400 text-xl font-bold">
                                            ฿{baseMonthly}
                                          </span>
                                          <span className="text-3xl font-black text-slate-900">฿{displayMonthly}</span>
                                        </>
                                      ) : (
                                        <span className="text-3xl font-black text-slate-900">฿{displayMonthly}</span>
                                      )}
                                      <span className="text-xs text-slate-500 font-medium">/ 30 วัน</span>
                                    </>
                                  )}
                                </div>
                                {billingCycle === 'annual' && (
                                  <div className="text-[11px] font-bold text-indigo-600 mt-0.5">
                                    เฉลี่ยเพียง ฿{avgPerMonth} / เดือน (จ่าย 10 เดือน ใช้ได้ 12 รอบ × 30 วัน)
                                  </div>
                                )}
                              </div>

                              {/* Credits Allocation Box */}
                              <div className="mb-3 px-3 py-2.5 rounded-xl bg-indigo-50/80 border border-indigo-100 text-xs tabular-nums space-y-0.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-indigo-900 font-bold flex items-center gap-1">
                                    <Zap size={14} className="text-amber-500" />
                                    {cfg.dailyCredits} เครดิต / 30 วัน
                                  </span>
                                  <span className="text-indigo-600 font-semibold text-[11px]">
                                    {billingCycle === 'annual'
                                      ? `รวม ${(cfg.dailyCredits * ANNUAL_CYCLES_COUNT).toLocaleString()}/ปี`
                                      : 'อายุ 30 วัน'}
                                  </span>
                                </div>
                                {billingCycle === 'annual' && (
                                  <div className="text-[10px] text-indigo-700/90 leading-snug">
                                    รีเซ็ตเป็น {cfg.dailyCredits} เครดิตอัตโนมัติทุก 30 วัน (ไม่กระทบเครดิตไม่หมดอายุเดิม)
                                  </div>
                                )}
                              </div>

                              <p className="text-xs text-slate-600 mb-4 leading-relaxed">{cfg.description}</p>

                              <div className="space-y-2 border-t border-slate-100 pt-3 mb-5">
                                {cfg.features.map((feat, idx) => (
                                  <div key={idx} className="flex items-start gap-2 text-xs text-slate-700">
                                    <CheckCircle className="text-emerald-500 shrink-0 mt-0.5" size={14} />
                                    <span>{feat}</span>
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div>
                              {isCurrentTier && subState?.expiresAt && !isRegularAdmin && (
                                <div className="mb-2 text-[11px] text-center text-indigo-700 font-semibold bg-indigo-50 rounded-lg py-1 px-2">
                                  เหลือเวลา:{' '}
                                  <span className="font-mono font-bold">
                                    <CountdownTimer
                                      expiresAt={subState.expiresAt}
                                      onExpire={() => loadUserSubscription().then(setSubState)}
                                    />
                                  </span>
                                  {currentUserCycle === 'annual' && subState.nextCreditResetAt && (
                                    <span className="block text-[10px] text-indigo-600">
                                      รีเซ็ตเครดิตรอบถัดไป: {formatThaiShortDate(subState.nextCreditResetAt)}
                                    </span>
                                  )}
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!(await promptLoginIfGuest('เลือกซื้อแพ็กเกจสมาชิก'))) return;
                                  handleSelectTier(tierKey);
                                }}
                                disabled={(isSuperAdmin && isCurrentExact) || !user}
                                className={`w-full py-2.5 px-4 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-1.5 ${
                                  isSuperAdmin && isCurrentExact
                                    ? 'bg-slate-100 text-slate-400 cursor-default'
                                    : !user
                                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                    : isSuperAdmin
                                    ? 'bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white shadow-md hover:shadow-lg active:scale-95 cursor-pointer'
                                    : isRecommended
                                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-md hover:shadow-lg cursor-pointer'
                                    : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-md hover:shadow-lg cursor-pointer'
                                }`}
                              >
                                {isSuperAdmin && isCurrentExact
                                  ? `👑 กำลังจำลอง${billingCycle === 'annual' ? 'รายปี' : 'รายเดือน'}อยู่`
                                  : !user
                                  ? 'กรุณาเข้าสู่ระบบ'
                                  : isSuperAdmin
                                  ? `👑 จำลอง ${cfg.name} (${billingCycle === 'annual' ? 'รายปี' : 'รายเดือน'})`
                                  : isCurrentTier
                                  ? billingCycle === 'annual'
                                    ? `ต่ออายุรายปี +12 รอบ ฿${activePrice.toLocaleString()}`
                                    : `ต่ออายุเพิ่ม +30 วัน ฿${activePrice.toLocaleString()}`
                                  : `สแกนชำระ ฿${activePrice.toLocaleString()}`}
                              </button>
                            </div>
                          </motion.div>
                        );
                      })}
                    </div>

                    {/* Compact Free Plan Overview Card */}
                    {(() => {
                      const freeCfg = TIER_CONFIGS.FREE;
                      const isFreeCurrent = subState?.tier === 'FREE';
                      return (
                        <div
                          className={`mt-5 bg-white rounded-2xl p-4 sm:p-5 border transition-all ${
                            isFreeCurrent ? 'ring-2 ring-indigo-500 border-indigo-400' : 'border-slate-200'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                            <div className="flex items-center gap-2.5 flex-wrap">
                              <span className={`text-xs font-bold px-2.5 py-1 rounded-lg border ${freeCfg.badgeColor}`}>
                                {freeCfg.name}
                              </span>
                              <span className="text-lg font-black text-slate-900">ฟรี (฿0)</span>
                              <span className="text-xs text-slate-500">• ใช้งานฟรีตลอดชีพ ไม่จำกัดเวลา</span>
                            </div>
                            <div className="shrink-0">
                              {isFreeCurrent ? (
                                <span className="inline-flex items-center px-3 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold">
                                  {isSuperAdmin ? '👑 กำลังจำลองใช้อยู่' : 'แพ็กเกจปัจจุบัน'}
                                </span>
                              ) : isSuperAdmin ? (
                                <button
                                  type="button"
                                  onClick={() => handleSelectTier('FREE')}
                                  className="px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 font-bold text-xs transition-all cursor-pointer"
                                >
                                  👑 สลับมาจำลอง Free Plan
                                </button>
                              ) : (
                                <span className="text-xs font-semibold text-slate-400">สิทธิ์พื้นฐานของทุกบัญชี</span>
                              )}
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-3">
                            {freeCfg.features.map((feat, idx) => (
                              <div key={idx} className="flex items-start gap-2 text-xs text-slate-700">
                                <CheckCircle className="text-emerald-500 shrink-0 mt-0.5" size={14} />
                                <span>{feat}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : activeTab === 'lifetime' ? (
                  /* TAB 2: Lifetime One-Time Packages */
                  <div>
                    {/* Clear Comparison Callout */}
                    <div className="mb-5 p-4 rounded-2xl bg-gradient-to-r from-indigo-50 via-white to-amber-50 border border-indigo-200/80 shadow-xs">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                          <InfinityIcon size={18} />
                        </div>
                        <div className="space-y-1 text-xs text-slate-700 leading-relaxed">
                          <div className="font-extrabold text-sm text-slate-900">
                            แพ็กเกจตลอดชีพต่างจากรายเดือน/รายปีอย่างไร?
                          </div>
                          <div>
                            • <strong className="text-indigo-800">แพ็กเกจตลอดชีพ (จ่ายครั้งเดียวจบ):</strong>{' '}
                            ได้สิทธิ์ถาวรตามแพ็กที่เลือก + รับ<strong>เครดิตโบนัสไม่หมดอายุ 1 ก้อนทันที</strong>{' '}
                            (ไม่มีเครดิตรายเดือนเติมเพิ่ม สามารถเติมเครดิตไม่หมดอายุ หรือสมัครรายเดือน/รายปีเสริมภายหลังได้โดยสิทธิ์ตลอดชีพไม่หายไป)
                          </div>
                          <div>
                            • <strong className="text-slate-900">หมายเหตุการซื้อเพิ่มภายหลัง:</strong>{' '}
                            หากเลือกซื้อเฉพาะ <em>ปลดล็อกทุกหน้าตลอดชีพ (฿1,390)</em> ไปก่อน แล้วต้องการเพิ่ม{' '}
                            <em>BYOK คอลไม่อั้นตลอดชีพ</em> ในภายหลัง จะชำระราคาเต็ม <strong>฿1,590</strong>{' '}
                            (พร้อมรับโบนัส +300 เครดิตไม่หมดอายุ) — หากตั้งใจใช้ทั้งคู่ เลือก{' '}
                            <strong className="text-emerald-700">ตลอดชีพครบชุด (฿2,590)</strong> ประหยัดกว่าทันที ฿390!
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 3 Lifetime Package Cards */}
                    <div id="tutorial-sub-lifetime-grid" className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                      {LIFETIME_PACKAGES.map((pkg) => {
                        const isOwned =
                          (pkg.id === 'ALL_PAGES' && hasLifetimeAllPages) ||
                          (pkg.id === 'BYOK_UNLIMITED' && hasLifetimeByok) ||
                          (pkg.id === 'ALL_IN_ONE' && hasBothLifetime);

                        const partialOverlapHint =
                          pkg.id === 'ALL_IN_ONE' && !hasBothLifetime && (hasLifetimeAllPages || hasLifetimeByok)
                            ? hasLifetimeAllPages
                              ? 'คุณมีสิทธิ์ปลดล็อกทุกหน้าแล้ว แนะนำเลือกการ์ด "BYOK คอลไม่อั้นตลอดชีพ (฿1,590)" จะประหยัดกว่า'
                              : 'คุณมีสิทธิ์ BYOK ตลอดชีพแล้ว แนะนำเลือกการ์ด "ปลดล็อกทุกหน้าตลอดชีพ (฿1,390)" จะประหยัดกว่า'
                            : null;

                        const buttonDisabled = (!isSuperAdmin && isOwned) || !user;

                        return (
                          <motion.div
                            key={pkg.id}
                            whileHover={{ y: -3 }}
                            className={`bg-white rounded-2xl p-5 border shadow-sm flex flex-col justify-between relative overflow-hidden transition-all ${
                              isOwned
                                ? 'ring-2 ring-emerald-500 border-emerald-400 bg-emerald-50/20'
                                : pkg.highlight
                                ? 'border-indigo-500 ring-2 ring-indigo-200 shadow-md'
                                : 'border-slate-200 hover:border-indigo-300'
                            }`}
                          >
                            {isOwned ? (
                              <div className="absolute top-0 right-0 bg-emerald-600 text-white text-[10px] font-bold px-3 py-1 rounded-bl-xl shadow-xs">
                                ✓ มีสิทธิ์ตลอดชีพแล้ว
                              </div>
                            ) : pkg.highlight ? (
                              <div className="absolute top-0 right-0 bg-gradient-to-r from-indigo-600 to-purple-600 text-white text-[10px] font-bold px-3 py-1 rounded-bl-xl shadow-xs">
                                คุ้มสุด • ประหยัด ฿390
                              </div>
                            ) : null}

                            <div>
                              <div className="flex items-center gap-2 mb-2">
                                <span
                                  className={`text-[11px] font-bold px-2.5 py-1 rounded-lg border ${
                                    pkg.highlight
                                      ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
                                      : pkg.grantsByokUnlimited
                                      ? 'bg-teal-100 text-teal-800 border-teal-200'
                                      : 'bg-amber-100 text-amber-800 border-amber-200'
                                  }`}
                                >
                                  {pkg.badge}
                                </span>
                              </div>

                              <h4 className="text-base font-extrabold text-slate-900 mt-1">{pkg.name}</h4>

                              <div className="my-3 tabular-nums">
                                <div className="flex items-baseline gap-1.5">
                                  {pkg.highlight && (
                                    <span className="line-through text-slate-400 text-base font-bold">฿2,980</span>
                                  )}
                                  <span className="text-3xl font-black text-slate-900">
                                    ฿{pkg.price.toLocaleString()}
                                  </span>
                                  <span className="text-xs text-slate-500 font-medium">จ่ายครั้งเดียวจบ</span>
                                </div>
                                {pkg.savingsNote && (
                                  <div className="text-[11px] font-bold text-emerald-700 mt-0.5">{pkg.savingsNote}</div>
                                )}
                              </div>

                              {/* Bonus Non-Expiring Credits Box */}
                              <div className="mb-3 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-xs tabular-nums">
                                <span className="text-emerald-900 font-extrabold flex items-center gap-1">
                                  <Sparkles size={14} className="text-emerald-600" />
                                  รับทันที +{pkg.bonusCredits} เครดิต
                                </span>
                                <span className="text-emerald-700 font-bold text-[11px]">ไม่หมดอายุตลอดชีพ</span>
                              </div>

                              <p className="text-xs text-slate-600 mb-3 leading-relaxed">{pkg.description}</p>

                              {/* Included Features */}
                              <div className="space-y-2 border-t border-slate-100 pt-3 mb-3">
                                <div className="text-[11px] font-extrabold text-emerald-800">สิ่งที่คุณได้รับ:</div>
                                {pkg.included.map((item, idx) => (
                                  <div key={idx} className="flex items-start gap-2 text-xs text-slate-700 leading-snug">
                                    <CheckCircle className="text-emerald-500 shrink-0 mt-0.5" size={14} />
                                    <span>{item}</span>
                                  </div>
                                ))}
                              </div>

                              {/* Transparent Limitations */}
                              <div className="space-y-1.5 bg-slate-50 rounded-xl p-3 border border-slate-200/80 mb-4">
                                <div className="text-[11px] font-extrabold text-slate-700 flex items-center gap-1">
                                  <Info size={12} className="text-slate-500" />
                                  ข้อควรทราบก่อนซื้อ:
                                </div>
                                {pkg.limitations.map((lim, idx) => (
                                  <div key={idx} className="flex items-start gap-1.5 text-[11px] text-slate-600 leading-snug">
                                    <XCircle className="text-rose-400 shrink-0 mt-0.5" size={13} />
                                    <span>{lim}</span>
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div>
                              {partialOverlapHint && (
                                <div className="mb-2 p-2 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 font-semibold leading-snug">
                                  💡 {partialOverlapHint}
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!(await promptLoginIfGuest('ซื้อแพ็กเกจตลอดชีพ'))) return;
                                  handleSelectLifetime(pkg);
                                }}
                                disabled={buttonDisabled}
                                className={`w-full py-2.5 px-4 rounded-xl font-bold text-sm transition-all flex items-center justify-center gap-1.5 ${
                                  isOwned && !isSuperAdmin
                                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-200 cursor-default'
                                    : !user
                                    ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                    : isSuperAdmin
                                    ? 'bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white shadow-md cursor-pointer'
                                    : pkg.highlight
                                    ? 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-md hover:shadow-lg cursor-pointer'
                                    : 'bg-slate-900 hover:bg-indigo-700 text-white shadow-sm hover:shadow-md cursor-pointer'
                                }`}
                              >
                                {isOwned && !isSuperAdmin
                                  ? hasBothLifetime
                                    ? 'ปลดล็อกสิทธิ์ตลอดชีพครบแล้ว'
                                    : 'มีสิทธิ์นี้ตลอดชีพแล้ว'
                                  : !user
                                  ? 'กรุณาเข้าสู่ระบบ'
                                  : isSuperAdmin
                                  ? `👑 จำลองเปิดสิทธิ์: ${pkg.name}`
                                  : `สแกนชำระ ฿${pkg.price.toLocaleString()}`}
                              </button>
                            </div>
                          </motion.div>
                        );
                      })}
                    </div>

                    {/* Fair-Use & BYOK Transparency Box */}
                    <div className="mt-5 p-4 rounded-2xl bg-slate-100 border border-slate-200 text-xs text-slate-700 space-y-1.5 leading-relaxed">
                      <div className="font-extrabold text-slate-900 flex items-center gap-1.5">
                        <Shield size={15} className="text-indigo-600" />
                        เงื่อนไขและความโปร่งใสของแพ็กเกจตลอดชีพ (Fair-Use & BYOK Notice)
                      </div>
                      <div>
                        1. <strong>ความหมายของสิทธิ์ตลอดชีพ:</strong> ผูกกับบัญชี Google ที่สั่งซื้อตลอดอายุการเปิดให้บริการของแอปพลิเคชัน
                        Polyglot AI Tutor (ไม่สามารถโอนสิทธิ์ข้ามบัญชีได้) และสิทธิ์จะยังคงอยู่ถาวรแม้คุณจะสมัครหรือยกเลิกแพ็กเกจรายเดือน/รายปีในอนาคต
                      </div>
                      <div>
                        2. <strong>เงื่อนไขโหมด BYOK (API Key ส่วนตัว):</strong> สิทธิ์ BYOK คอลไม่อั้นตลอดชีพคือการยกเว้นค่าเครดิตฝั่งแอป
                        (0 เครดิต) ตลอดชีพสำหรับทั้ง 4 โหมดคอลสด การส่งรูป/ไฟล์ในคอล และรับรอบรีเฟรชโควตา BYOK ทุกวัน (ส่วนแพ็กปลดล็อกทุกหน้าตลอดชีพ ฿1,390 เพียงอย่างเดียวจะนับรอบรีเฟรช BYOK แบบ Free Plan ทุก 5 วัน) ทั้งนี้โควตาและความเร็วของ API Key ขึ้นอยู่กับนโยบายของ
                        Google AI Studio / Google Cloud ที่ผู้ใช้เชื่อมต่ออยู่ในขณะนั้น
                      </div>
                      <div>
                        3. <strong>เครดิตโบนัสไม่หมดอายุ:</strong> เครดิตโบนัส (+200 / +300 / +500 เครดิต) ถูกเก็บในกระเป๋าเครดิตไม่หมดอายุแยกต่างหาก
                        จะไม่ถูกลบหรือรีเซ็ตเมื่อมีการเปลี่ยนแพ็กเกจหรือครบรอบรายเดือน/รายปี
                      </div>
                    </div>
                  </div>
                ) : (
                  /* TAB 3: Topup Credits Store */
                  <div className="max-w-3xl mx-auto">
                    <div className="text-center mb-6">
                      <h3 className="text-xl font-bold text-slate-800">เติมเครดิต AI แยก (ไม่มีวันหมดอายุ)</h3>
                      <p className="text-sm text-slate-500 mt-1">
                        คอลเสียง (ปิดกล้อง) 1 เครดิต / 30 วิ | วิดีโอคอล (เปิดกล้อง) 3 เครดิต / 30 วิ | ส่งรูปภาพ หรือ
                        ตรวจข้อสอบ 3 เครดิต / ครั้ง | ใส่ซับวิดีโอ AI 5 เครดิต / ครั้ง
                      </p>
                      <p className="text-xs text-emerald-700 font-semibold mt-1.5">
                        💡 โหมด BYOK ช่วยประหยัดเครดิตและรับโควตา AI ฟรีตามแพ็กเกจ: Free 1 cr/2 นาที (รีเฟรชทุก 5 วัน) • Starter 1 cr/3 นาที (ทุก 3 วัน) • Basic 1
                        cr/5 นาที (ทุก 2 วัน) • Plus / ทดลอง 1 เดือน / BYOK ตลอดชีพ ฟรีไม่อั้น (รีเฟรชทุกวัน)
                      </p>
                    </div>

                    <div id="tutorial-sub-topup-grid" className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {TOPUP_OPTIONS.map((opt, idx) => (
                        <motion.div
                          key={idx}
                          whileHover={user ? { scale: 1.02 } : {}}
                          onClick={async () => {
                            if (!(await promptLoginIfGuest('เติมเครดิต AI'))) return;
                            handleSelectTopup(opt);
                          }}
                          className={`bg-white p-5 rounded-2xl border transition-all flex items-center justify-between ${
                            !user
                              ? 'border-slate-200 opacity-60 cursor-not-allowed'
                              : 'border-slate-200 hover:border-indigo-500 shadow-sm hover:shadow-md cursor-pointer'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div className="p-3 bg-amber-100 text-amber-700 rounded-2xl font-bold">
                              <Coins size={24} />
                            </div>
                            <div>
                              <div className="text-base font-extrabold text-slate-900 tabular-nums">
                                {opt.amount + opt.bonus} เครดิต
                              </div>
                              {opt.bonus > 0 && (
                                <span className="text-xs font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                                  แถมฟรี +{opt.bonus} เครดิต!
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-right tabular-nums">
                            <div className="text-xl font-black text-indigo-600">฿{opt.amount}</div>
                            <span className="text-[11px] text-slate-400">สแกน QR จ่าย</span>
                          </div>
                        </motion.div>
                      ))}
                    </div>

                    {/* Explanation Card */}
                    <div
                      id="tutorial-sub-topup-order"
                      className="mt-8 bg-indigo-50/70 p-5 rounded-2xl border border-indigo-100 text-xs text-indigo-900 space-y-2 leading-relaxed"
                    >
                      <div className="font-bold text-sm text-indigo-950 flex items-center gap-1.5">
                        <HelpCircle size={16} /> ลำดับการหักเครดิตและความปลอดภัยของกระเป๋าเครดิต:
                      </div>
                      <div>
                        1. ระบบจะหักจาก{' '}
                        <span className="font-bold text-indigo-700">
                          เครดิตแพ็กเกจรายเดือน/รายปี (รีเซ็ตทุก 30 วัน)
                        </span>{' '}
                        ก่อนเสมอ เพื่อให้คุณใช้สิทธิ์รอบเดือนได้คุ้มที่สุด
                      </div>
                      <div>
                        2. เมื่อเครดิตแพ็กเกจหมด ระบบจึงจะมาหักจาก{' '}
                        <span className="font-bold text-emerald-700">กระเป๋าเครดิตไม่หมดอายุ (เติมเอง + โบนัสตลอดชีพ)</span>
                      </div>
                      <div>
                        3. เครดิตไม่หมดอายุถูกเก็บแยกกระเป๋าอย่างเด็ดขาด{' '}
                        <span className="font-bold">ไม่มีวันถูกลบหรือหาย</span> ไม่ว่าจะตอนรีเซ็ตรอบ 30 วันของรายปี
                        หรือตอนแพ็กเกจรายเดือน/รายปีหมดอายุ
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Commercial Transparency & Legal Footer */}
            <div className="mt-6 pt-4 border-t border-slate-200 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
              <button
                type="button"
                onClick={() => openLegalModal('refund')}
                className="hover:text-indigo-600 hover:underline font-semibold"
              >
                นโยบายการคืนเงิน
              </button>
              <span className="text-slate-300">·</span>
              <button
                type="button"
                onClick={() => openLegalModal('terms')}
                className="hover:text-indigo-600 hover:underline font-semibold"
              >
                ข้อกำหนดการใช้งาน
              </button>
              <span className="text-slate-300">·</span>
              <button
                type="button"
                onClick={() => openLegalModal('privacy')}
                className="hover:text-indigo-600 hover:underline font-semibold"
              >
                ความเป็นส่วนตัว (PDPA)
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
