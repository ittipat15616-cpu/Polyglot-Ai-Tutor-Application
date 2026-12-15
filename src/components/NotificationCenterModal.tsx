import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BookMarked,
  CheckCircle2,
  Clock,
  Crown,
  FileText,
  Loader2,
  Printer,
  Receipt,
  RefreshCw,
  Shield,
  X,
} from 'lucide-react';
import { UserProfile } from './LoginArea';
import {
  isAdminEmail,
  isSuperAdminEmail,
  TIER_CONFIGS,
  UserSubscriptionState,
} from '../types/subscription';
import { DigitalReceipt, fetchMyReceipts } from '../services/telemetryService';
import { openLegalModal } from './LegalCenterModal';

interface NotificationCenterModalProps {
  user: UserProfile | null;
  subscription: UserSubscriptionState | null;
  dueWordbookCount: number;
  onOpenSubscription: () => void;
  onNavigateTab: (tab: string) => void;
}

interface InAppAlertItem {
  id: string;
  tone: 'danger' | 'warning' | 'info';
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

function formatThaiDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

function formatThaiDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return '-';
  }
}

export const NotificationCenterModal: React.FC<NotificationCenterModalProps> = ({
  user,
  subscription,
  dueWordbookCount,
  onOpenSubscription,
  onNavigateTab,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'alerts' | 'receipts'>('alerts');
  const [receipts, setReceipts] = useState<DigitalReceipt[]>([]);
  const [loadingReceipts, setLoadingReceipts] = useState(false);
  const [receiptsLoadedOnce, setReceiptsLoadedOnce] = useState(false);
  const [receiptsError, setReceiptsError] = useState<string | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<DigitalReceipt | null>(null);
  const [readIds, setReadIds] = useState<string[]>([]);

  const storageKey = user?.uid ? `polyglot_notif_read_v1_${user.uid}` : '';

  useEffect(() => {
    if (!storageKey) {
      setReadIds([]);
      setReceipts([]);
      setReceiptsLoadedOnce(false);
      setSelectedReceipt(null);
      return;
    }
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      setReadIds(Array.isArray(parsed) ? parsed : []);
    } catch {
      setReadIds([]);
    }
  }, [storageKey]);

  const markAllRead = useCallback(
    (ids: string[]) => {
      if (!storageKey || ids.length === 0) return;
      setReadIds((prev) => {
        const merged = Array.from(new Set([...prev, ...ids])).slice(-40);
        try {
          window.localStorage.setItem(storageKey, JSON.stringify(merged));
        } catch {
          // ignore storage quota errors
        }
        return merged;
      });
    },
    [storageKey]
  );

  const loadReceipts = useCallback(async () => {
    if (!user?.uid) return;
    setLoadingReceipts(true);
    setReceiptsError(null);
    try {
      const list = await fetchMyReceipts();
      setReceipts(list);
      setReceiptsLoadedOnce(true);
    } catch (err: any) {
      setReceiptsError(err?.message || 'ไม่สามารถโหลดประวัติใบเสร็จได้');
    } finally {
      setLoadingReceipts(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    if (isOpen && activeTab === 'receipts' && !receiptsLoadedOnce && !loadingReceipts) {
      void loadReceipts();
    }
  }, [isOpen, activeTab, receiptsLoadedOnce, loadingReceipts, loadReceipts]);

  const alerts = useMemo<InAppAlertItem[]>(() => {
    if (!user) return [];
    const list: InAppAlertItem[] = [];
    const now = Date.now();
    const isInfiniteAdmin =
      (isSuperAdminEmail(user.email) && subscription?.tier === 'ULTRA') ||
      (isAdminEmail(user.email) && !isSuperAdminEmail(user.email));

    if (
      subscription &&
      subscription.tier !== 'FREE' &&
      !isInfiniteAdmin &&
      typeof subscription.expiresAt === 'number' &&
      subscription.expiresAt > 0
    ) {
      const msLeft = subscription.expiresAt - now;
      const daysLeft = Math.ceil(msLeft / (24 * 60 * 60 * 1000));
      const tierName = TIER_CONFIGS[subscription.tier]?.name || subscription.tier;

      if (msLeft <= 0) {
        list.push({
          id: `sub_expired_${Math.floor(subscription.expiresAt / 86400000)}`,
          tone: 'danger',
          title: `แพ็กเกจ ${tierName} หมดอายุแล้ว`,
          description: `สิทธิ์แพ็กเกจของคุณสิ้นสุดเมื่อ ${formatThaiDate(subscription.expiresAt)} ต่ออายุเพื่อใช้งานทุกฟีเจอร์ต่อเนื่องได้ทันที`,
          actionLabel: 'ต่ออายุทันที',
          onAction: () => {
            setIsOpen(false);
            onOpenSubscription();
          },
        });
      } else if (daysLeft <= 3) {
        list.push({
          id: `sub_expiring_${Math.floor(subscription.expiresAt / 86400000)}_${daysLeft}`,
          tone: 'warning',
          title: `แพ็กเกจ ${tierName} จะหมดอายุในอีก ${daysLeft} วัน`,
          description: `จะครบกำหนดวันที่ ${formatThaiDate(subscription.expiresAt)} คุณสามารถต่ออายุล่วงหน้าเพื่อให้สิทธิ์ใช้งานไม่สะดุด`,
          actionLabel: 'ต่ออายุล่วงหน้า',
          onAction: () => {
            setIsOpen(false);
            onOpenSubscription();
          },
        });
      }
    }

    if (dueWordbookCount > 0) {
      const todayTag = new Date().toISOString().slice(0, 10);
      list.push({
        id: `wordbook_due_${todayTag}`,
        tone: 'info',
        title: `มีคำศัพท์ครบกำหนดทบทวน ${dueWordbookCount.toLocaleString()} คำ`,
        description: 'การทบทวนตามรอบ SRS ช่วยให้จำคำศัพท์ได้แม่นยำขึ้นในระยะยาว',
        actionLabel: 'ไปทบทวนตอนนี้',
        onAction: () => {
          setIsOpen(false);
          onNavigateTab('study_hub');
        },
      });
    }

    return list;
  }, [user, subscription, dueWordbookCount, onOpenSubscription, onNavigateTab]);

  const unreadCount = useMemo(
    () => alerts.filter((a) => !readIds.includes(a.id)).length,
    [alerts, readIds]
  );

  const handleOpen = () => {
    setIsOpen(true);
    if (alerts.length > 0) {
      markAllRead(alerts.map((a) => a.id));
    }
  };

  if (!user) return null;

  return (
    <>
      {/* Header Trigger Button */}
      <button
        type="button"
        onClick={handleOpen}
        className="relative p-2 rounded-xl bg-white hover:bg-indigo-50 border border-slate-200 text-slate-600 hover:text-indigo-700 transition-colors"
        title="ศูนย์แจ้งเตือนและใบเสร็จดิจิทัล"
        aria-label="ศูนย์แจ้งเตือนและใบเสร็จดิจิทัล"
      >
        <Bell size={16} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center tabular-nums shadow-xs">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {/* Main Modal */}
      {isOpen && (
        <div
          className="fixed inset-0 z-[115] bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 print:bg-white print:p-0 print:block"
          onClick={() => {
            if (selectedReceipt) {
              setSelectedReceipt(null);
            } else {
              setIsOpen(false);
            }
          }}
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl max-h-[88vh] flex flex-col overflow-hidden print:shadow-none print:border-0 print:max-w-none print:max-h-none"
            onClick={(e) => e.stopPropagation()}
          >
            {selectedReceipt ? (
              /* Printable Digital Receipt View */
              <div className="flex flex-col h-full">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 print:hidden">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center">
                      <Receipt size={18} />
                    </div>
                    <div>
                      <h2 className="text-sm font-black text-slate-900">ใบเสร็จรับเงินดิจิทัล</h2>
                      <p className="text-xs text-slate-500 font-mono">{selectedReceipt.receiptNo}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors"
                    >
                      <Printer size={14} />
                      <span>พิมพ์ / บันทึก PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedReceipt(null)}
                      className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                      aria-label="ย้อนกลับ"
                    >
                      <X size={18} />
                    </button>
                  </div>
                </div>

                <div className="p-6 sm:p-8 overflow-y-auto space-y-6">
                  {/* Receipt Brand Header */}
                  <div className="flex items-start justify-between gap-4 pb-5 border-b border-slate-200">
                    <div>
                      <div className="text-lg font-black text-slate-900 tracking-tight">
                        Polyglot AI Tutor
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        ใบเสร็จรับเงินอิเล็กทรอนิกส์ (Digital Receipt)
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        อีเมลติดต่อ: ittipat15616@gmail.com
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                        <CheckCircle2 size={13} />
                        ชำระเงินสำเร็จ
                      </span>
                      <div className="text-xs font-mono font-bold text-slate-700 mt-2">
                        {selectedReceipt.receiptNo}
                      </div>
                    </div>
                  </div>

                  {/* Customer & Transaction Metadata */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                      <div className="text-slate-400 font-bold uppercase tracking-wide text-[10px]">
                        ผู้ชำระเงิน
                      </div>
                      <div className="font-bold text-slate-900">
                        {selectedReceipt.userName || user.name}
                      </div>
                      <div className="text-slate-600 break-all">
                        {selectedReceipt.userEmail || user.email}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                      <div className="text-slate-400 font-bold uppercase tracking-wide text-[10px]">
                        ข้อมูลธุรกรรม
                      </div>
                      <div className="text-slate-700">
                        วันที่ออกใบเสร็จ:{' '}
                        <span className="font-bold text-slate-900 tabular-nums">
                          {formatThaiDateTime(selectedReceipt.verifiedAt)}
                        </span>
                      </div>
                      <div className="text-slate-700">
                        เลขอ้างอิงสลิป:{' '}
                        <span className="font-mono font-semibold text-slate-900 break-all">
                          {selectedReceipt.extractedRef || selectedReceipt.transRef}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Line Item Table */}
                  <div className="rounded-xl border border-slate-200 overflow-hidden">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="text-left font-bold px-4 py-2.5">รายการ</th>
                          <th className="text-right font-bold px-4 py-2.5">จำนวนเงิน</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        <tr>
                          <td className="px-4 py-3.5">
                            <div className="font-bold text-slate-900">
                              {selectedReceipt.packageLabel}
                            </div>
                            {selectedReceipt.creditsGranted > 0 && (
                              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                ได้รับเครดิต +{selectedReceipt.creditsGranted.toLocaleString()} เครดิต
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-right font-bold text-slate-900 tabular-nums">
                            ฿{selectedReceipt.amount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                          </td>
                        </tr>
                      </tbody>
                      <tfoot className="bg-slate-50 border-t border-slate-200">
                        <tr>
                          <td className="px-4 py-3 font-black text-slate-900">ยอดชำระสุทธิ (THB)</td>
                          <td className="px-4 py-3 text-right text-base font-black text-indigo-700 tabular-nums">
                            ฿{selectedReceipt.amount.toLocaleString('th-TH', { minimumFractionDigits: 2 })}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  <p className="text-[11px] text-slate-400 text-center leading-relaxed">
                    เอกสารนี้สร้างขึ้นโดยอัตโนมัติจากระบบ Polyglot AI Tutor เพื่อใช้เป็นหลักฐานการชำระเงินออนไลน์
                    (ชำระผ่าน PromptPay QR)
                  </p>
                </div>
              </div>
            ) : (
              /* Main Notification & Receipts Tabs */
              <>
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-700 flex items-center justify-center">
                      <Bell size={18} />
                    </div>
                    <div>
                      <h2 className="text-base font-black text-slate-900">ศูนย์แจ้งเตือนและใบเสร็จ</h2>
                      <p className="text-xs text-slate-500 truncate max-w-[260px]">
                        {user.email}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
                    aria-label="ปิดหน้าต่าง"
                  >
                    <X size={18} />
                  </button>
                </div>

                {/* Segmented Tabs */}
                <div className="px-5 pt-3 border-b border-slate-200 flex items-center gap-2 shrink-0 bg-slate-50/70">
                  <button
                    type="button"
                    onClick={() => setActiveTab('alerts')}
                    className={`px-3.5 py-2 text-xs font-bold border-b-2 transition-colors flex items-center gap-1.5 ${
                      activeTab === 'alerts'
                        ? 'border-indigo-600 text-indigo-700'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Bell size={14} />
                    <span>การแจ้งเตือน</span>
                    {alerts.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md bg-indigo-100 text-indigo-700 text-[10px] font-black tabular-nums">
                        {alerts.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('receipts')}
                    className={`px-3.5 py-2 text-xs font-bold border-b-2 transition-colors flex items-center gap-1.5 ${
                      activeTab === 'receipts'
                        ? 'border-indigo-600 text-indigo-700'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <Receipt size={14} />
                    <span>ใบเสร็จดิจิทัลของฉัน</span>
                  </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-5 space-y-3">
                  {activeTab === 'alerts' ? (
                    <>
                      {alerts.length === 0 ? (
                        <div className="py-10 text-center space-y-2">
                          <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center mx-auto">
                            <CheckCircle2 size={24} />
                          </div>
                          <div className="text-sm font-bold text-slate-800">
                            ไม่มีการแจ้งเตือนเร่งด่วนในขณะนี้
                          </div>
                          <p className="text-xs text-slate-500">
                            สถานะบัญชีและแผนการใช้งานของคุณเป็นปกติครับ
                          </p>
                        </div>
                      ) : (
                        alerts.map((item) => (
                          <div
                            key={item.id}
                            className={`p-4 rounded-2xl border flex items-start justify-between gap-3 ${
                              item.tone === 'danger'
                                ? 'bg-rose-50/80 border-rose-200'
                                : item.tone === 'warning'
                                ? 'bg-amber-50/80 border-amber-200'
                                : 'bg-indigo-50/70 border-indigo-200'
                            }`}
                          >
                            <div className="flex items-start gap-3 min-w-0">
                              <div
                                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                                  item.tone === 'danger'
                                    ? 'bg-rose-100 text-rose-700'
                                    : item.tone === 'warning'
                                    ? 'bg-amber-100 text-amber-700'
                                    : 'bg-indigo-100 text-indigo-700'
                                }`}
                              >
                                {item.tone === 'info' ? (
                                  <BookMarked size={18} />
                                ) : (
                                  <AlertTriangle size={18} />
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="text-sm font-bold text-slate-900">{item.title}</div>
                                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                                  {item.description}
                                </p>
                              </div>
                            </div>
                            {item.actionLabel && item.onAction && (
                              <button
                                type="button"
                                onClick={item.onAction}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition-colors ${
                                  item.tone === 'danger'
                                    ? 'bg-rose-600 hover:bg-rose-700 text-white'
                                    : item.tone === 'warning'
                                    ? 'bg-amber-600 hover:bg-amber-700 text-white'
                                    : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                                }`}
                              >
                                {item.actionLabel}
                              </button>
                            )}
                          </div>
                        ))
                      )}

                      {/* Account Status Summary Row */}
                      <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                        <div className="flex items-center gap-2">
                          <Crown size={14} className="text-amber-500" />
                          <span>
                            แผนปัจจุบัน:{' '}
                            <strong className="text-slate-900">
                              {subscription ? TIER_CONFIGS[subscription.tier]?.name : 'Free'}
                            </strong>
                            {subscription?.expiresAt && subscription.tier !== 'FREE' && (
                              <span className="text-slate-400">
                                {' '}
                                · หมดอายุ {formatThaiDate(subscription.expiresAt)}
                              </span>
                            )}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setIsOpen(false);
                            openLegalModal('account');
                          }}
                          className="inline-flex items-center gap-1 text-indigo-600 hover:underline font-bold"
                        >
                          <Shield size={13} />
                          <span>PDPA / จัดการบัญชี</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    /* Digital Receipts Tab */
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-500">
                          ประวัติการชำระเงินที่ได้รับการยืนยันแล้ว
                        </span>
                        <button
                          type="button"
                          onClick={() => void loadReceipts()}
                          disabled={loadingReceipts}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-bold text-slate-600 disabled:opacity-50"
                        >
                          <RefreshCw size={12} className={loadingReceipts ? 'animate-spin' : ''} />
                          <span>รีเฟรช</span>
                        </button>
                      </div>

                      {loadingReceipts ? (
                        <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-500 text-xs">
                          <Loader2 size={22} className="animate-spin text-indigo-600" />
                          <span>กำลังโหลดใบเสร็จดิจิทัล...</span>
                        </div>
                      ) : receiptsError ? (
                        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 flex items-center justify-between gap-2">
                          <span>{receiptsError}</span>
                          <button
                            type="button"
                            onClick={() => void loadReceipts()}
                            className="px-2.5 py-1 rounded-lg bg-white border border-rose-200 font-bold text-rose-700 hover:bg-rose-100"
                          >
                            ลองใหม่
                          </button>
                        </div>
                      ) : receipts.length === 0 ? (
                        <div className="py-10 text-center space-y-2">
                          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
                            <FileText size={22} />
                          </div>
                          <div className="text-sm font-bold text-slate-800">ยังไม่มีประวัติใบเสร็จ</div>
                          <p className="text-xs text-slate-500">
                            เมื่อคุณอัปเกรดแพ็กเกจหรือเติมเครดิต ใบเสร็จดิจิทัลจะแสดงที่นี่โดยอัตโนมัติ
                          </p>
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 overflow-hidden">
                          {receipts.map((rc) => (
                            <button
                              key={`${rc.receiptNo}_${rc.transRef}`}
                              type="button"
                              onClick={() => setSelectedReceipt(rc)}
                              className="w-full p-4 bg-white hover:bg-slate-50 transition-colors flex items-center justify-between gap-3 text-left"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-bold text-slate-900 truncate">
                                    {rc.packageLabel}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mt-1">
                                  <span className="font-mono">{rc.receiptNo}</span>
                                  <span>·</span>
                                  <Clock size={11} />
                                  <span className="tabular-nums">{formatThaiDateTime(rc.verifiedAt)}</span>
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="text-sm font-black text-indigo-700 tabular-nums">
                                  ฿{rc.amount.toLocaleString('th-TH')}
                                </div>
                                <div className="text-[11px] font-bold text-indigo-600 mt-0.5">
                                  ดูใบเสร็จ →
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default NotificationCenterModal;
