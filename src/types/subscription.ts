export type SubscriptionTier = 'TESTING' | 'FREE' | 'STARTER' | 'BASIC' | 'PLUS' | 'PREMIUM' | 'PRO' | 'ULTRA';

export interface VerifiedUserBillingContext {
  uid: string | null;
  email: string | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  hasPartnerDiscount: boolean;
  tierPrices: Record<'STARTER' | 'BASIC' | 'PLUS', number>;
}

const DEFAULT_TIER_PRICES: Record<'STARTER' | 'BASIC' | 'PLUS', number> = {
  STARTER: 69,
  BASIC: 129,
  PLUS: 199,
};

let verifiedBillingContext: VerifiedUserBillingContext = {
  uid: null,
  email: null,
  isAdmin: false,
  isSuperAdmin: false,
  hasPartnerDiscount: false,
  tierPrices: { ...DEFAULT_TIER_PRICES },
};

export function setVerifiedUserBillingContext(ctx: Partial<VerifiedUserBillingContext>) {
  verifiedBillingContext = {
    uid: ctx.uid ?? verifiedBillingContext.uid,
    email: ctx.email ? ctx.email.toLowerCase().trim() : ctx.email === null ? null : verifiedBillingContext.email,
    isAdmin: Boolean(ctx.isAdmin),
    isSuperAdmin: Boolean(ctx.isSuperAdmin),
    hasPartnerDiscount: Boolean(ctx.hasPartnerDiscount),
    tierPrices: ctx.tierPrices ? { ...DEFAULT_TIER_PRICES, ...ctx.tierPrices } : { ...DEFAULT_TIER_PRICES },
  };
}

export function clearVerifiedUserBillingContext() {
  verifiedBillingContext = {
    uid: null,
    email: null,
    isAdmin: false,
    isSuperAdmin: false,
    hasPartnerDiscount: false,
    tierPrices: { ...DEFAULT_TIER_PRICES },
  };
}

export function getVerifiedUserBillingContext(): VerifiedUserBillingContext {
  return verifiedBillingContext;
}

export function isAdminEmail(email?: string | null): boolean {
  if (!email || !verifiedBillingContext.email) return false;
  return (
    verifiedBillingContext.isAdmin &&
    email.toLowerCase().trim() === verifiedBillingContext.email
  );
}

export function isSuperAdminEmail(email?: string | null): boolean {
  if (!email || !verifiedBillingContext.email) return false;
  return (
    verifiedBillingContext.isSuperAdmin &&
    email.toLowerCase().trim() === verifiedBillingContext.email
  );
}

export interface TierConfig {
  id: SubscriptionTier;
  name: string;
  price: number; // THB / 30 Days
  dailyCredits: number; // Monthly credits allocated for the 30-day plan (expires with plan)
  description: string;
  badgeColor: string;
  allowedTabs: string[]; // Allowed tab IDs ('lessons', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'call', 'contact')
  features: string[];
  isLegacy?: boolean; // Hidden from customer purchase options; kept for backward compatibility
}

export type BillingCycle = 'monthly' | 'annual';
export type LifetimePackageId = 'ALL_PAGES' | 'BYOK_UNLIMITED' | 'ALL_IN_ONE';

export const ANNUAL_BILLING_MONTHS_CHARGED = 10;
export const ANNUAL_CYCLES_COUNT = 12;

export function getAnnualTierPrice(monthlyPrice: number): number {
  return Math.max(0, Math.round(monthlyPrice * ANNUAL_BILLING_MONTHS_CHARGED));
}

export interface LifetimePackageConfig {
  id: LifetimePackageId;
  name: string;
  badge: string;
  price: number; // One-time THB
  bonusCredits: number; // Non-expiring credits granted immediately
  grantsAllPages: boolean;
  grantsByokUnlimited: boolean;
  highlight?: boolean;
  savingsNote?: string;
  description: string;
  included: string[];
  limitations: string[];
}

