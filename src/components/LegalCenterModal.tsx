import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Loader2,
  Receipt,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { auth } from '../firebase';
import { deleteMyAccountPermanently } from '../services/telemetryService';

export type LegalTab = 'privacy' | 'terms' | 'refund' | 'account';

const OPEN_LEGAL_EVENT = 'polyglot_open_legal_modal';

export function openLegalModal(tab: LegalTab = 'privacy'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_LEGAL_EVENT, { detail: { tab } }));
}

interface LegalCenterModalProps {
  onAccountDeleted?: () => void;
}

const CONFIRM_PHRASE = 'ลบบัญชีของฉัน';

export const LegalCenterModal: React.FC<LegalCenterModalProps> = ({ onAccountDeleted }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<LegalTab>('privacy');
  const [confirmInput, setConfirmInput] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteSuccess, setDeleteSuccess] = useState(false);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: LegalTab }>).detail;
      setActiveTab(detail?.tab || 'privacy');
      setConfirmInput('');
      setDeleteError(null);
      setDeleteSuccess(false);
      setIsOpen(true);
    };
    window.addEventListener(OPEN_LEGAL_EVENT, handler);
    return () => window.removeEventListener(OPEN_LEGAL_EVENT, handler);
  }, []);

  if (!isOpen) return null;

  const currentUser = auth.currentUser;
  const canSubmitDelete =
    Boolean(currentUser) && confirmInput.trim() === CONFIRM_PHRASE && !isDeleting;

  const handleConfirmDelete = async () => {
    if (!canSubmitDelete) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await deleteMyAccountPermanently(confirmInput.trim());
      setDeleteSuccess(true);
      onAccountDeleted?.();
      window.setTimeout(() => {
        setIsOpen(false);
        window.location.reload();
      }, 1800);
    } catch (err: any) {
      setDeleteError(err?.message || 'ไม่สามารถลบบัญชีได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setIsDeleting(false);
    }
  };

  const tabs: Array<{ id: LegalTab; label: string; icon: React.ComponentType<{ size?: number }> }> = [
    { id: 'privacy', label: 'ความเป็นส่วนตัว (PDPA)', icon: ShieldCheck },
    { id: 'terms', label: 'ข้อกำหนดการใช้งาน', icon: FileText },
    { id: 'refund', label: 'นโยบายคืนเงิน', icon: Receipt },
    { id: 'account', label: 'จัดการข้อมูล / ลบบัญชี', icon: Trash2 },
  ];

  return (
    <div
      className="fixed inset-0 z-[120] bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={() => !isDeleting && setIsOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[88vh] bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-lg font-bold text-slate-900">ศูนย์กฎหมาย ความเป็นส่วนตัว และสิทธิ์ผู้ใช้</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              อัปเดตล่าสุด ธันวาคม 2569 · Polyglot AI Language Tutor
            </p>
          </div>
          <button
            type="button"
            disabled={isDeleting}
            onClick={() => setIsOpen(false)}
            aria-label="ปิดหน้าต่าง"
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Segmented Tab Bar */}
        <div className="px-5 sm:px-6 py-2.5 border-b border-slate-200 bg-slate-50/70 flex items-center gap-1.5 overflow-x-auto no-scrollbar shrink-0">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? tab.id === 'account'
                      ? 'bg-rose-600 text-white shadow-2xs'
                      : 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white'
                }`}
              >
                <Icon size={14} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 text-sm text-slate-700 leading-relaxed space-y-5">
          {activeTab === 'privacy' && (
            <div className="space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h3 className="text-base font-bold text-slate-900">
                  นโยบายคุ้มครองข้อมูลส่วนบุคคล (PDPA)
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  จัดทำขึ้นตามพระราชบัญญัติคุ้มครองข้อมูลส่วนบุคคล พ.ศ. 2562 (PDPA)
                </p>
              </div>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">1. ข้อมูลที่เราจัดเก็บ</h4>
                <ul className="list-disc pl-5 space-y-1 text-slate-600">
                  <li>
                    <span className="font-semibold text-slate-800">ข้อมูลบัญชีผู้ใช้:</span> ชื่อที่แสดง อีเมล และรูปโปรไฟล์จากบัญชี Google ที่คุณใช้เข้าสู่ระบบ
                  </li>
                  <li>
                    <span className="font-semibold text-slate-800">ข้อมูลการเรียนรู้:</span> ประวัติบทเรียน คำศัพท์ในสมุดเรียน คะแนนแบบทดสอบ ประวัติการสนทนากับ AI และเพลงคาราโอเกะที่คุณบันทึกส่วนตัว
                  </li>
                  <li>
                    <span className="font-semibold text-slate-800">ข้อมูลเสียงพูด (ไมโครโฟน):</span> ใช้ประมวลผลชั่วคราวสำหรับการฝึกออกเสียง วิดีโอคอล AI และ Roleplay โดยไม่จัดเก็บไฟล์เสียงดิบถาวรบนเซิร์ฟเวอร์
                  </li>
                  <li>
                    <span className="font-semibold text-slate-800">ข้อมูลการชำระเงิน:</span> เก็บเฉพาะข้อมูลอ้างอิงธุรกรรม วันที่ เวลา และยอดเงินเพื่อยืนยันสิทธิ์และออกใบเสร็จดิจิทัล โดยไม่เก็บรูปสลิปต้นฉบับไว้ในฐานข้อมูล
                  </li>
                  <li>
                    <span className="font-semibold text-slate-800">คีย์ BYOK (กรณีผู้ใช้เชื่อมต่อเอง):</span> จัดเก็บแยกเฉพาะบัญชีของคุณเพื่อใช้เรียกใช้งานโมเดล AI ตามคำสั่งของคุณเท่านั้น และไม่เปิดเผยแก่บุคคลอื่น
                  </li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">2. วัตถุประสงค์การใช้ข้อมูล</h4>
                <p className="text-slate-600">
                  เพื่อให้บริการบทเรียนและติวเตอร์ AI แบบเฉพาะบุคคล ซิงก์ความคืบหน้าระหว่างอุปกรณ์ ยืนยันสิทธิ์สมาชิก ป้องกันการทุจริต และปรับปรุงเสถียรภาพของระบบ เราไม่ขายหรือเผยแพร่ข้อมูลส่วนบุคคลให้บุคคลภายนอกเพื่อการโฆษณา
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">3. สิทธิ์ของเจ้าของข้อมูลส่วนบุคคล</h4>
                <p className="text-slate-600">
                  คุณมีสิทธิ์ขอเข้าถึง แก้ไข ถอนความยินยอม หรือขอลบบัญชีและข้อมูลส่วนตัวทั้งหมดได้ทันทีผ่านแท็บ{' '}
                  <button
                    type="button"
                    onClick={() => setActiveTab('account')}
                    className="font-bold text-indigo-600 hover:underline cursor-pointer"
                  >
                    จัดการข้อมูล / ลบบัญชี
                  </button>{' '}
                  ในหน้านี้
                </p>
              </section>

              <section className="space-y-1.5 pt-2 border-t border-slate-100">
                <h4 className="font-bold text-slate-900">4. ช่องทางติดต่อผู้ควบคุมข้อมูลส่วนบุคคล</h4>
                <p className="text-xs text-slate-600">
                  อีเมล: ittipat15616@gmail.com · LINE ID: ittipat15616 · โทร: 095-5408459
                </p>
              </section>
            </div>
          )}

          {activeTab === 'terms' && (
            <div className="space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h3 className="text-base font-bold text-slate-900">ข้อกำหนดและเงื่อนไขการใช้งาน</h3>
                <p className="text-xs text-slate-500 mt-1">
                  การใช้งานแอปพลิเคชันถือว่าคุณรับทราบและยอมรับข้อกำหนดด้านล่างนี้
                </p>
              </div>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">1. ขอบเขตบริการและการใช้งานอย่างเหมาะสม</h4>
                <p className="text-slate-600">
                  แอปพลิเคชันนี้ให้บริการเพื่อการเรียนรู้ภาษาและการฝึกทักษะด้วย AI ห้ามใช้ระบบอัตโนมัติ (Bot/Scraper) ยิงคำขอซ้ำเกินควร พยายามหลีกเลี่ยงระบบคิดเครดิต หรือแชร์บัญชีเดียวใช้งานพร้อมกันหลายบุคคลในเชิงพาณิชย์
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">2. เนื้อเพลงคาราโอเกะจากชุมชนและลิขสิทธิ์ (DMCA)</h4>
                <p className="text-slate-600">
                  วิดีโอคาราโอเกะแสดงผลผ่านเครื่องเล่นอย่างเป็นทางการของ YouTube และเนื้อเพลงพร้อมคำแปลที่สมาชิกแบ่งปันในคลังชุมชนมีวัตถุประสงค์เพื่อการศึกษาภาษาและฝึกออกเสียงส่วนบุคคลเท่านั้น หากคุณเป็นเจ้าของลิขสิทธิ์หรือพบเนื้อหาที่ไม่เหมาะสม สามารถกดปุ่ม{' '}
                  <span className="font-semibold text-slate-800">“รายงานปัญหา”</span>{' '}
                  ในหน้าเพลงนั้นหรือติดต่ออีเมล ittipat15616@gmail.com เพื่อดำเนินการนำออกจากคลังชุมชนทันที
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">3. การใช้งานโหมด BYOK (API Key ส่วนตัว)</h4>
                <p className="text-slate-600">
                  ผู้ใช้ที่เลือกเชื่อมต่อ Gemini API Key ของตนเองมีหน้าที่ดูแลโควตาและนโยบายการใช้งานตามข้อกำหนดของ Google AI Studio โดยแอปเป็นเพียงตัวกลางช่วยส่งคำขอตามที่คุณสั่งใช้งาน
                </p>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">4. การระงับสิทธิ์และการปรับปรุงบริการ</h4>
                <p className="text-slate-600">
                  ผู้ให้บริการขอสงวนสิทธิ์ในการปรับปรุงฟีเจอร์ ปรับอัตราเครดิตตามต้นทุน AI หรือระงับบัญชีที่ตรวจพบการทุจริตสลิปการโอนเงินหรือการใช้งานที่ขัดต่อกฎหมาย
                </p>
              </section>
            </div>
          )}

          {activeTab === 'refund' && (
            <div className="space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h3 className="text-base font-bold text-slate-900">นโยบายการคืนเงิน (Refund Policy)</h3>
                <p className="text-xs text-slate-500 mt-1">
                  เงื่อนไขชัดเจน โปร่งใส เพื่อคุ้มครองสิทธิ์ทั้งผู้เรียนและผู้ให้บริการ
                </p>
              </div>

              <div className="p-4 rounded-xl bg-amber-50/80 border border-amber-200 text-amber-950 text-xs sm:text-sm">
                <p className="font-bold">หลักการสำคัญ:</p>
                <p className="mt-1">
                  เนื่องจากบริการเป็นสิทธิ์ดิจิทัลและเครดิต AI ที่เปิดใช้งานทันทีหลังชำระเงิน{' '}
                  <span className="font-bold underline">
                    บริษัทขอสงวนสิทธิ์ไม่คืนเงินหลังระบบเปิดสิทธิ์ใช้งานแล้ว
                  </span>{' '}
                  ยกเว้นกรณีระบบขัดข้องทางเทคนิคที่ไม่สามารถส่งมอบสิทธิ์ได้ หรือกรณีลูกค้าโอนเงินซ้ำเท่านั้น
                </p>
              </div>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">1. กรณีที่มีสิทธิ์ขอคืนเงินเต็มจำนวน</h4>
                <ul className="list-disc pl-5 space-y-1 text-slate-600">
                  <li>ลูกค้าโอนเงินซ้ำสำหรับรายการเดียวกันโดยไม่ตั้งใจ</li>
                  <li>ระบบตัดยอดหรือยืนยันสลิปแล้ว แต่เกิดข้อผิดพลาดทางเทคนิคทำให้ไม่สามารถเปิดสิทธิ์แพ็กเกจหรือเติมเครดิตได้ภายใน 24 ชั่วโมง</li>
                  <li>การชำระเงินผิดยอดที่ยังไม่ถูกนำมาเปิดใช้งานสิทธิ์ใดๆ</li>
                </ul>
              </section>

              <section className="space-y-1.5">
                <h4 className="font-bold text-slate-900">2. ขั้นตอนและระยะเวลาดำเนินการคืนเงิน</h4>
                <ol className="list-decimal pl-5 space-y-1 text-slate-600">
                  <li>แจ้งคำร้องผ่าน LINE ID: <span className="font-semibold text-slate-800">ittipat15616</span> หรืออีเมล <span className="font-semibold text-slate-800">ittipat15616@gmail.com</span> ภายใน 7 วันนับจากวันที่โอน</li>
                  <li>แนบหลักฐานสลิปการโอนเงิน พร้อมอีเมลบัญชีที่ใช้งาน และเลขที่ใบเสร็จ (ดูได้ในศูนย์แจ้งเตือน → ใบเสร็จของฉัน)</li>
                  <li>ทีมงานตรวจสอบภายใน 1–2 วันทำการ และโอนเงินคืนเข้าบัญชีเดิมภายใน 3–7 วันทำการหลังอนุมัติ</li>
                </ol>
              </section>
            </div>
          )}

          {activeTab === 'account' && (
            <div className="space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h3 className="text-base font-bold text-slate-900">จัดการข้อมูลส่วนตัวและลบบัญชีถาวร</h3>
                <p className="text-xs text-slate-500 mt-1">
                  ใช้สิทธิ์ตามกฎหมาย PDPA เพื่อลบข้อมูลส่วนตัวและบัญชีของคุณออกจากระบบได้ทันที
                </p>
              </div>

              {!currentUser ? (
                <div className="p-5 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-800">ยังไม่ได้เข้าสู่ระบบ</p>
                  <p className="text-xs text-slate-500">
                    กรุณาเข้าสู่ระบบด้วยบัญชี Google ที่คุณต้องการจัดการหรือลบบัญชีก่อนครับ
                  </p>
                </div>
              ) : deleteSuccess ? (
                <div className="p-5 rounded-xl bg-emerald-50 border border-emerald-200 text-center space-y-2">
                  <CheckCircle2 size={28} className="text-emerald-600 mx-auto" />
                  <p className="text-sm font-bold text-emerald-900">
                    ลบบัญชีและข้อมูลส่วนตัวของคุณเรียบร้อยแล้ว
                  </p>
                  <p className="text-xs text-emerald-700">
                    กำลังออกจากระบบและรีเฟรชหน้าเว็บอัตโนมัติ...
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                    <div className="text-slate-500">บัญชีที่กำลังใช้งานอยู่</div>
                    <div className="font-bold text-slate-900 text-sm">
                      {currentUser.displayName || 'ผู้ใช้งาน'} · {currentUser.email}
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-rose-50/70 border border-rose-200 space-y-2">
                    <div className="flex items-center gap-2 text-rose-800 font-bold text-sm">
                      <AlertTriangle size={16} />
                      <span>คำเตือน: การลบบัญชีไม่สามารถกู้คืนได้</span>
                    </div>
                    <ul className="list-disc pl-5 text-xs text-rose-900/90 space-y-1">
                      <li>ข้อมูลส่วนตัว โปรไฟล์ คลังคำศัพท์ ประวัติเรียน ประวัติแชท คีย์ BYOK และเพลงคาราโอเกะส่วนตัวจะถูกลบถาวรทันที</li>
                      <li>เครดิตคงเหลือและวันใช้งานแพ็กเกจที่เหลืออยู่จะสิ้นสุดลงทันทีและไม่สามารถโอนย้ายได้</li>
                      <li>
                        สำหรับประวัติสลิปชำระเงิน ระบบจะลบชื่อและอีเมลของคุณออกเป็นข้อมูลนิรนาม (Anonymized) โดยคงไว้เฉพาะรหัสอ้างอิงและยอดเงินตามกฎหมายบัญชีและป้องกันการใช้สลิปซ้ำ
                      </li>
                    </ul>
                  </div>

                  <div className="space-y-2">
                    <label className="block text-xs font-bold text-slate-700">
                      พิมพ์คำว่า <span className="text-rose-700 font-extrabold">“{CONFIRM_PHRASE}”</span> เพื่อยืนยันการลบถาวร
                    </label>
                    <input
                      type="text"
                      value={confirmInput}
                      disabled={isDeleting}
                      onChange={(e) => setConfirmInput(e.target.value)}
                      placeholder={CONFIRM_PHRASE}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-300 focus:border-rose-500 focus:ring-2 focus:ring-rose-100 text-sm text-slate-900 focus:outline-none"
                    />
                  </div>

                  {deleteError && (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                      {deleteError}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={() => setIsOpen(false)}
                      className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                    >
                      ยกเลิก
                    </button>
                    <button
                      type="button"
                      disabled={!canSubmitDelete}
                      onClick={() => void handleConfirmDelete()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white text-xs font-bold transition-colors cursor-pointer"
                    >
                      {isDeleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                      <span>{isDeleting ? 'กำลังลบข้อมูลถาวร...' : 'ยืนยันลบบัญชีและข้อมูลทันที'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default LegalCenterModal;
