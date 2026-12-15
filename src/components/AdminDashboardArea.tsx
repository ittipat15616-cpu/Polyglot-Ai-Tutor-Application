import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BarChart3,
  CheckCircle,
  CheckCircle2,
  Coins,
  Cpu,
  Flag,
  Key,
  Lock,
  MessageSquare,
  RefreshCw,
  Shield,
  Trash2,
  TrendingUp,
  Users,
  Volume2,
  XCircle,
} from 'lucide-react';
import AdminTeamHubPanel from './admin/AdminTeamHubPanel';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { UserSubscriptionState } from '../types/subscription';
import { getFirebaseAuthHeaders } from '../services/authHeaders';
import { getStoredByokKey } from '../services/byokService';
import { showConfirm } from './AppDialogProvider';

interface UserData {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  lastLoginAt: number;
  role?: 'super_admin' | 'admin' | 'user';
}

interface UserWithSub extends UserData {
  subState?: UserSubscriptionState;
}

interface VerifiedSlip {
  transRef: string;
  extractedRef?: string;
  fileHash: string;
  userId: string;
  userEmail: string;
  userName: string;
  amount: number;
  packageId?: string;
  creditsGranted?: number;
  verifiedAt: number;
  imageUrl?: string;
}

interface AdminAnalyticsResponse {
  days: number;
  totals: {
    visits: number;
    signups_or_logins: number;
    feature_active: number;
    paywall_opened: number;
    payment_submitted: number;
    payment_succeeded: number;
    tts_edge_success: number;
    tts_fallback_used: number;
    karaoke_ok: number;
    karaoke_error: number;
  };
  dailySeries: Array<{
    dateKey: string;
    label: string;
    visits: number;
    signups_or_logins: number;
    feature_active: number;
    paywall_opened: number;
    payment_submitted: number;
    payment_succeeded: number;
  }>;
  featureCounts: Record<string, number>;
  serviceHealth: {
    ttsPrimaryHealthPct: number;
    ttsTotal: number;
    ttsFallbackUsed: number;
    karaokeHealthPct: number;
    karaokeTotal: number;
    karaokeErrors: number;
  };
}

interface SystemErrorLogItem {
  id: string;
  source: 'client' | 'server' | 'tts' | 'karaoke';
  severity: 'error' | 'warn';
  message: string;
  route?: string;
  stack?: string;
  count: number;
  firstSeenAt: number;
  lastSeenAt: number;
  resolved: boolean;
  resolvedBy?: string;
}

interface AiHealthProbeResultItem {
  model: string;
  ok: boolean;
  category: string;
  statusCode: number;
  latencyMs: number;
  summary: string;
  detail?: string;
}

interface KaraokeReportItem {
  id: string;
  songKey: string;
  songTitle: string;
  artist?: string;
  reason: 'copyright' | 'inappropriate' | 'sync_error' | 'other';
  details?: string;
  reporterUid?: string;
  reporterEmail?: string;
  status: 'open' | 'removed' | 'dismissed';
  createdAt: number;
  resolvedAt?: number;
  resolvedBy?: string;
}

type AdminTab = 'overview' | 'analytics' | 'errors' | 'reports' | 'team_hub';

const FEATURE_LABELS_TH: Record<string, string> = {
  call: 'วิดีโอคอล AI',
  karaoke: 'คาราโอเกะฝึกภาษา',
  mocktests: 'จำลองสอบ HSK/IELTS',
  reading: 'อ่านข่าว & เรื่องสั้น',
  wordbook: 'สมุดคำศัพท์ SRS',
  translate: 'แปลภาษาอัจฉริยะ',
  lessons: 'คลังคำศัพท์',
  flashcards: 'แฟลชการ์ด',
  vocab: 'คัดศัพท์ / เกม / สอบศัพท์',
  exams: 'บทเรียน & ข้อสอบ',
};

const REPORT_REASON_LABELS: Record<KaraokeReportItem['reason'], string> = {
  copyright: 'แจ้งลิขสิทธิ์ (DMCA)',
  inappropriate: 'เนื้อหาไม่เหมาะสม',
  sync_error: 'เนื้อเพลง / คำแปลผิดเพี้ยน',
  other: 'ปัญหาอื่นๆ',
};