export const LIFETIME_PACKAGES: LifetimePackageConfig[] = [
  {
    id: 'ALL_PAGES',
    name: 'ปลดล็อกทุกหน้าตลอดชีพ',
    badge: 'Lifetime Content',
    price: 1390,
    bonusCredits: 200,
    grantsAllPages: true,
    grantsByokUnlimited: false,
    description: 'จ่ายครั้งเดียว ปลดล็อกทุกหน้า ทุกคลังศัพท์ระดับสูง เกลาประโยค คาราโอเกะ อ่านเรื่องสั้น สมุดคำศัพท์ & ประวัติ และ Mock Tests ตลอดชีพ',
    included: [
      'ปลดล็อกเข้าใช้งานทุกหน้าในแอป 100% ตลอดชีพ (รวมคลังศัพท์ IELTS / C1-C2 / HSK 6-9, เกลาประโยคเจ้าของภาษา, คาราโอเกะ, อ่านเรื่องสั้น, สมุดคำศัพท์ & ประวัติ, Mock Tests และบทเรียน/ข้อสอบภาษาอังกฤษ)',
      'ปลดล็อกสิทธิ์ใช้งานผู้ช่วยเสียง Gemini AI Guide นำทางและสั่งงานแอปด้วยเสียง (คิดเครดิต/BYOK อัตราเดียวกับการคอล AI)',
      'รับฟรี 200 เครดิตแบบไม่มีวันหมดอายุ ทันทีหลังยืนยันสลิป',
      'สิทธิ์คงอยู่ถาวร แม้จะสมัครแพ็กเกจรายเดือน/รายปีเพิ่มแล้วหมดอายุในภายหลัง',
    ],
    limitations: [
      'ไม่มีเครดิต AI รายเดือนเติมเพิ่ม (เติมเครดิตไม่หมดอายุ หรือสมัครรายเดือนเพิ่มได้ทุกเมื่อ)',
      'ไม่รวมสิทธิ์คอล BYOK ฟรีไม่อั้น และโควตา AI ฟรี BYOK จะนับรอบรีเฟรชแบบ Free Plan (ทุก 5 วัน) เว้นแต่จะมีแพ็กเกจรายเดือน/รายปี หรือซื้อ BYOK ตลอดชีพเพิ่มเติม',
    ],
  },
  {
    id: 'BYOK_UNLIMITED',
    name: 'BYOK คอลไม่อั้นตลอดชีพ',
    badge: 'Lifetime BYOK',
    price: 1590,
    bonusCredits: 300,
    grantsAllPages: false,
    grantsByokUnlimited: true,
    description: 'สำหรับผู้ใช้ Gemini API Key ส่วนตัว (BYOK) คอลสดทุกโหมด & ส่งไฟล์ฟรีไม่อั้น + รีเฟรชโควตา BYOK ทุกวันเทียบเท่าแพ็ก Plus ตลอดชีพ',
    included: [
      'โหมด BYOK: คอลเสียง & วิดีโอคอลสดครบทั้ง 4 โหมด (คุย 1-1, Roleplay, AI คุยกันเอง, ห้องเรียน AI) 0 เครดิต ไม่อั้นตลอดชีพ',
      'โหมด BYOK: อัปโหลดรูปภาพและไฟล์เอกสารระหว่างคอลฟรี 0 เครดิต + รีเฟรชโควตา AI ฟรี BYOK ทุกวัน (เทียบเท่า Plus) ตลอดชีพ',
      'รับฟรี 300 เครดิตแบบไม่มีวันหมดอายุ ทันทีหลังยืนยันสลิป',
      'สิทธิ์คงอยู่ถาวร แม้ไม่ได้ต่อแพ็กเกจรายเดือน/รายปี',
    ],
    limitations: [
      'ไม่ได้ปลดล็อกหน้าที่ล็อกสำหรับ Free Plan (คลังศัพท์ IELTS/C1-C2/HSK 6-9, เกลาประโยค, คาราโอเกะ, อ่านเรื่องสั้น, สมุดคำศัพท์ & ประวัติ, Mock Tests และบทเรียน/ข้อสอบ EN — สิทธิ์หน้าเว็บยึดตามแพ็กเกจปัจจุบัน)',
      'ไม่มีเครดิต AI รายเดือนเติมเพิ่ม และต้องเชื่อมต่อ Gemini API Key ส่วนตัวจึงจะใช้สิทธิ์คอลฟรีไม่อั้น',
    ],
  },
  {
    id: 'ALL_IN_ONE',
    name: 'ตลอดชีพครบชุด (All-in-One)',
    badge: 'คุ้มสุด • ประหยัด 390฿',
    price: 2590,
    bonusCredits: 500,
    grantsAllPages: true,
    grantsByokUnlimited: true,
    highlight: true,
    savingsNote: 'ประหยัดกว่าซื้อแยก (1,390 + 1,590 = 2,980฿) ถึง 390฿',
    description: 'จบครบในครั้งเดียว ทั้งปลดล็อกทุกหน้าตลอดชีพ + BYOK คอลและส่งไฟล์ฟรีไม่อั้น + รีเฟรชโควตา BYOK ทุกวันตลอดชีพ',
    included: [
      'ปลดล็อกเข้าใช้งานทุกหน้าในแอป 100% ตลอดชีพ + ผู้ช่วยเสียง Gemini AI Guide สั่งงานแอปและดูหน้าจอช่วยแนะนำ (คิดสิทธิ์ BYOK ฟรีไม่อั้นเหมือนคอล AI)',
      'โหมด BYOK: คอลเสียง & วิดีโอคอลสดครบทั้ง 4 โหมด + Gemini AI Guide 0 เครดิต ไม่อั้น + ส่งรูป/ไฟล์ฟรี + รีเฟรชโควตา AI ฟรี BYOK ทุกวันตลอดชีพ (เทียบเท่าแพ็ก Plus 199฿)',
      'รับฟรี 500 เครดิตแบบไม่มีวันหมดอายุ ทันทีหลังยืนยันสลิป',
      'จ่ายครั้งเดียวจบ สิทธิ์ทั้ง 2 อย่างคงอยู่ถาวรตลอดชีพ',
    ],
    limitations: [
      'ไม่มีเครดิต AI รายเดือนเติมเพิ่ม (สามารถเติมเครดิตไม่หมดอายุ หรือสมัครรายเดือน/รายปีเพิ่มได้ตามต้องการ)',
    ],
  },
];

