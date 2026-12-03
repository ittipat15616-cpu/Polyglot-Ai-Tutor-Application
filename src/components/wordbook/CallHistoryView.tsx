import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  FileText,
  History,
  Loader2,
  MessageSquareText,
  PhoneCall,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { auth } from '../../firebase';
import { getFirebaseAuthHeaders } from '../../services/authHeaders';
import {
  applyServerByokUsageSnapshot,
  consumeByokFreeQuota,
  getByokQuotaStatus,
  getStoredByokKey,
  hasActiveByokKey,
} from '../../services/byokService';
import {
  applyServerSubscriptionSnapshot,
  loadUserSubscription,
} from '../../services/subscriptionService';
import {
  attachStudySheetToCallHistory,
  deleteCallHistoryEntry,
  getCachedCallHistory,
  MAX_CALL_HISTORY_ENTRIES,
  syncCallHistoryWithFirestore,
} from '../../services/callHistoryService';
import {
  AI_CALL_MODE_LABELS,
  AI_CALL_MODE_SHORT_LABELS,
  AiCallHistoryEntry,
  AiCallMode,
  CallHistoryStudySheet,
} from '../../types/callHistory';

interface CallHistoryViewProps {
  onNavigateTab?: (tabId: string) => void;
}

type ModeFilter = 'all' | AiCallMode;
type DetailTab = 'sheet' | 'transcript';

const MODE_FILTER_OPTIONS: Array<{ id: ModeFilter; label: string }> = [
  { id: 'all', label: 'ทั้งหมด' },
  { id: 'free_talk', label: AI_CALL_MODE_SHORT_LABELS.free_talk },
  { id: 'roleplay', label: AI_CALL_MODE_SHORT_LABELS.roleplay },
  { id: 'duo_studio', label: AI_CALL_MODE_SHORT_LABELS.duo_studio },
  { id: 'classroom', label: AI_CALL_MODE_SHORT_LABELS.classroom },
];

const LANG_LABEL: Record<string, string> = {
  TH: 'ภาษาไทย',
  EN: 'ภาษาอังกฤษ',
  CN: 'ภาษาจีน',
};

function formatDateThai(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

function formatClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('th-TH', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return '--:--';
  }
}

function formatDuration(sec: number): string {
  const safe = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h} ชม. ${String(m).padStart(2, '0')} นาที`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatTotalMinutes(totalSeconds: number): string {
  const mins = Math.round(totalSeconds / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h} ชม. ${m} นาที`;
  }
  return `${mins} นาที`;
}

function buildCopyText(entry: AiCallHistoryEntry): string {
  const lines: string[] = [];
  lines.push(`${entry.title}`);
  lines.push(
    `${AI_CALL_MODE_LABELS[entry.mode]} · ${LANG_LABEL[entry.lang] || entry.lang} · ${formatDateThai(entry.startedAt)} เวลา ${formatClock(entry.startedAt)}–${formatClock(entry.endedAt)} น. (${formatDuration(entry.durationSeconds)})`
  );
  if (entry.participantSummary) {
    lines.push(`ผู้ร่วมสนทนา: ${entry.participantSummary}`);
  }
  lines.push('');

  if (entry.studySheet) {
    lines.push('=== ชีทสรุปบทเรียน ===');
    if (entry.studySheet.overview) {
      lines.push(entry.studySheet.overview);
      lines.push('');
    }
    if (entry.studySheet.keyTakeaways.length > 0) {
      lines.push('ประเด็นสำคัญ:');
      entry.studySheet.keyTakeaways.forEach((pt, idx) => lines.push(`${idx + 1}. ${pt}`));
      lines.push('');
    }
    if (entry.studySheet.vocabularyOrTerms && entry.studySheet.vocabularyOrTerms.length > 0) {
      lines.push('คำศัพท์ / คอนเซปต์สำคัญ:');
      entry.studySheet.vocabularyOrTerms.forEach((v) =>
        lines.push(`- ${v.term}: ${v.meaning}${v.example ? ` (ตัวอย่าง: ${v.example})` : ''}`)
      );
      lines.push('');
    }
    if (entry.studySheet.practiceQuestions && entry.studySheet.practiceQuestions.length > 0) {
      lines.push('คำถามทบทวน:');
      entry.studySheet.practiceQuestions.forEach((q, idx) => {
        lines.push(`Q${idx + 1}: ${q.question}`);
        if (q.answer) lines.push(`A${idx + 1}: ${q.answer}`);
      });
      lines.push('');
    }
    if (entry.studySheet.nextStepAdvice) {
      lines.push(`คำแนะนำต่อยอด: ${entry.studySheet.nextStepAdvice}`);
      lines.push('');
    }
  } else {
    if (entry.keywords.length > 0) {
      lines.push(`คีย์เวิร์ด: ${entry.keywords.join(', ')}`);
    }
    if (entry.coveredTopics.length > 0) {
      lines.push('หัวข้อที่พูดถึง:');
      entry.coveredTopics.forEach((t, idx) => lines.push(`${idx + 1}. ${t}`));
    }
    lines.push('');
  }

  if (entry.transcript.length > 0) {
    lines.push('=== บทสนทนา ===');
    entry.transcript.forEach((t) => {
      lines.push(`${t.speaker}: ${t.text}`);
      if (t.textTh) lines.push(`  (${t.textTh})`);
    });
  }
  return lines.join('\n').trim();
}