function formatShortDateTime(ts?: number): string {
  if (!ts) return '-';
  try {
    return new Date(ts).toLocaleString('th-TH', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

function formatPct(num: number, denom: number): string {
  if (!denom || denom <= 0) return '0%';
  const pct = Math.min(100, Math.round((num / denom) * 1000) / 10);
  return `${pct}%`;
}

export default function AdminDashboardArea() {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [users, setUsers] = useState<UserWithSub[]>([]);
  const [slips, setSlips] = useState<VerifiedSlip[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCheckingAccess, setIsCheckingAccess] = useState(true);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Analytics Tab State
  const [analyticsDays, setAnalyticsDays] = useState<7 | 30>(7);
  const [analytics, setAnalytics] = useState<AdminAnalyticsResponse | null>(null);
  const [isLoadingAnalytics, setIsLoadingAnalytics] = useState(false);

  // Error Monitor Tab State
  const [systemErrors, setSystemErrors] = useState<SystemErrorLogItem[]>([]);
  const [errorSummary, setErrorSummary] = useState({
    openErrors: 0,
    errors24h: 0,
    ttsIssues: 0,
    karaokeIssues: 0,
  });
  const [isLoadingErrors, setIsLoadingErrors] = useState(false);
  const [errorSourceFilter, setErrorSourceFilter] = useState<'all' | 'client' | 'server' | 'tts' | 'karaoke'>('all');
  const [showResolvedErrors, setShowResolvedErrors] = useState(false);
  const [resolvingErrorId, setResolvingErrorId] = useState<string | null>(null);

  // AI Model Health Check State (Admin Diagnostics)
  const [aiHealthMode, setAiHealthMode] = useState<'server' | 'byok'>('server');
  const [isRunningAiHealth, setIsRunningAiHealth] = useState(false);
  const [aiHealthResults, setAiHealthResults] = useState<AiHealthProbeResultItem[] | null>(null);
  const [aiHealthCheckedAt, setAiHealthCheckedAt] = useState<number | null>(null);
  const [aiHealthCheckedMode, setAiHealthCheckedMode] = useState<'server' | 'byok' | null>(null);
  const [aiHealthError, setAiHealthError] = useState<string | null>(null);

  // Karaoke Reports Tab State
  const [reports, setReports] = useState<KaraokeReportItem[]>([]);
  const [isLoadingReports, setIsLoadingReports] = useState(false);
  const [showResolvedReports, setShowResolvedReports] = useState(false);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadOverviewData = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg('');
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/dashboard', { method: 'GET', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'ไม่สามารถดึงข้อมูลระบบหลังบ้านได้');
      }
      setUsers(Array.isArray(data.users) ? data.users : []);
      setSlips(Array.isArray(data.slips) ? data.slips : []);
    } catch (e: any) {
      console.error('Error loading admin data', e);
      setErrorMsg(e?.message || 'เกิดข้อผิดพลาดในการดึงข้อมูล');
    } finally {
      setIsLoading(false);
    }
  }, []);

  const loadAnalytics = useCallback(async (days: 7 | 30) => {
    setIsLoadingAnalytics(true);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch(`/api/admin/analytics?days=${days}`, { method: 'GET', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'ไม่สามารถโหลดข้อมูล Analytics ได้');
      }
      setAnalytics(data as AdminAnalyticsResponse);
    } catch (e: any) {
      setErrorMsg(e?.message || 'ไม่สามารถโหลดข้อมูล Analytics ได้');
    } finally {
      setIsLoadingAnalytics(false);
    }
  }, []);

  const loadErrors = useCallback(async () => {
    setIsLoadingErrors(true);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/errors', { method: 'GET', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'ไม่สามารถโหลดบันทึก Error ได้');
      }
      setSystemErrors(Array.isArray(data.errors) ? data.errors : []);
      if (data.summary) setErrorSummary(data.summary);
    } catch (e: any) {
      setErrorMsg(e?.message || 'ไม่สามารถโหลดบันทึก Error ได้');
    } finally {
      setIsLoadingErrors(false);
    }
  }, []);

  const handleRunAiHealthCheck = useCallback(async () => {
    setIsRunningAiHealth(true);
    setAiHealthError(null);
    try {
      const byokKey = aiHealthMode === 'byok' ? getStoredByokKey() : null;
      if (aiHealthMode === 'byok' && (!byokKey || byokKey.trim().length <= 15)) {
        setAiHealthError(
          'ยังไม่ได้เชื่อม Gemini API Key ส่วนตัว (BYOK) ในเบราว์เซอร์นี้ กรุณาเชื่อมคีย์ก่อนหรือสลับไปทดสอบฝั่ง Server Key ครับ'
        );
        return;
      }

      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/ai-health-check', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: aiHealthMode,
          ...(aiHealthMode === 'byok' ? { byokKey } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'ไม่สามารถทดสอบสุขภาพโมเดล AI ได้ในขณะนี้');
      }

      setAiHealthResults(Array.isArray(data.results) ? data.results : []);
      setAiHealthCheckedAt(typeof data.checkedAt === 'number' ? data.checkedAt : Date.now());
      setAiHealthCheckedMode(data.mode === 'byok' ? 'byok' : 'server');
    } catch (e: any) {
      setAiHealthError(e?.message || 'เกิดข้อผิดพลาดระหว่างทดสอบสุขภาพโมเดล AI');
    } finally {
      setIsRunningAiHealth(false);
    }
  }, [aiHealthMode]);

  const loadReports = useCallback(async () => {
    setIsLoadingReports(true);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/karaoke-reports', { method: 'GET', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'ไม่สามารถโหลดรายงานเพลงชุมชนได้');
      }
      setReports(Array.isArray(data.reports) ? data.reports : []);
    } catch (e: any) {
      setErrorMsg(e?.message || 'ไม่สามารถโหลดรายงานเพลงชุมชนได้');
    } finally {
      setIsLoadingReports(false);
    }
  }, []);

  const checkAccess = async () => {
    setIsCheckingAccess(true);
    setErrorMsg('');
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch('/api/admin/verify-access', {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.granted) {
        setIsUnlocked(true);
        setErrorMsg('');
      } else {
        setIsUnlocked(false);
        setErrorMsg(
          data?.message ||
            'บัญชีนี้ไม่มีสิทธิ์เข้าถึงระบบหลังบ้าน (เฉพาะเจ้าของหรือแอดมินที่ยืนยันตัวตนแล้วเท่านั้น)'
        );
      }
    } catch {
      setIsUnlocked(false);
      setErrorMsg('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อตรวจสอบสิทธิ์ได้ กรุณาลองใหม่อีกครั้ง');
    } finally {
      setIsCheckingAccess(false);
    }
  };

  useEffect(() => {
    void checkAccess();
  }, []);

  useEffect(() => {
    if (!isUnlocked) return;
    void loadOverviewData();
    void loadErrors();
    void loadReports();
  }, [isUnlocked, loadOverviewData, loadErrors, loadReports]);

  useEffect(() => {
    if (isUnlocked && activeTab === 'analytics') {
      void loadAnalytics(analyticsDays);
    }
  }, [isUnlocked, activeTab, analyticsDays, loadAnalytics]);

  const handleRefreshActive = () => {
    setErrorMsg('');
    setActionBanner(null);
    if (activeTab === 'overview') void loadOverviewData();
    else if (activeTab === 'analytics') void loadAnalytics(analyticsDays);
    else if (activeTab === 'errors') void loadErrors();
    else if (activeTab === 'reports') void loadReports();
  };

  const handleToggleErrorResolved = async (item: SystemErrorLogItem) => {
    setResolvingErrorId(item.id);
    setActionBanner(null);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch(`/api/admin/errors/${encodeURIComponent(item.id)}/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ resolved: !item.resolved }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'อัปเดตสถานะไม่สำเร็จ');
      setSystemErrors((prev) =>
        prev.map((e) => (e.id === item.id ? { ...e, resolved: !item.resolved } : e))
      );
      setErrorSummary((prev) => ({
        ...prev,
        openErrors: Math.max(0, prev.openErrors + (item.resolved ? 1 : -1)),
      }));
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'อัปเดตสถานะ Error ไม่สำเร็จ' });
    } finally {
      setResolvingErrorId(null);
    }
  };

  const handleResolveReport = async (
    report: KaraokeReportItem,
    action: 'remove_from_community' | 'dismiss'
  ) => {
    if (action === 'remove_from_community') {
      const confirmed = await showConfirm({
        title: 'ยืนยันนำเพลงออกจากคลังชุมชน?',
        message: `เพลง "${report.songTitle}" จะถูกนำออกจากคลังเพลงชุมชนทันที แต่ผู้สร้างเดิมยังเก็บข้อมูลส่วนตัวได้ตามปกติ`,
        confirmLabel: 'นำออกจากชุมชน',
        cancelLabel: 'ยกเลิก',
        tone: 'danger',
      });
      if (!confirmed) return;
    }

    setBusyReportId(report.id);
    setActionBanner(null);
    try {
      const headers = await getFirebaseAuthHeaders();
      const res = await fetch(`/api/admin/karaoke-reports/${encodeURIComponent(report.id)}/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'ดำเนินการคำร้องไม่สำเร็จ');
      setReports((prev) =>
        prev.map((r) =>
          r.id === report.id
            ? { ...r, status: data.status || (action === 'remove_from_community' ? 'removed' : 'dismissed'), resolvedAt: Date.now() }
            : r
        )
      );
      setActionBanner({
        type: 'success',
        text: data?.message || 'ดำเนินการเรียบร้อยแล้ว',
      });
    } catch (err: any) {
      setActionBanner({ type: 'error', text: err?.message || 'ดำเนินการคำร้องไม่สำเร็จ' });
    } finally {
      setBusyReportId(null);
    }
  };

  const currentMonthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  const totalRevenue = useMemo(
    () =>
      slips
        .filter((slip) => slip.verifiedAt >= currentMonthStart)
        .reduce((sum, slip) => sum + (slip.amount || 0), 0),
    [slips, currentMonthStart]
  );

  const paidUsersCount = useMemo(
    () =>
      users.filter(
        (u) =>
          (u.subState?.tier && u.subState.tier !== 'FREE') ||
          u.subState?.lifetimeAllPages ||
          u.subState?.lifetimeByokUnlimited
      ).length,
    [users]
  );

  const openReportsCount = useMemo(
    () => reports.filter((r) => r.status === 'open').length,
    [reports]
  );

  const filteredErrors = useMemo(
    () =>
      systemErrors.filter((item) => {
        if (!showResolvedErrors && item.resolved) return false;
        if (errorSourceFilter !== 'all' && item.source !== errorSourceFilter) return false;
        return true;
      }),
    [systemErrors, showResolvedErrors, errorSourceFilter]
  );

  const filteredReports = useMemo(
    () => reports.filter((r) => (showResolvedReports ? true : r.status === 'open')),
    [reports, showResolvedReports]
  );

  const rankedFeatures = useMemo(() => {
    if (!analytics?.featureCounts) return [];
    return Object.entries(analytics.featureCounts)
      .map(([key, count]) => ({
        key,
        label: FEATURE_LABELS_TH[key] || key,
        count: Number(count || 0),
      }))
      .sort((a, b) => b.count - a.count);
  }, [analytics]);

  const getTierBadge = (tier: string) => {
    switch (tier) {
      case 'TESTING':
        return <span className="bg-teal-100 text-teal-800 px-2 py-0.5 rounded-md text-xs font-bold">TESTING</span>;
      case 'FREE':
        return <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md text-xs font-bold">FREE</span>;
      case 'STARTER':
        return <span className="bg-blue-100 text-blue-800 px-2 py-0.5 rounded-md text-xs font-bold">STARTER</span>;
      case 'BASIC':
        return <span className="bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-md text-xs font-bold">BASIC</span>;
      case 'PLUS':
        return <span className="bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-md text-xs font-bold">PLUS</span>;
      case 'PREMIUM':
        return <span className="bg-amber-100 text-amber-800 px-2 py-0.5 rounded-md text-xs font-bold">PREMIUM</span>;
      case 'PRO':
        return <span className="bg-purple-100 text-purple-800 px-2 py-0.5 rounded-md text-xs font-bold">PRO</span>;
      case 'ULTRA':
        return <span className="bg-amber-100 text-amber-900 px-2 py-0.5 rounded-md text-xs font-bold">OWNER VIP</span>;
      default:
        return <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-md text-xs font-bold">{tier}</span>;
    }
  };

  if (!isUnlocked) {
    return (
      <div className="flex flex-col h-full items-center justify-center bg-white rounded-3xl border border-slate-200 p-8">
        <div className="w-16 h-16 bg-slate-100 text-slate-400 rounded-2xl flex items-center justify-center mb-5">
          <Lock size={30} />
        </div>
        <h2 className="text-2xl font-bold text-slate-900 mb-2">Admin Dashboard</h2>
        <p className="text-slate-500 mb-6 text-center max-w-sm text-sm">
          {isCheckingAccess
            ? 'กำลังตรวจสอบสิทธิ์ผู้ดูแลระบบจากบัญชี Google ของคุณ...'
            : errorMsg || 'พื้นที่สำหรับเจ้าของและผู้ดูแลระบบที่ยืนยันตัวตนด้วยบัญชี Google แล้วเท่านั้น'}
        </p>

        {isCheckingAccess ? (
          <div className="flex items-center justify-center h-12">
            <RefreshCw size={22} className="animate-spin text-indigo-600" />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => void checkAccess()}
            className="inline-flex items-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-semibold text-sm transition-colors cursor-pointer"
          >
            <RefreshCw size={16} />
            <span>ตรวจสอบสิทธิ์อีกครั้ง</span>
          </button>
        )}
      </div>
    );
  }

  const isCurrentTabBusy =
    (activeTab === 'overview' && isLoading) ||
    (activeTab === 'analytics' && isLoadingAnalytics) ||
    (activeTab === 'errors' && isLoadingErrors) ||
    (activeTab === 'reports' && isLoadingReports);

  return (
    <div className="flex flex-col h-full bg-white rounded-2xl border border-slate-200 overflow-hidden">
      {/* Top Bar */}
      <div className="px-4 md:px-6 py-4 bg-slate-50/80 border-b border-slate-200 flex flex-col md:flex-row justify-between items-start md:items-center gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-indigo-50 border border-indigo-200 text-indigo-600 rounded-xl flex items-center justify-center">
            <Shield size={22} />
          </div>
          <div>
            <h2 className="text-lg font-black text-slate-900 tracking-tight">ศูนย์ควบคุมระบบ (Admin)</h2>
            <p className="text-xs text-slate-500">
              ผู้ใช้ {users.length.toLocaleString()} ราย · รายได้เดือนนี้ ฿{totalRevenue.toLocaleString()}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 self-end md:self-auto">
          <div className="bg-emerald-50 text-emerald-800 px-3.5 py-2 rounded-xl border border-emerald-200 flex items-center gap-2 text-xs font-bold tabular-nums">
            <Coins size={15} className="text-emerald-600" />
            <span>เดือนนี้: ฿{totalRevenue.toLocaleString()}</span>
          </div>
          <button
            type="button"
            onClick={handleRefreshActive}
            disabled={isCurrentTabBusy}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 text-slate-700 rounded-xl hover:bg-slate-50 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            title="รีเฟรชข้อมูลแท็บนี้"
          >
            <RefreshCw size={14} className={isCurrentTabBusy ? 'animate-spin' : ''} />
            <span className="hidden sm:inline">รีเฟรช</span>
          </button>
        </div>
      </div>

      {/* 4-Tab Navigation Bar */}
      <div className="px-4 md:px-6 border-b border-slate-200 bg-white flex items-center gap-1 overflow-x-auto shrink-0">
        {[
          { id: 'overview' as AdminTab, label: 'ภาพรวม & ผู้ใช้', icon: Users, badge: 0 },
          { id: 'analytics' as AdminTab, label: 'Analytics Funnel', icon: BarChart3, badge: 0 },
          {
            id: 'errors' as AdminTab,
            label: 'สุขภาพระบบ & Error',
            icon: Activity,
            badge: errorSummary.openErrors,
          },
          {
            id: 'reports' as AdminTab,
            label: 'รายงานเพลงชุมชน',
            icon: Flag,
            badge: openReportsCount,
          },
          {
            id: 'team_hub' as AdminTab,
            label: 'ห้องทีม & ผู้ช่วยธุรกิจ',
            icon: MessageSquare,
            badge: 0,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                setActionBanner(null);
              }}
              className={`px-3.5 py-3 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                active
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Icon size={15} />
              <span>{tab.label}</span>
              {tab.badge > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-black tabular-nums ${
                    tab.id === 'reports' || tab.id === 'errors'
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-indigo-100 text-indigo-700'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-6">
        {errorMsg && (
          <div className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle size={16} className="shrink-0" />
              <span className="font-semibold">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg('')}
              className="text-rose-600 hover:underline font-bold"
            >
              ปิด
            </button>
          </div>
        )}

        {actionBanner && (
          <div
            className={`p-3.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
              actionBanner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <div className="flex items-center gap-2">
              {actionBanner.type === 'success' ? (
                <CheckCircle2 size={16} className="shrink-0" />
              ) : (
                <AlertCircle size={16} className="shrink-0" />
              )}
              <span>{actionBanner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="opacity-70 hover:opacity-100 font-bold"
            >
              ปิด
            </button>
          </div>
        )}

        {/* TAB 1: Overview & Users */}
        {activeTab === 'overview' && (
          isLoading ? (
            <div className="flex items-center justify-center h-44">
              <RefreshCw size={24} className="animate-spin text-indigo-600" />
            </div>
          ) : (
            <div className="space-y-6">
              {/* KPI Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-4 rounded-xl border border-slate-200 bg-white">
                  <div className="text-[11px] font-semibold text-slate-500">ผู้ใช้ทั้งหมด</div>
                  <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                    {users.length.toLocaleString()}
                  </div>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-white">
                  <div className="text-[11px] font-semibold text-slate-500">สมาชิกแบบชำระเงิน / ตลอดชีพ</div>
                  <div className="text-2xl font-black text-indigo-700 mt-1 tabular-nums">
                    {paidUsersCount.toLocaleString()}
                  </div>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-white">
                  <div className="text-[11px] font-semibold text-slate-500">ยอดรายได้เดือนนี้</div>
                  <div className="text-2xl font-black text-emerald-700 mt-1 tabular-nums">
                    ฿{totalRevenue.toLocaleString()}
                  </div>
                </div>
                <div className="p-4 rounded-xl border border-slate-200 bg-white">
                  <div className="text-[11px] font-semibold text-slate-500">สลิปที่อนุมัติแล้ว</div>
                  <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                    {slips.length.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Users Table */}
              <section>
                <h3 className="text-base font-bold text-slate-900 mb-3 flex items-center gap-2">
                  <Users size={18} className="text-indigo-600" />
                  <span>ผู้ใช้งานในระบบ ({users.length})</span>
                </h3>
                <div className="overflow-x-auto bg-white border border-slate-200 rounded-xl">
                  <table className="w-full text-left text-sm whitespace-nowrap">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-xs">
                      <tr>
                        <th className="px-4 py-3 font-semibold">ผู้ใช้</th>
                        <th className="px-4 py-3 font-semibold">แพ็กเกจ</th>
                        <th className="px-4 py-3 font-semibold">เครดิต</th>
                        <th className="px-4 py-3 font-semibold">วันหมดอายุ</th>
                        <th className="px-4 py-3 font-semibold">เข้าใช้งานล่าสุด</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {users.map((u) => {
                        const isSuperAdminUser = u.role === 'super_admin';
                        const isAdminUser = u.role === 'admin';
                        return (
                          <tr
                            key={u.uid}
                            className={`hover:bg-slate-50 ${
                              isSuperAdminUser ? 'bg-amber-50/40' : isAdminUser ? 'bg-purple-50/30' : ''
                            }`}
                          >
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-3">
                                {u.photoURL ? (
                                  <img
                                    src={u.photoURL}
                                    className="w-8 h-8 rounded-full bg-slate-200 border border-slate-200"
                                    alt=""
                                  />
                                ) : (
                                  <div className="w-8 h-8 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 font-bold text-xs">
                                    {u.displayName?.[0]?.toUpperCase() || '?'}
                                  </div>
                                )}
                                <div className="flex flex-col">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-semibold text-slate-900">{u.displayName}</span>
                                    {isSuperAdminUser ? (
                                      <span className="px-1.5 py-0.5 bg-amber-100 text-amber-900 font-bold text-[10px] rounded border border-amber-300">
                                        Owner VIP
                                      </span>
                                    ) : isAdminUser ? (
                                      <span className="px-1.5 py-0.5 bg-purple-100 text-purple-800 font-bold text-[10px] rounded border border-purple-200">
                                        Admin
                                      </span>
                                    ) : null}
                                  </div>
                                  <span className="text-xs text-slate-500">{u.email}</span>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {isSuperAdminUser ? (
                                  <span className="bg-amber-100 text-amber-900 border border-amber-300 px-2 py-0.5 rounded-md text-xs font-bold">
                                    Owner VIP
                                  </span>
                                ) : isAdminUser ? (
                                  <span className="bg-indigo-100 text-indigo-900 border border-indigo-200 px-2 py-0.5 rounded-md text-xs font-bold">
                                    STARTER (Admin)
                                  </span>
                                ) : (
                                  <>
                                    {getTierBadge(u.subState?.tier || 'FREE')}
                                    {u.subState?.billingCycle === 'annual' &&
                                      (u.subState.tier === 'STARTER' ||
                                        u.subState.tier === 'BASIC' ||
                                        u.subState.tier === 'PLUS') && (
                                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                                          รายปี
                                        </span>
                                      )}
                                  </>
                                )}
                                {u.subState?.lifetimeAllPages && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">
                                    ตลอดชีพทุกหน้า
                                  </span>
                                )}
                                {u.subState?.lifetimeByokUnlimited && (
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                                    BYOK ตลอดชีพ
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-slate-700 text-xs tabular-nums">
                              {u.subState ? (
                                <span className="font-medium">
                                  {u.subState.dailyCredits} + {u.subState.purchasedCredits} (รวม{' '}
                                  {(u.subState.dailyCredits || 0) + (u.subState.purchasedCredits || 0)})
                                </span>
                              ) : (
                                '-'
                              )}
                            </td>
                            <td className="px-4 py-3 text-slate-600 text-xs tabular-nums">
                              {isSuperAdminUser ? (
                                <span className="text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                  ตลอดชีพ (VIP)
                                </span>
                              ) : isAdminUser ? (
                                <span className="text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                  ตลอดชีพ (Admin)
                                </span>
                              ) : u.subState?.expiresAt ? (
                                new Date(u.subState.expiresAt).toLocaleDateString('th-TH')
                              ) : (
                                <span className="text-slate-400">-</span>
                              )}
                            </td>
                            <td className="px-4 py-3 text-slate-500 text-xs tabular-nums">
                              {formatShortDateTime(u.lastLoginAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>

              {/* Slips Table */}
              <section>
                <h3 className="text-base font-bold text-slate-900 mb-3 flex items-center gap-2">
                  <CheckCircle size={18} className="text-emerald-600" />
                  <span>ประวัติการโอนเงิน ({slips.length})</span>
                </h3>
                <div className="overflow-x-auto bg-white border border-slate-200 rounded-xl">
                  <table className="w-full text-left text-sm whitespace-nowrap">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200 text-xs">
                      <tr>
                        <th className="px-4 py-3 font-semibold">เวลา</th>
                        <th className="px-4 py-3 font-semibold">สลิป</th>
                        <th className="px-4 py-3 font-semibold">ผู้ใช้</th>
                        <th className="px-4 py-3 font-semibold">อีเมล</th>
                        <th className="px-4 py-3 font-semibold">จำนวนเงิน</th>
                        <th className="px-4 py-3 font-semibold">รหัสอ้างอิง</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {slips.map((s) => (
                        <tr key={s.transRef} className="hover:bg-slate-50">
                          <td className="px-4 py-3 text-slate-600 text-xs tabular-nums">
                            {formatShortDateTime(s.verifiedAt)}
                          </td>
                          <td className="px-4 py-3">
                            {s.imageUrl ? (
                              <img
                                src={s.imageUrl}
                                className="w-10 h-10 object-cover rounded-md border border-slate-200 cursor-pointer hover:scale-150 transition-transform origin-left"
                                alt="slip"
                              />
                            ) : (
                              <div className="w-10 h-10 bg-slate-100 rounded-md flex items-center justify-center text-[10px] text-slate-400">
                                N/A
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-800">{s.userName || '-'}</td>
                          <td className="px-4 py-3 text-slate-500 text-xs">{s.userEmail || '-'}</td>
                          <td className="px-4 py-3 font-bold text-emerald-700 tabular-nums">
                            ฿{s.amount.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-slate-400">
                            {s.extractedRef || s.transRef}
                          </td>
                        </tr>
                      ))}
                      {slips.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-500 text-xs">
                            ยังไม่มีประวัติการโอนเงิน
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )
        )}

        {/* TAB 2: Analytics Funnel & Service Health */}
        {activeTab === 'analytics' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Conversion Funnel &amp; ฟีเจอร์ยอดนิยม
                </h3>
                <p className="text-xs text-slate-500">
                  สถิติสรุปรายวันสำหรับติดตามการเปลี่ยนผู้เข้าชมเป็นสมาชิกและสุขภาพระบบเสียง
                </p>
              </div>
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                {([7, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setAnalyticsDays(d)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                      analyticsDays === d
                        ? 'bg-white text-indigo-700 shadow-2xs border border-slate-200'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {d} วันล่าสุด
                  </button>
                ))}
              </div>
            </div>

            {isLoadingAnalytics || !analytics ? (
              <div className="flex items-center justify-center h-48">
                <RefreshCw size={24} className="animate-spin text-indigo-600" />
              </div>
            ) : (
              <>
                {/* 4 KPI Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="p-4 rounded-xl border border-slate-200 bg-white">
                    <div className="text-[11px] font-semibold text-slate-500">ผู้เข้าใช้งาน (Sessions)</div>
                    <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                      {analytics.totals.visits.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 bg-white">
                    <div className="text-[11px] font-semibold text-slate-500">เข้าสู่ระบบ Google</div>
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="text-2xl font-black text-indigo-700 tabular-nums">
                        {analytics.totals.signups_or_logins.toLocaleString()}
                      </span>
                      <span className="text-xs font-semibold text-slate-400 tabular-nums">
                        ({formatPct(analytics.totals.signups_or_logins, analytics.totals.visits)})
                      </span>
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 bg-white">
                    <div className="text-[11px] font-semibold text-slate-500">เปิดดูแพ็กเกจ (Paywall)</div>
                    <div className="text-2xl font-black text-amber-700 mt-1 tabular-nums">
                      {analytics.totals.paywall_opened.toLocaleString()}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-slate-200 bg-white">
                    <div className="text-[11px] font-semibold text-slate-500">ชำระเงินสำเร็จ</div>
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="text-2xl font-black text-emerald-700 tabular-nums">
                        {analytics.totals.payment_succeeded.toLocaleString()}
                      </span>
                      <span className="text-xs font-semibold text-slate-400 tabular-nums">
                        ({formatPct(analytics.totals.payment_succeeded, analytics.totals.paywall_opened)})
                      </span>
                    </div>
                  </div>
                </div>

                {/* Funnel Progression + Daily Chart */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Conversion Funnel Breakdown */}
                  <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                        <TrendingUp size={16} className="text-indigo-600" />
                        <span>ขั้นตอนการเปลี่ยนเป็นลูกค้า (Funnel)</span>
                      </h4>
                      <span className="text-[11px] text-slate-400">{analytics.days} วัน</span>
                    </div>
                    <div className="space-y-3">
                      {[
                        { label: '1. เข้าใช้งานแอป (Visits)', value: analytics.totals.visits, color: 'bg-slate-700' },
                        { label: '2. ลงชื่อเข้าใช้ (Login)', value: analytics.totals.signups_or_logins, color: 'bg-indigo-600' },
                        { label: '3. ใช้งานฟีเจอร์หลัก (Active)', value: analytics.totals.feature_active, color: 'bg-sky-600' },
                        { label: '4. เปิดหน้าแพ็กเกจ (Paywall)', value: analytics.totals.paywall_opened, color: 'bg-amber-500' },
                        { label: '5. ส่งสลิปชำระเงิน (Submitted)', value: analytics.totals.payment_submitted, color: 'bg-orange-500' },
                        { label: '6. เปิดสิทธิ์สำเร็จ (Paid)', value: analytics.totals.payment_succeeded, color: 'bg-emerald-600' },
                      ].map((step) => {
                        const maxBase = Math.max(
                          1,
                          analytics.totals.visits,
                          analytics.totals.feature_active,
                          analytics.totals.signups_or_logins
                        );
                        const widthPct = Math.max(step.value > 0 ? 4 : 0, Math.min(100, Math.round((step.value / maxBase) * 100)));
                        return (
                          <div key={step.label} className="space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-slate-700">{step.label}</span>
                              <span className="font-bold text-slate-900 tabular-nums">
                                {step.value.toLocaleString()}
                              </span>
                            </div>
                            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${step.color} transition-all`}
                                style={{ width: `${widthPct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Daily Trend Chart */}
                  <div className="p-5 rounded-xl border border-slate-200 bg-white flex flex-col">
                    <div className="flex items-center justify-between mb-4">
                      <h4 className="text-sm font-bold text-slate-900">แนวโน้มรายวัน</h4>
                      <span className="text-[11px] text-slate-400">เข้าใช้งาน · เปิดแพ็กเกจ · ชำระเงินสำเร็จ</span>
                    </div>
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={analytics.dailySeries} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                          <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} allowDecimals={false} />
                          <Tooltip
                            contentStyle={{
                              borderRadius: '12px',
                              border: '1px solid #e2e8f0',
                              fontSize: '12px',
                            }}
                          />
                          <Bar dataKey="visits" name="เข้าใช้งาน" fill="#6366f1" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="paywall_opened" name="เปิดแพ็กเกจ" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                          <Bar dataKey="payment_succeeded" name="ชำระสำเร็จ" fill="#10b981" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>

                {/* Feature Popularity + TTS/Karaoke Resilience Health */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-3">
                    <h4 className="text-sm font-bold text-slate-900">ฟีเจอร์ที่มีผู้ใช้งานมากที่สุด</h4>
                    {rankedFeatures.length === 0 ? (
                      <p className="text-xs text-slate-400 py-6 text-center">
                        ยังไม่มีสถิติการใช้งานฟีเจอร์ในช่วง {analytics.days} วันที่ผ่านมา
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100">
                        {rankedFeatures.map((item, idx) => (
                          <div key={item.key} className="py-2.5 flex items-center justify-between text-xs">
                            <div className="flex items-center gap-2.5">
                              <span className="w-5 h-5 rounded-md bg-slate-100 text-slate-600 font-bold flex items-center justify-center tabular-nums">
                                {idx + 1}
                              </span>
                              <span className="font-semibold text-slate-800">{item.label}</span>
                            </div>
                            <span className="font-bold text-indigo-700 tabular-nums">
                              {item.count.toLocaleString()} ครั้ง
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="p-5 rounded-xl border border-slate-200 bg-white space-y-4">
                    <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                      <Volume2 size={16} className="text-indigo-600" />
                      <span>สุขภาพบริการเสียงอ่าน (TTS) &amp; คาราโอเกะ</span>
                    </h4>
                    <div className="space-y-3">
                      <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold text-slate-800">Edge TTS Primary Availability</div>
                          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            เรียกใช้งาน {analytics.serviceHealth.ttsTotal.toLocaleString()} ครั้ง · สลับใช้เสียงเบราว์เซอร์อัตโนมัติ{' '}
                            {analytics.serviceHealth.ttsFallbackUsed.toLocaleString()} ครั้ง
                          </div>
                        </div>
                        <span
                          className={`text-lg font-black tabular-nums ${
                            analytics.serviceHealth.ttsPrimaryHealthPct >= 90
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {analytics.serviceHealth.ttsPrimaryHealthPct}%
                        </span>
                      </div>

                      <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                        <div>
                          <div className="text-xs font-bold text-slate-800">Karaoke Pipeline Health</div>
                          <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                            ทั้งหมด {analytics.serviceHealth.karaokeTotal.toLocaleString()} ครั้ง · พบข้อผิดพลาด{' '}
                            {analytics.serviceHealth.karaokeErrors.toLocaleString()} ครั้ง
                          </div>
                        </div>
                        <span
                          className={`text-lg font-black tabular-nums ${
                            analytics.serviceHealth.karaokeHealthPct >= 90
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {analytics.serviceHealth.karaokeHealthPct}%
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: System Health & Error Monitor */}
        {activeTab === 'errors' && (
          <div className="space-y-5">
            {/* AI Model Health Check Panel */}
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Cpu size={16} className="text-indigo-600 shrink-0" />
                    <h4 className="text-sm font-bold text-slate-900">
                      ตรวจสอบสุขภาพโมเดล AI (AI Model Health Check)
                    </h4>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    ยิงคำขอทดสอบขนาดเล็กไปยังโมเดล Gemini พร้อมกันทุกตัว เพื่อแยกแยะว่าเกิด 200 OK, 404, 429, 503 หรือ Timeout
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                    <button
                      type="button"
                      disabled={isRunningAiHealth}
                      onClick={() => {
                        setAiHealthMode('server');
                        setAiHealthError(null);
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                        aiHealthMode === 'server'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      คีย์เซิร์ฟเวอร์
                    </button>
                    <button
                      type="button"
                      disabled={isRunningAiHealth}
                      onClick={() => {
                        setAiHealthMode('byok');
                        setAiHealthError(null);
                      }}
                      className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                        aiHealthMode === 'byok'
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Key size={12} />
                      <span>คีย์ BYOK ของแอดมิน</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={isRunningAiHealth}
                    onClick={handleRunAiHealthCheck}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white text-xs font-bold transition-colors cursor-pointer"
                  >
                    <RefreshCw size={13} className={isRunningAiHealth ? 'animate-spin' : ''} />
                    <span>{isRunningAiHealth ? 'กำลังทดสอบโมเดล...' : 'ทดสอบโมเดล AI ตอนนี้'}</span>
                  </button>
                </div>
              </div>

              {aiHealthError && (
                <div className="px-5 py-3 bg-rose-50 border-b border-rose-200 text-xs text-rose-700 flex items-center gap-2">
                  <AlertCircle size={14} className="shrink-0" />
                  <span>{aiHealthError}</span>
                </div>
              )}

              {isRunningAiHealth ? (
                <div className="px-5 py-8 flex items-center justify-center gap-2.5 text-xs text-slate-500">
                  <RefreshCw size={16} className="animate-spin text-indigo-600" />
                  <span>กำลังทดสอบการเชื่อมต่อพร้อมกันทุกโมเดล (จำกัดเวลาสูงสุด 20 วินาที)...</span>
                </div>
              ) : aiHealthResults ? (
                <div>
                  <div className="px-5 py-2.5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      โหมดที่ทดสอบ:{' '}
                      <strong className="text-slate-800">
                        {aiHealthCheckedMode === 'byok' ? 'คีย์ BYOK ของแอดมิน' : 'Server API Key'}
                      </strong>
                    </span>
                    <span className="tabular-nums">
                      ตรวจล่าสุด: {formatShortDateTime(aiHealthCheckedAt || undefined)} · พร้อมใช้งาน{' '}
                      <strong className="text-slate-800">
                        {aiHealthResults.filter((r) => r.ok).length}/{aiHealthResults.length}
                      </strong>{' '}
                      โมเดล
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wide bg-white">
                          <th className="py-2.5 px-5">โมเดล</th>
                          <th className="py-2.5 px-4">สถานะ</th>
                          <th className="py-2.5 px-4 text-right">ความเร็ว</th>
                          <th className="py-2.5 px-5">รายละเอียด</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {aiHealthResults.map((row) => {
                          const isWarn =
                            !row.ok &&
                            (row.category === '503' ||
                              row.category === '429' ||
                              row.category === 'timeout');
                          const dotColor = row.ok
                            ? 'bg-emerald-600'
                            : isWarn
                            ? 'bg-amber-600'
                            : 'bg-rose-600';
                          const textColor = row.ok
                            ? 'text-emerald-700'
                            : isWarn
                            ? 'text-amber-700'
                            : 'text-rose-700';
                          const statusLabel = row.ok
                            ? '200 OK'
                            : row.category === 'timeout'
                            ? '504 Timeout'
                            : row.category === '503'
                            ? '503 High Demand'
                            : row.category === '429'
                            ? '429 Rate Limit'
                            : row.category === '404'
                            ? '404 Not Found'
                            : row.category === '400'
                            ? '400 Bad Request'
                            : row.category === 'invalid_key'
                            ? '401 Invalid Key'
                            : `${row.statusCode || 500} Error`;

                          return (
                            <tr key={row.model} className="hover:bg-slate-50/70 transition-colors">
                              <td className="py-3 px-5 font-mono font-semibold text-slate-900 whitespace-nowrap align-top">
                                {row.model}
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap align-top">
                                <span className={`inline-flex items-center gap-1.5 font-semibold tabular-nums ${textColor}`}>
                                  <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                                  <span>{statusLabel}</span>
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap align-top">
                                {row.latencyMs.toLocaleString()} ms
                              </td>
                              <td className="py-3 px-5 text-slate-600 align-top">
                                <div>{row.summary}</div>
                                {!row.ok && row.detail && row.detail !== row.summary && (
                                  <div className="mt-0.5 text-[11px] font-mono text-slate-500 break-words leading-snug">
                                    {row.detail}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="px-5 py-6 text-xs text-slate-500 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span>
                    ยังไม่ได้รันการทดสอบในเซสชันนี้ — กดปุ่ม <strong className="text-slate-700">ทดสอบโมเดล AI ตอนนี้</strong> เพื่อเช็กสถานะแต่ละโมเดลและเวลาตอบกลับแบบเรียลไทม์
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="p-4 rounded-xl border border-slate-200 bg-white">
                <div className="text-[11px] font-semibold text-slate-500">Error ที่ยังไม่แก้ไข</div>
                <div className="text-2xl font-black text-rose-700 mt-1 tabular-nums">
                  {errorSummary.openErrors.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 bg-white">
                <div className="text-[11px] font-semibold text-slate-500">พบใน 24 ชั่วโมงล่าสุด</div>
                <div className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                  {errorSummary.errors24h.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 bg-white">
                <div className="text-[11px] font-semibold text-slate-500">ปัญหาเสียงอ่าน (TTS)</div>
                <div className="text-2xl font-black text-amber-700 mt-1 tabular-nums">
                  {errorSummary.ttsIssues.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 bg-white">
                <div className="text-[11px] font-semibold text-slate-500">ปัญหาคาราโอเกะ</div>
                <div className="text-2xl font-black text-indigo-700 mt-1 tabular-nums">
                  {errorSummary.karaokeIssues.toLocaleString()}
                </div>
              </div>
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(['all', 'client', 'server', 'tts', 'karaoke'] as const).map((src) => (
                  <button
                    key={src}
                    type="button"
                    onClick={() => setErrorSourceFilter(src)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                      errorSourceFilter === src
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {src === 'all' ? 'ทุกแหล่งที่มา' : src.toUpperCase()}
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showResolvedErrors}
                  onChange={(e) => setShowResolvedErrors(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>แสดงรายการที่แก้ไขแล้วด้วย</span>
              </label>
            </div>

            {isLoadingErrors ? (
              <div className="flex items-center justify-center h-40">
                <RefreshCw size={24} className="animate-spin text-indigo-600" />
              </div>
            ) : filteredErrors.length === 0 ? (
              <div className="p-10 rounded-2xl border border-slate-200 bg-slate-50/50 text-center space-y-2">
                <CheckCircle2 size={28} className="text-emerald-600 mx-auto" />
                <div className="text-sm font-bold text-slate-800">ไม่พบข้อผิดพลาดที่ค้างอยู่</div>
                <p className="text-xs text-slate-500">ระบบทั้งหมดทำงานปกติตามตัวกรองที่เลือกครับ</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 overflow-hidden bg-white">
                {filteredErrors.map((err) => (
                  <div key={err.id} className="p-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span
                          className={`px-2 py-0.5 rounded-md font-bold uppercase ${
                            err.source === 'server'
                              ? 'bg-rose-100 text-rose-800'
                              : err.source === 'tts'
                              ? 'bg-amber-100 text-amber-800'
                              : err.source === 'karaoke'
                              ? 'bg-purple-100 text-purple-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {err.source}
                        </span>
                        <span className="font-bold text-slate-700 tabular-nums">
                          เกิดซ้ำ {Number(err.count || 1).toLocaleString()} ครั้ง
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-slate-500 tabular-nums">
                          ล่าสุด {formatShortDateTime(err.lastSeenAt)}
                        </span>
                        {err.route && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="font-mono text-slate-500">{err.route}</span>
                          </>
                        )}
                        {err.resolved && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold">
                            แก้ไขแล้ว
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-mono text-slate-900 break-words leading-relaxed">
                        {err.message}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={resolvingErrorId === err.id}
                      onClick={() => void handleToggleErrorResolved(err)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 border transition-colors cursor-pointer disabled:opacity-50 ${
                        err.resolved
                          ? 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          : 'bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {err.resolved ? 'เปิดรายการอีกครั้ง' : 'ทำเครื่องหมายว่าแก้แล้ว'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: Community Karaoke Reports Moderation */}
        {activeTab === 'reports' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">คิวตรวจสอบรายงานเพลงชุมชน &amp; DMCA</h3>
                <p className="text-xs text-slate-500">
                  กดนำเพลงออกจากคลังชุมชนได้ทันทีใน 1 คลิก หากพบการแจ้งลิขสิทธิ์หรือเนื้อหาไม่เหมาะสม
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showResolvedReports}
                  onChange={(e) => setShowResolvedReports(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>แสดงคำร้องที่ดำเนินการแล้วด้วย</span>
              </label>
            </div>

            {isLoadingReports ? (
              <div className="flex items-center justify-center h-40">
                <RefreshCw size={24} className="animate-spin text-indigo-600" />
              </div>
            ) : filteredReports.length === 0 ? (
              <div className="p-10 rounded-2xl border border-slate-200 bg-slate-50/50 text-center space-y-2">
                <CheckCircle2 size={28} className="text-emerald-600 mx-auto" />
                <div className="text-sm font-bold text-slate-800">ไม่มีคำร้องรายงานเพลงที่ค้างอยู่</div>
                <p className="text-xs text-slate-500">คลังเพลงชุมชนเรียบร้อยดีครับ</p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 overflow-hidden bg-white">
                {filteredReports.map((rep) => (
                  <div
                    key={rep.id}
                    className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{rep.songTitle}</span>
                        {rep.artist && <span className="text-xs text-slate-500">· {rep.artist}</span>}
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                            rep.reason === 'copyright'
                              ? 'bg-rose-100 text-rose-800'
                              : rep.reason === 'inappropriate'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {REPORT_REASON_LABELS[rep.reason] || rep.reason}
                        </span>
                        {rep.status !== 'open' && (
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                              rep.status === 'removed'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            {rep.status === 'removed' ? 'นำออกจากชุมชนแล้ว' : 'ปิดคำร้องแล้ว'}
                          </span>
                        )}
                      </div>
                      {rep.details && (
                        <p className="text-xs text-slate-700 leading-relaxed">{rep.details}</p>
                      )}
                      <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-2">
                        <span>ผู้แจ้ง: {rep.reporterEmail || rep.reporterUid || '-'}</span>
                        <span>·</span>
                        <span className="font-mono">{rep.songKey}</span>
                        <span>·</span>
                        <span className="tabular-nums">{formatShortDateTime(rep.createdAt)}</span>
                      </div>
                    </div>

                    {rep.status === 'open' && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyReportId === rep.id}
                          onClick={() => void handleResolveReport(rep, 'remove_from_community')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 size={14} />
                          <span>นำเพลงออกจากชุมชน</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyReportId === rep.id}
                          onClick={() => void handleResolveReport(rep, 'dismiss')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <XCircle size={14} />
                          <span>ปิดคำร้อง</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 5: Private Admin Team Hub & Gemini Business Assistant */}
        {activeTab === 'team_hub' && <AdminTeamHubPanel />}
      </div>
    </div>
  );
}