export const PAID_TIER_IDS: SubscriptionTier[] = ['STARTER', 'BASIC', 'PLUS'];

export const TIER_CONFIGS: Record<SubscriptionTier, TierConfig> = {
  TESTING: {
    id: 'TESTING',
    name: 'Testing Plan',
    price: 0,
    dailyCredits: 0,
    description: 'แพ็กเกจทดลองสำหรับบัญชีใหม่ ปลดล็อกทุกหน้า 1 เดือน (30 วัน) + สิทธิ์คอลและรีเฟรชโควตา BYOK ระดับ Plus ฟรีทุกวัน (ไม่มีเครดิตแถมฟรี)',
    badgeColor: 'bg-teal-100 text-teal-800 border-teal-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกเข้าใช้งานได้ทุกหน้าเป็นเวลา 1 เดือนเต็ม (30 วัน) + ผู้ช่วยเสียง Gemini AI Guide สั่งงานแอปด้วยเสียง',
      'สิทธิ์ BYOK ระดับ Plus (199฿): คอลเสียง & วิดีโอคอล AI ทุกโหมด + Gemini AI Guide 0 เครดิต (ไม่อั้น) + ส่งรูป/ไฟล์ฟรี + โควตา AI ฟรี BYOK รีเฟรชทุกวัน',
      'ไม่มีเครดิต AI แถมฟรี (สามารถใช้โหมด BYOK หรือเติมเครดิต/อัปเกรดแพ็กเกจได้ทันที)',
      'จำกัดสิทธิ์ทดลองฟรี 1 บัญชีต่ออุปกรณ์ และเมื่อครบ 30 วันจะสลับเป็น Free Plan โดยเครดิตที่เติมไว้ยังอยู่ครบ'
    ]
  },
  FREE: {
    id: 'FREE',
    name: 'Free Plan',
    price: 0,
    dailyCredits: 0,
    description: 'ใช้งานคลังคำศัพท์พื้นฐาน (CEFR A1-B2, HSK 1-5), แฟลชการ์ด, คัดศัพท์, สอบศัพท์, เกมคำศัพท์, แปลข้อความ/รูปภาพ, คลังชุมชนโรงหนังภาษา & คาราโอเกะ และบทเรียน/ข้อสอบภาษาจีนฟรี',
    badgeColor: 'bg-slate-100 text-slate-700 border-slate-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'cinema', 'karaoke', 'community', 'contact', 'call'],
    features: [
      'ใช้งานฟรี: คลังศัพท์ (CEFR A1-B2, HSK 1-5), แฟลชการ์ด, คัดศัพท์, สอบศัพท์, เกมคำศัพท์ และแปลข้อความ/รูปภาพ (EN & CN)',
      'เข้าดูและฝึกฟัง-ร้องจากหน้า "ชุมชน" ในโรงหนังภาษาและคาราโอเกะได้ฟรี (คิดเครดิตเฉพาะตอนใช้เครื่องมือ AI)',
      'เข้าเรียนบทเรียนและทำข้อสอบภาษาจีนได้ฟรี (CN)',
      'โหมด BYOK: คอลสดทุกโหมด 1 เครดิต / 2 นาที • อัปโหลดรูป/ไฟล์ 1 เครดิต / ครั้ง',
      'โควตา AI ฟรี BYOK รีเฟรชทุก 5 วัน (สอบศัพท์ 10 • แปล AI 80 • Roleplay สร้างด่าน 15/สรุป 50 • ฝึกพูดตาม 50 ฯลฯ)',
      'ล็อก: นำเข้าคลิป/เพลง YouTube & MP4 เอง, คลังแนะนำโรงหนังภาษา/คาราโอเกะ, คลังศัพท์ IELTS / C1-C2 / HSK 6 & 7-9, โหมดเกลาประโยคเจ้าของภาษา, อ่านข่าว/เรื่องสั้น, สมุดคำศัพท์ & ประวัติ, Mock Tests และบทเรียน/ข้อสอบภาษาอังกฤษ'
    ]
  },
  STARTER: {
    id: 'STARTER',
    name: 'Starter Plan',
    price: 69,
    dailyCredits: 50,
    description: 'เริ่มต้นสุดคุ้ม ปลดล็อกทุกหน้า 100% พร้อม 50 เครดิต AI / เดือน (อายุ 30 วัน) + โควตา BYOK รีเฟรชทุก 3 วัน',
    badgeColor: 'bg-blue-100 text-blue-800 border-blue-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกทุกหน้า 100% + ผู้ช่วยเสียง Gemini AI Guide นำทางและสั่งงานแอปด้วยเสียง (คิดเครดิต/BYOK เรตเดียวกับคอล AI)',
      '⚡ รับ 50 เครดิต AI / เดือน ใช้ได้ตลอด 30 วัน (หมดอายุพร้อมแพ็กเกจ)',
      'โหมด BYOK (คอลสดทุกโหมด & AI Guide): 1 เครดิต / 3 นาที • อัปโหลดรูป/ไฟล์ทุกๆ 3 ครั้ง หัก 1 เครดิต (นับสะสมต่อบัญชี)',
      'โควตา AI ฟรี BYOK รีเฟรชทุก 3 วัน (สอบศัพท์ 10 • ตรวจข้อสอบ 3 • แปลเพลงใหม่ 5 • แปล AI 80 ฯลฯ) — อัปเกรดแล้วรีเฟรชเต็มทันที'
    ]
  },
  BASIC: {
    id: 'BASIC',
    name: 'Basic Plan',
    price: 129,
    dailyCredits: 120,
    description: 'ยอดนิยมสำหรับเรียนต่อเนื่อง ปลดล็อกทุกหน้า พร้อม 120 เครดิต AI / เดือน (อายุ 30 วัน) + โควตา BYOK รีเฟรชทุก 2 วัน',
    badgeColor: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกทุกหน้า 100% + ผู้ช่วยเสียง Gemini AI Guide นำทางและสั่งงานแอปด้วยเสียง (คิดเครดิต/BYOK เรตเดียวกับคอล AI)',
      '⚡ รับ 120 เครดิต AI / เดือน ใช้ได้ตลอด 30 วัน (หมดอายุพร้อมแพ็กเกจ)',
      'โหมด BYOK (คอลสดทุกโหมด & AI Guide): 1 เครดิต / 5 นาที • อัปโหลดรูปภาพ/ไฟล์ ฟรี 0 เครดิต!',
      'โควตา AI ฟรี BYOK รีเฟรชทุก 2 วัน (สอบศัพท์ 10 • ตรวจข้อสอบ 3 • แปลเพลงใหม่ 5 • แปล AI 80 ฯลฯ) — อัปเกรดแล้วรีเฟรชเต็มทันที'
    ]
  },
  PLUS: {
    id: 'PLUS',
    name: 'Plus Plan',
    price: 199,
    dailyCredits: 200,
    description: 'คุ้มค่าที่สุดสำหรับฝึกฝนเต็มที่ ปลดล็อกทุกหน้า พร้อม 200 เครดิต AI / เดือน + คอล BYOK & AI Guide ฟรีไม่อั้น!',
    badgeColor: 'bg-indigo-100 text-indigo-800 border-indigo-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกทุกหน้า 100% + ผู้ช่วยเสียง Gemini AI Guide นำทางและสั่งงานแอปด้วยเสียงเต็มรูปแบบ',
      '⚡ รับ 200 เครดิต AI / เดือน ใช้ได้ตลอด 30 วัน (หมดอายุพร้อมแพ็กเกจ)',
      'โหมด BYOK (คอลสดทุกโหมด & AI Guide): 0 เครดิต (Unlimited ฟรีไม่อั้น!) • อัปโหลดรูปภาพ/ไฟล์ ฟรี!',
      'โควตา AI ฟรี BYOK รีเฟรชทุกวัน (สอบศัพท์ 10 • ตรวจข้อสอบ 3 • แปลเพลงใหม่ 5 • แปล AI 80 ฯลฯ) — อัปเกรดแล้วรีเฟรชเต็มทันที'
    ]
  },
  // Legacy & Owner VIP tiers (hidden from customer purchase options; retained for Firestore backward compatibility)
  PREMIUM: {
    id: 'PREMIUM',
    name: 'Premium Plan (Legacy)',
    price: 199,
    dailyCredits: 90,
    description: 'แพ็กเกจเดิมในระบบ (เปิดครบทุกฟีเจอร์)',
    badgeColor: 'bg-purple-100 text-purple-800 border-purple-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกทุกหน้า 100%',
      'รองรับ BYOK: คอล AI ฟรีไม่อั้น (0 เครดิต) + อัปโหลดรูป/ไฟล์ฟรี + โควตา AI รีเฟรชทุกวัน'
    ],
    isLegacy: true
  },
  PRO: {
    id: 'PRO',
    name: 'Pro Plan (Legacy)',
    price: 199,
    dailyCredits: 120,
    description: 'แพ็กเกจเดิมในระบบ (เปิดครบทุกฟีเจอร์)',
    badgeColor: 'bg-amber-100 text-amber-800 border-amber-200',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกทุกหน้า 100%',
      'รองรับ BYOK: คอล AI ฟรีไม่อั้น (0 เครดิต) + อัปโหลดรูป/ไฟล์ฟรี + โควตา AI รีเฟรชทุกวัน'
    ],
    isLegacy: true
  },
  ULTRA: {
    id: 'ULTRA',
    name: 'Owner VIP',
    price: 0,
    dailyCredits: 200,
    description: 'สิทธิ์เจ้าของระบบ (ตลอดชีพ)',
    badgeColor: 'bg-amber-100 text-amber-900 border-amber-300',
    allowedTabs: ['lessons', 'placement', 'flashcards', 'vocab', 'vocab_exam', 'vocab_games', 'translate', 'exercises', 'exams', 'mocktests', 'cinema', 'karaoke', 'reading', 'study_hub', 'community', 'call', 'contact'],
    features: [
      'ปลดล็อกทุกหน้า 100% ตลอดชีพ',
      'รองรับ BYOK: คอล AI ฟรีไม่อั้น (0 เครดิต) + อัปโหลดรูป/ไฟล์ฟรี + โควตา AI รีเฟรชทุกวัน'
    ],
    isLegacy: true
  }
};