export const CallHistoryView: React.FC<CallHistoryViewProps> = ({ onNavigateTab }) => {
  const [entries, setEntries] = useState<AiCallHistoryEntry[]>(() => getCachedCallHistory());
  const [isSyncing, setIsSyncing] = useState(false);
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detailTabById, setDetailTabById] = useState<Record<string, DetailTab>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealedQa, setRevealedQa] = useState<Record<string, boolean>>({});

  // On-demand AI Study Sheet generation for calls without one yet
  const [generatingSheetId, setGeneratingSheetId] = useState<string | null>(null);
  const [sheetErrorById, setSheetErrorById] = useState<Record<string, string>>({});

  useEffect(() => {
    const refresh = () => setEntries(getCachedCallHistory());
    refresh();
    setIsSyncing(true);
    syncCallHistoryWithFirestore(true)
      .then(() => refresh())
      .finally(() => setIsSyncing(false));

    window.addEventListener('ai_call_history_updated', refresh);
    return () => window.removeEventListener('ai_call_history_updated', refresh);
  }, []);

  const stats = useMemo(() => {
    const totalDuration = entries.reduce((sum, e) => sum + (e.durationSeconds || 0), 0);
    const withSheet = entries.filter((e) => Boolean(e.studySheet)).length;
    const latest = entries[0] || null;
    const countByMode: Record<AiCallMode, number> = {
      free_talk: 0,
      roleplay: 0,
      duo_studio: 0,
      classroom: 0,
    };
    for (const e of entries) {
      countByMode[e.mode] = (countByMode[e.mode] || 0) + 1;
    }
    return { totalDuration, withSheet, latest, countByMode };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (modeFilter !== 'all' && entry.mode !== modeFilter) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.participantSummary.toLowerCase().includes(q) ||
        (entry.docFileName || '').toLowerCase().includes(q) ||
        AI_CALL_MODE_LABELS[entry.mode].toLowerCase().includes(q) ||
        entry.keywords.some((k) => k.toLowerCase().includes(q)) ||
        entry.coveredTopics.some((t) => t.toLowerCase().includes(q)) ||
        (entry.studySheet?.overview || '').toLowerCase().includes(q)
      );
    });
  }, [entries, modeFilter, searchQuery]);

  const handleCopy = async (entry: AiCallHistoryEntry) => {
    try {
      await navigator.clipboard.writeText(buildCopyText(entry));
      setCopiedId(entry.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 2200);
    } catch {}
  };

  const handleDelete = async (callId: string) => {
    await deleteCallHistoryEntry(callId);
    setConfirmDeleteId(null);
    if (expandedId === callId) setExpandedId(null);
  };

  const handleGenerateAiSheetForEntry = async (entry: AiCallHistoryEntry) => {
    if (generatingSheetId) return;
    if (!auth.currentUser) {
      setSheetErrorById((prev) => ({
        ...prev,
        [entry.id]: 'กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนสร้างชีทสรุป AI ครับ',
      }));
      return;
    }
    if (entry.transcript.length === 0) {
      setSheetErrorById((prev) => ({
        ...prev,
        [entry.id]: 'สายนี้ไม่มีข้อความบทสนทนาเพียงพอสำหรับสร้างชีทสรุปครับ',
      }));
      return;
    }

    setGeneratingSheetId(entry.id);
    setSheetErrorById((prev) => {
      const next = { ...prev };
      delete next[entry.id];
      return next;
    });

    try {
      const headers = await getFirebaseAuthHeaders();
      const activeByokKey = hasActiveByokKey() ? getStoredByokKey() : null;
      const byokQuota = getByokQuotaStatus('roleplay_report');
      const useByok = Boolean(activeByokKey && byokQuota.remaining > 0);
      const paidWithCredits = !useByok;

      const resp = await fetch('/api/classroom-summary', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          subjectTitle: entry.title,
          teachLang: entry.lang,
          transcript: entry.transcript.map((t) => ({
            speakerName: t.speaker,
            text: t.text,
          })),
          memory: {
            currentPage: 1,
            totalPages: 1,
            coveredTopics: entry.coveredTopics,
            extractedKeywords: entry.keywords,
            rollingSummary: entry.coveredTopics.join(' · '),
            lastUtterance: entry.transcript[entry.transcript.length - 1]?.text || '',
            studentQuestions: [],
            reconnectCount: 0,
          },
          durationSeconds: entry.durationSeconds,
          useByokQuota: useByok,
          byokKey: useByok ? activeByokKey : undefined,
          paidWithCredits,
        }),
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.usedAiAnalysis) {
        if (resp.status === 402 || data?.insufficientCredits) {
          if (data?.subscription) applyServerSubscriptionSnapshot(data.subscription);
          setSheetErrorById((prev) => ({
            ...prev,
            [entry.id]: 'เครดิตไม่เพียงพอ (ต้องใช้ 1 เครดิต) หรือเชื่อมต่อคีย์ BYOK ฟรีครับ',
          }));
        } else {
          setSheetErrorById((prev) => ({
            ...prev,
            [entry.id]: data?.error || 'ไม่สามารถสร้างชีทสรุป AI ได้ในขณะนี้',
          }));
        }
        return;
      }

      if (paidWithCredits) {
        if (data?.subscription) applyServerSubscriptionSnapshot(data.subscription);
        else void loadUserSubscription(true);
      } else {
        if (data?.byokUsage) applyServerByokUsageSnapshot(data.byokUsage);
        else void consumeByokFreeQuota('roleplay_report').catch(() => {});
      }

      const generatedSheet: CallHistoryStudySheet = {
        title: entry.title,
        overview: String(data.summaryTh || ''),
        keyTakeaways: Array.isArray(data.shortNotes) ? data.shortNotes : [],
        vocabularyOrTerms: Array.isArray(data.keywords)
          ? data.keywords.map((k: any) => ({
              term: String(k?.term || ''),
              meaning: String(k?.explanationTh || ''),
            }))
          : undefined,
        practiceQuestions: Array.isArray(data.reviewQuestions)
          ? data.reviewQuestions.map((q: any) => ({
              question: String(q?.question || ''),
              answer: String(q?.answer || ''),
            }))
          : undefined,
        nextStepAdvice: data.nextStudyAdvice ? String(data.nextStudyAdvice) : undefined,
      };

      await attachStudySheetToCallHistory(entry.id, generatedSheet);
      setDetailTabById((prev) => ({ ...prev, [entry.id]: 'sheet' }));
    } catch (err: any) {
      setSheetErrorById((prev) => ({
        ...prev,
        [entry.id]: err?.message || 'เกิดข้อผิดพลาดในการสร้างชีทสรุป',
      }));
    } finally {
      setGeneratingSheetId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold text-slate-500 mb-1">
            <History size={14} className="text-indigo-600" />
            <span>บันทึกอัตโนมัติครบทั้ง 4 โหมดวิดีโอคอล</span>
            {isSyncing && (
              <span className="inline-flex items-center gap-1 text-slate-400">
                <Loader2 size={12} className="animate-spin" /> กำลังซิงก์ข้อมูล
              </span>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            บันทึกประวัติการคอลกับ AI & ชีทสรุปบทเรียน
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            รวบรวมประวัติการสนทนาและชีทสรุปจากคุยอิสระ, Roleplay, AI คุยกันเอง และห้องเรียนอาจารย์ AI เก็บย้อนหลังสูงสุด {MAX_CALL_HISTORY_ENTRIES} สายล่าสุด
          </p>
        </div>

        {onNavigateTab && (
          <button
            type="button"
            onClick={() => onNavigateTab('video_call')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <PhoneCall size={14} />
            <span>ไปหน้าวิดีโอคอล AI</span>
          </button>
        )}
      </div>

      {/* Single-Elevation Summary Strip */}
      <div id="tutorial-callhistory-stats" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-xs font-semibold text-slate-500">ประวัติคอลที่เก็บไว้</div>
          <div className="text-2xl font-extrabold text-slate-900 tabular-nums mt-1">
            {entries.length}{' '}
            <span className="text-sm font-semibold text-slate-400">/ {MAX_CALL_HISTORY_ENTRIES}</span>
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">ตัดรายการเก่าอัตโนมัติเมื่อเกิน 100 สาย</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-xs font-semibold text-slate-500">เวลาคอลสะสมทั้งหมด</div>
          <div className="text-2xl font-extrabold text-indigo-600 tabular-nums mt-1">
            {formatTotalMinutes(stats.totalDuration)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
            อาจารย์ AI {stats.countByMode.classroom} · Duo {stats.countByMode.duo_studio}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-xs font-semibold text-slate-500">มีชีทสรุป AI พร้อมทบทวน</div>
          <div className="text-2xl font-extrabold text-emerald-600 tabular-nums mt-1">
            {stats.withSheet}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">กดสร้างเพิ่มย้อนหลังได้ทุกสาย</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <div className="text-xs font-semibold text-slate-500">สายล่าสุด</div>
          <div className="text-base font-extrabold text-slate-900 truncate mt-1.5">
            {stats.latest ? AI_CALL_MODE_SHORT_LABELS[stats.latest.mode] : 'ยังไม่มีประวัติ'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 tabular-nums truncate">
            {stats.latest
              ? `${formatDateThai(stats.latest.startedAt)} · ${formatClock(stats.latest.startedAt)}–${formatClock(stats.latest.endedAt)} น.`
              : 'เริ่มคอลแรกเพื่อบันทึกอัตโนมัติ'}
          </div>
        </div>
      </div>

      {/* Empty State vs Populated List */}
      {entries.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200 p-10 text-center space-y-4">
          <div className="w-16 h-16 mx-auto rounded-2xl bg-indigo-50 text-indigo-600 border border-indigo-200 flex items-center justify-center">
            <History size={28} />
          </div>
          <div className="max-w-md mx-auto space-y-1.5">
            <h2 className="text-xl font-extrabold text-slate-900">ยังไม่มีประวัติการคอลกับ AI</h2>
            <p className="text-sm text-slate-500 leading-relaxed">
              เมื่อคุณวางสายจากการคอลกับ AI ในโหมดใดก็ได้ (คุยอิสระ, Roleplay, AI คุยกันเอง หรือห้องเรียนอาจารย์ AI) ระบบจะบันทึกวันที่ ช่วงเวลา บทสนทนา และชีทสรุปไว้ที่นี่ให้อัตโนมัติครับ
            </p>
          </div>
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('video_call')}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold transition-colors cursor-pointer"
            >
              <PhoneCall size={14} />
              <span>เริ่มวิดีโอคอลกับ AI</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Search & 4-Mode Filter Toolbar */}
          <div
            id="tutorial-callhistory-toolbar"
            className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between"
          >
            <div className="relative flex-1 min-w-0">
              <Search
                size={15}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ค้นหาชื่อวิชา หัวข้อ คำสำคัญ หรือเนื้อหาที่คุย..."
                className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-indigo-400 focus:bg-white transition-colors"
              />
            </div>

            <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200/70 overflow-x-auto">
              {MODE_FILTER_OPTIONS.map((opt) => {
                const count =
                  opt.id === 'all' ? entries.length : stats.countByMode[opt.id] || 0;
                const active = modeFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setModeFilter(opt.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
                      active
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label} ({count})
                  </button>
                );
              })}
            </div>
          </div>

          {/* Filtered Call List */}
          {filteredEntries.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">
              ไม่พบประวัติการคอลที่ตรงกับตัวกรองหรือคำค้นหา
            </div>
          ) : (
            <div id="tutorial-callhistory-list" className="space-y-3">
              {filteredEntries.map((entry) => {
                const isExpanded = expandedId === entry.id;
                const activeDetailTab: DetailTab =
                  detailTabById[entry.id] || (entry.studySheet ? 'sheet' : 'sheet');
                const isGenerating = generatingSheetId === entry.id;
                const sheetErr = sheetErrorById[entry.id];
                const byokQuota = getByokQuotaStatus('roleplay_report');
                const canUseByokFree = hasActiveByokKey() && byokQuota.remaining > 0;

                return (
                  <div
                    key={entry.id}
                    className="bg-white rounded-2xl border border-slate-200 overflow-hidden transition-colors"
                  >
                    {/* Summary Row */}
                    <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                        className="min-w-0 flex-1 text-left space-y-1.5 cursor-pointer group"
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-semibold text-slate-500">
                          <span className="text-indigo-700 font-bold">
                            {AI_CALL_MODE_LABELS[entry.mode]}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span>{LANG_LABEL[entry.lang] || entry.lang}</span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="tabular-nums">{formatDateThai(entry.startedAt)}</span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="inline-flex items-center gap-1 tabular-nums text-slate-700">
                            <Clock size={12} className="text-slate-400" />
                            {formatClock(entry.startedAt)}–{formatClock(entry.endedAt)} น. (
                            {formatDuration(entry.durationSeconds)})
                          </span>
                        </div>

                        <h3 className="text-base sm:text-lg font-extrabold text-slate-900 group-hover:text-indigo-700 transition-colors leading-snug">
                          {entry.title}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
                          {entry.participantSummary && <span>{entry.participantSummary}</span>}
                          {entry.docFileName && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              <span className="truncate max-w-xs">ไฟล์: {entry.docFileName}</span>
                            </>
                          )}
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="tabular-nums">{entry.transcript.length} ช่วงสนทนา</span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span
                            className={
                              entry.studySheet
                                ? 'text-emerald-700 font-semibold'
                                : 'text-slate-400'
                            }
                          >
                            {entry.studySheet ? 'มีชีทสรุป AI แล้ว' : 'บันทึกบทสนทนาอัตโนมัติ'}
                          </span>
                        </div>

                        {!isExpanded && entry.studySheet?.overview && (
                          <p className="text-xs text-slate-600 line-clamp-2 pt-1 leading-relaxed">
                            {entry.studySheet.overview}
                          </p>
                        )}
                      </button>

                      {/* Row Actions */}
                      <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-start">
                        <button
                          type="button"
                          onClick={() => void handleCopy(entry)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
                          title="คัดลอกชีทสรุปและบทสนทนา"
                        >
                          {copiedId === entry.id ? (
                            <>
                              <Check size={13} className="text-emerald-600" />
                              <span className="text-emerald-700">คัดลอกแล้ว</span>
                            </>
                          ) : (
                            <>
                              <Copy size={13} />
                              <span>คัดลอก</span>
                            </>
                          )}
                        </button>

                        {confirmDeleteId === entry.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleDelete(entry.id)}
                              className="px-2.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                            >
                              ยืนยันลบ
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-bold cursor-pointer whitespace-nowrap"
                            >
                              ยกเลิก
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(entry.id)}
                            className="p-2 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="ลบรายการนี้"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                          className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                          aria-label={isExpanded ? 'ซ่อนรายละเอียด' : 'ดูรายละเอียด'}
                        >
                          {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                        </button>
                      </div>
                    </div>

                    {/* Expanded Detail Area (Hairline divider, zero nested cards) */}
                    {isExpanded && (
                      <div className="border-t border-slate-200/80 bg-slate-50/50 px-4 sm:px-5 py-4 space-y-4">
                        {/* Inner View Switcher */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex items-center bg-slate-200/70 p-1 rounded-xl">
                            <button
                              type="button"
                              onClick={() =>
                                setDetailTabById((prev) => ({ ...prev, [entry.id]: 'sheet' }))
                              }
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors ${
                                activeDetailTab === 'sheet'
                                  ? 'bg-white text-slate-900 shadow-2xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <FileText size={13} />
                              <span>ชีทสรุปบทเรียน</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDetailTabById((prev) => ({
                                  ...prev,
                                  [entry.id]: 'transcript',
                                }))
                              }
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap transition-colors tabular-nums ${
                                activeDetailTab === 'transcript'
                                  ? 'bg-white text-slate-900 shadow-2xs'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              <MessageSquareText size={13} />
                              <span>บทสนทนาเต็ม ({entry.transcript.length})</span>
                            </button>
                          </div>

                          {!entry.studySheet && entry.transcript.length > 0 && (
                            <button
                              type="button"
                              disabled={isGenerating}
                              onClick={() => void handleGenerateAiSheetForEntry(entry)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap transition-colors"
                            >
                              {isGenerating ? (
                                <Loader2 size={13} className="animate-spin" />
                              ) : (
                                <Sparkles size={13} />
                              )}
                              <span>
                                {isGenerating
                                  ? 'กำลังสร้างชีทสรุป...'
                                  : canUseByokFree
                                  ? 'สร้างชีทสรุป AI (ฟรี BYOK)'
                                  : 'สร้างชีทสรุป AI (1 เครดิต)'}
                              </span>
                            </button>
                          )}
                        </div>

                        {sheetErr && (
                          <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3.5 py-2.5">
                            {sheetErr}
                          </div>
                        )}

                        {activeDetailTab === 'sheet' ? (
                          entry.studySheet ? (
                            <div className="space-y-4">
                              {entry.studySheet.overview && (
                                <p className="text-sm text-slate-800 leading-relaxed">
                                  {entry.studySheet.overview}
                                </p>
                              )}

                              {entry.studySheet.keyTakeaways.length > 0 && (
                                <div className="space-y-1.5 pt-2 border-t border-slate-200/70">
                                  <h4 className="text-xs font-extrabold text-slate-700">
                                    ประเด็นสำคัญ (Short Notes)
                                  </h4>
                                  <ol className="space-y-1.5 text-sm text-slate-700 list-decimal pl-5">
                                    {entry.studySheet.keyTakeaways.map((item, idx) => (
                                      <li key={idx} className="leading-relaxed">
                                        {item}
                                      </li>
                                    ))}
                                  </ol>
                                </div>
                              )}

                              {entry.studySheet.vocabularyOrTerms &&
                                entry.studySheet.vocabularyOrTerms.length > 0 && (
                                  <div className="space-y-2 pt-2 border-t border-slate-200/70">
                                    <h4 className="text-xs font-extrabold text-slate-700">
                                      คำศัพท์ / คอนเซปต์สำคัญ
                                    </h4>
                                    <div className="divide-y divide-slate-200/70">
                                      {entry.studySheet.vocabularyOrTerms.map((v, idx) => (
                                        <div key={idx} className="py-2">
                                          <div className="text-sm font-bold text-slate-900">
                                            {v.term}
                                          </div>
                                          <div className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                                            {v.meaning}
                                          </div>
                                          {v.example && (
                                            <div className="text-xs text-slate-500 mt-0.5 italic">
                                              “{v.example}”
                                            </div>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                              {entry.studySheet.practiceQuestions &&
                                entry.studySheet.practiceQuestions.length > 0 && (
                                  <div className="space-y-2 pt-2 border-t border-slate-200/70">
                                    <h4 className="text-xs font-extrabold text-slate-700">
                                      คำถามทบทวนความเข้าใจ (คลิกเพื่อดูเฉลย)
                                    </h4>
                                    <div className="divide-y divide-slate-200/70">
                                      {entry.studySheet.practiceQuestions.map((qa, idx) => {
                                        const qaKey = `${entry.id}_${idx}`;
                                        const isOpen = Boolean(revealedQa[qaKey]);
                                        return (
                                          <div key={idx} className="py-2">
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setRevealedQa((prev) => ({
                                                  ...prev,
                                                  [qaKey]: !prev[qaKey],
                                                }))
                                              }
                                              className="w-full text-left flex items-center justify-between gap-2 text-sm font-semibold text-slate-900 hover:text-indigo-700 cursor-pointer"
                                            >
                                              <span>
                                                ข้อ {idx + 1}: {qa.question}
                                              </span>
                                              {isOpen ? (
                                                <ChevronUp size={14} className="shrink-0 text-slate-400" />
                                              ) : (
                                                <ChevronDown size={14} className="shrink-0 text-slate-400" />
                                              )}
                                            </button>
                                            {isOpen && qa.answer && (
                                              <p className="text-xs sm:text-sm text-emerald-800 mt-1.5 leading-relaxed">
                                                เฉลย: {qa.answer}
                                              </p>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}

                              {entry.studySheet.nextStepAdvice && (
                                <div className="pt-2 border-t border-slate-200/70 text-xs sm:text-sm text-indigo-800 leading-relaxed">
                                  <span className="font-bold">คำแนะนำต่อยอด: </span>
                                  {entry.studySheet.nextStepAdvice}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="space-y-3">
                              {entry.keywords.length > 0 && (
                                <div className="space-y-1">
                                  <div className="text-xs font-bold text-slate-600">
                                    คำสำคัญที่บันทึกไว้
                                  </div>
                                  <div className="text-sm font-medium text-indigo-800 leading-relaxed">
                                    {entry.keywords.join(' · ')}
                                  </div>
                                </div>
                              )}
                              {entry.coveredTopics.length > 0 && (
                                <div className="space-y-1">
                                  <div className="text-xs font-bold text-slate-600">
                                    หัวข้อและประเด็นที่พูดคุย
                                  </div>
                                  <ul className="space-y-1 text-xs sm:text-sm text-slate-700 list-disc pl-5">
                                    {entry.coveredTopics.map((topic, idx) => (
                                      <li key={idx}>{topic}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {entry.keywords.length === 0 && entry.coveredTopics.length === 0 && (
                                <p className="text-xs text-slate-500">
                                  สายนี้ยังไม่ได้สร้างชีทสรุป AI คุณสามารถกดปุ่ม “สร้างชีทสรุป AI” ด้านบน หรือกดแท็บ “บทสนทนาเต็ม” เพื่ออ่านข้อความทั้งหมดที่คุยไว้ได้เลยครับ
                                </p>
                              )}
                            </div>
                          )
                        ) : entry.transcript.length === 0 ? (
                          <div className="text-xs text-slate-500 py-2">
                            ไม่มีข้อความบทสนทนาที่บันทึกไว้ในสายนี้
                          </div>
                        ) : (
                          <div className="max-h-96 overflow-y-auto divide-y divide-slate-200/70 pr-1">
                            {entry.transcript.map((turn, idx) => (
                              <div key={idx} className="py-2.5 space-y-0.5">
                                <div className="flex items-center gap-2 text-xs">
                                  <span
                                    className={`font-extrabold ${
                                      turn.isUser ? 'text-emerald-700' : 'text-indigo-700'
                                    }`}
                                  >
                                    {turn.speaker}
                                  </span>
                                  {turn.roleTag && (
                                    <span className="text-slate-400">· {turn.roleTag}</span>
                                  )}
                                  {turn.timestamp && (
                                    <span className="text-slate-400 tabular-nums ml-auto">
                                      {formatClock(turn.timestamp)}
                                    </span>
                                  )}
                                </div>
                                <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                                  {turn.text}
                                </p>
                                {turn.textTh && (
                                  <p className="text-xs text-slate-500 leading-relaxed">
                                    {turn.textTh}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CallHistoryView;