export interface UserSubscriptionState {
  tier: SubscriptionTier;
  billingCycle?: BillingCycle; // 'monthly' (30 days) or 'annual' (12 x 30 days = 360 days, auto 30-day credit refresh)
  dailyCredits: number; // Monthly credits from tier allocation (valid for 30 days, resets every 30 days on annual plans)
  maxDailyCredits: number; // Max monthly credits allocated per 30-day cycle
  purchasedCredits: number; // Non-expiring credits (top-ups + lifetime bonus credits; NEVER wiped by reset or expiry)
  lastDailyResetDate?: string; // Legacy YYYY-MM-DD
  nextCreditResetAt?: number | null; // Timestamp (ms) for next automatic 30-day credit refresh on annual plans
  lastCreditResetAt?: number | null; // Timestamp (ms) of the last credit grant/upgrade/refresh
  expiresAt: number | null; // Timestamp (ms) for active monthly/annual/trial expiration, null for FREE
  isTrial?: boolean; // True if this is a trial
  hasReceivedTestingTrial?: boolean; // True if they have already claimed (or been evaluated for) the 30-day TESTING plan
  trialUnavailableOnDevice?: boolean; // True if account started on FREE because another account on this device already claimed the 30-day trial
  hasReceivedAdminCredits?: boolean; // True if they have received their initial admin VIP credits
  lifetimeAllPages?: boolean; // Permanent unlock for all app pages/content (survives monthly/annual expiration)
  lifetimeByokUnlimited?: boolean; // Permanent Plus-level BYOK unlimited calls & free uploads (survives monthly/annual expiration)
  lifetimePurchasedAt?: number | null; // Timestamp (ms) of first lifetime purchase
  byokUploadCount?: number; // Cumulative BYOK live upload counter for Starter plan (every 3rd upload = 1 credit, resets to 0)
  chatMessageCount: number; // Tracks progress towards 5 messages = 1 credit
  callSecondsCount: number; // Tracks progress towards 60s = 1 credit
}

export interface CreditTopupOption {
  amount: number; // THB price
  bonus: number; // Extra bonus credits (totalCredits = amount + bonus)
  label: string;
}

export const TOPUP_OPTIONS: CreditTopupOption[] = [
  { amount: 20, bonus: 0, label: '20 เครดิต (20 บาท)' },
  { amount: 45, bonus: 5, label: '50 เครดิต (45 บาท)' },
  { amount: 85, bonus: 15, label: '100 เครดิต (85 บาท)' },
  { amount: 125, bonus: 25, label: '150 เครดิต (125 บาท)' },
  { amount: 165, bonus: 35, label: '200 เครดิต (165 บาท)' },
  { amount: 200, bonus: 50, label: '250 เครดิต (200 บาท)' },
  { amount: 230, bonus: 70, label: '300 เครดิต (230 บาท)' },
];

export const PROMPTPAY_CONFIG = {
  phoneNumber: '0955408459',
  accountName: 'ร้านเรียนภาษาจีน-อังกฤษ (PromptPay 095-540-8459)'
};
