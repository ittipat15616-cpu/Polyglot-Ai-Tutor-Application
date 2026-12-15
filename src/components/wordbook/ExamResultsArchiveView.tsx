import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileCheck2,
  FileText,
  PenTool,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteMockTestResult,
  extractWritingEvaluations,
  hasRecordAiWriting,
  loadMockTestResultsHistory,
  MockTestResultRecord,
} from '../../services/userPersistence';

interface ExamResultsArchiveViewProps {
  lang?: 'EN' | 'CN' | 'ALL';
  variant?: 'page' | 'modal';
  onNavigateTab?: (tabId: string) => void;
}

type ResultFilter = 'all' | 'ai_writing';

function formatThaiDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('th-TH', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatScoreDisplay(rec: MockTestResultRecord): { primary: string; secondary?: string } {
  const isIelts = rec.level?.toUpperCase().includes('IELTS') || rec.maxScore === 9;
  if (isIelts) {
    return {
      primary: `Band ${Number(rec.score).toFixed(1)}`,
      secondary: `/ ${rec.maxScore}`,
    };
  }
  return {
    primary: `${Math.round(rec.score)}`,
    secondary: `/ ${rec.maxScore}`,
  };
}

export const ExamResultsArchiveView: React.FC<ExamResultsArchiveViewProps> = ({
  lang = 'ALL',
  variant = 'page',
  onNavigateTab,
}) => {
  const [records, setRecords] = useState<MockTestResultRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [filterMode, setFilterMode] = useState<ResultFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fetchRecords = useCallback(async () => {
    setIsLoading(true);
    try {
      const history = await loadMockTestResultsHistory();
      setRecords(history);
      // Auto-expand the most recent exam that has AI writing evaluations
      const firstAiWriting = history.find((rec) => {
        const matchesLang =
          lang === 'ALL' ? true : lang === 'CN' ? rec.lang === 'CN' : rec.lang !== 'CN';
        return matchesLang && hasRecordAiWriting(rec);
      });
      if (firstAiWriting) {
        const key = firstAiWriting.id || `${firstAiWriting.examId}_${firstAiWriting.createdAt}`;
        setExpandedIds((prev) => (Object.keys(prev).length === 0 ? { [key]: true } : prev));
      }
    } finally {
      setIsLoading(false);
    }
  }, [lang]);

  useEffect(() => {
    fetchRecords();
    const handleUpdate = () => {
      fetchRecords();
    };
    window.addEventListener('mock_results_updated', handleUpdate);
    return () => window.removeEventListener('mock_results_updated', handleUpdate);
  }, [fetchRecords]);

  // Language-filtered records
  const langRecords = useMemo(() => {
    return records.filter((rec) => {
      if (lang === 'ALL') return true;
      if (lang === 'CN') return rec.lang === 'CN';
      return rec.lang !== 'CN';
    });
  }, [records, lang]);

  // Summary KPIs
  const stats = useMemo(() => {
    const totalCount = langRecords.length;
    const aiWritingExams = langRecords.filter(hasRecordAiWriting);
    const totalAiWritingItems = aiWritingExams.reduce((sum, rec) => {
      const items = extractWritingEvaluations(rec);
      return sum + (items.length > 0 ? items.length : 1);
    }, 0);

    const avgPct =
      totalCount > 0
        ? Math.round(
            langRecords.reduce((sum, rec) => {
              const pct = rec.maxScore > 0 ? (rec.score / rec.maxScore) * 100 : 0;
              return sum + Math.min(100, Math.max(0, pct));
            }, 0) / totalCount
          )
        : 0;

    return {
      totalCount,
      aiWritingExamsCount: aiWritingExams.length,
      totalAiWritingItems,
      avgPct,
    };
  }, [langRecords]);

  // Filtered + searched list
  const visibleRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return langRecords.filter((rec) => {
      if (filterMode === 'ai_writing' && !hasRecordAiWriting(rec)) {
        return false;
      }
      if (!q) return true;

      const evals = extractWritingEvaluations(rec);
      const inWriting = evals.some(
        (ev) =>
          ev.itemLabel.toLowerCase().includes(q) ||
          ev.studentAnswer.toLowerCase().includes(q) ||
          ev.aiFeedback.toLowerCase().includes(q) ||
          (ev.promptHint && ev.promptHint.toLowerCase().includes(q))
      );

      return (
        rec.title.toLowerCase().includes(q) ||
        rec.examId.toLowerCase().includes(q) ||
        rec.level.toLowerCase().includes(q) ||
        rec.part.toLowerCase().includes(q) ||
        (rec.aiFeedback ? rec.aiFeedback.toLowerCase().includes(q) : false) ||
        inWriting
      );
    });
  }, [langRecords, filterMode, searchQuery]);

  const toggleExpand = (recKey: string) => {
    setExpandedIds((prev) => ({ ...prev, [recKey]: !prev[recKey] }));
  };

  const handleConfirmDelete = async (rec: MockTestResultRecord) => {
    if (!rec.id) return;
    setDeletingId(rec.id);
    try {
      await deleteMockTestResult(rec.id);
      setRecords((prev) => prev.filter((item) => item.id !== rec.id));
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const langLabel = lang === 'CN' ? 'ภาษาจีน (HSK)' : lang === 'EN' ? 'ภาษาอังกฤษ (IELTS / TOEIC)' : 'ทุกภาษา';

  return (
    <div className={variant === 'modal' ? 'space-y-5' : 'space-y-6'}>
      {/* Summary KPI Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">บันทึกผลสอบทั้งหมด</p>
            <p className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
              {stats.totalCount}
              <span className="text-xs font-medium text-slate-400 ml-1.5">ครั้ง</span>
            </p>
          </div>
          <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-600 flex items-center justify-center shrink-0">
            <FileCheck2 className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">ชุดที่มี AI ตรวจข้อเขียน</p>
            <p className="text-2xl font-bold text-indigo-700 tabular-nums mt-0.5">
              {stats.aiWritingExamsCount}
              <span className="text-xs font-medium text-slate-400 ml-1.5">
                ชุด ({stats.totalAiWritingItems} ข้อเขียน)
              </span>
            </p>
          </div>
          <div className="w-10 h-10 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
            <PenTool className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">คะแนนเฉลี่ยสะสม</p>
            <p className="text-2xl font-bold text-emerald-700 tabular-nums mt-0.5">
              {stats.totalCount > 0 ? `${stats.avgPct}%` : '—'}
            </p>
          </div>
          <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
            <Award className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-lg w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`flex-1 sm:flex-initial px-3.5 py-2 rounded-md text-xs font-semibold transition-all cursor-pointer ${
              filterMode === 'all'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            ทั้งหมด ({stats.totalCount})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('ai_writing')}
            className={`flex-1 sm:flex-initial px-3.5 py-2 rounded-md text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              filterMode === 'ai_writing'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            เฉพาะที่มี AI ตรวจข้อเขียน ({stats.aiWritingExamsCount})
          </button>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ค้นหาชุดข้อสอบ หรือคำในงานเขียน..."
            className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-indigo-400 text-slate-800 placeholder:text-slate-400"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="ล้างคำค้นหา"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Loading State */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="bg-white border border-slate-200 rounded-xl p-5 animate-pulse space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="h-4 w-56 bg-slate-200 rounded" />
                <div className="h-6 w-20 bg-slate-200 rounded" />
              </div>
              <div className="h-3 w-40 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      ) : langRecords.length === 0 ? (
        /* Empty State: No exam results yet */
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center">
          <div className="w-14 h-14 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto mb-4">
            <FileText className="w-7 h-7" />
          </div>
          <h3 className="text-base font-bold text-slate-900 mb-1.5">
            ยังไม่มีบันทึกผลสอบสำหรับ{langLabel}
          </h3>
          <p className="text-sm text-slate-500 max-w-md mx-auto leading-relaxed mb-5">
            เมื่อคุณทำข้อสอบจำลองและส่งตรวจ คะแนนรวม คะแนนรายพาร์ท และคำแนะนำข้อเขียนจาก AI (แต่งประโยค เรียงความ ย่อความ HSK และ IELTS Writing) จะถูกบันทึกไว้ที่นี่โดยอัตโนมัติ
          </p>
          {onNavigateTab && (
            <button
              type="button"
              onClick={() => onNavigateTab('mock_tests')}
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
            >
              <BookOpen className="w-4 h-4" />
              ไปทำข้อสอบจำลอง
            </button>
          )}
        </div>
      ) : visibleRecords.length === 0 ? (
        /* Empty Filtered State */
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <p className="text-sm font-semibold text-slate-800 mb-1">
            ไม่พบบันทึกผลสอบที่ตรงกับตัวกรอง
          </p>
          <p className="text-xs text-slate-500 mb-4">
            {filterMode === 'ai_writing'
              ? 'ยังไม่มีชุดข้อสอบที่มีผลตรวจข้อเขียนจาก AI ในภาษาที่เลือก ลองทำข้อสอบ HSK 4–6 หรือ IELTS Writing ดูนะครับ'
              : 'ลองล้างคำค้นหาหรือเปลี่ยนตัวกรอง'}
          </p>
          <button
            type="button"
            onClick={() => {
              setFilterMode('all');
              setSearchQuery('');
            }}
            className="px-4 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 rounded-lg transition-colors cursor-pointer"
          >
            แสดงผลสอบทั้งหมด
          </button>
        </div>
      ) : (
        /* Results List */
        <div className="space-y-3.5">
          {visibleRecords.map((rec, idx) => {
            const recKey = rec.id || `${rec.examId}_${rec.createdAt}_${idx}`;
            const hasAiWriting = hasRecordAiWriting(rec);
            const writingEvals = extractWritingEvaluations(rec);
            const hasExpandableAi = hasAiWriting || Boolean(rec.aiFeedback?.trim());
            const isExpanded = Boolean(expandedIds[recKey]);
            const scoreFmt = formatScoreDisplay(rec);
            const isChineseRec = rec.lang === 'CN';
            const isConfirmingDelete = Boolean(rec.id && confirmDeleteId === rec.id);

            return (
              <article
                key={recKey}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden transition-colors hover:border-slate-300"
              >
                {/* Main Header Row */}
                <div className="p-4 sm:p-5">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm sm:text-base font-bold text-slate-900 leading-snug">
                          {rec.title}
                        </h3>
                        {hasAiWriting && (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md">
                            <Sparkles className="w-3 h-3" />
                            AI ตรวจข้อเขียน
                          </span>
                        )}
                      </div>

                      {/* Unboxed Metadata Line */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                        <span className="font-semibold text-slate-700">{rec.level}</span>
                        <span aria-hidden="true">·</span>
                        <span>{rec.part}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Calendar className="w-3.5 h-3.5 text-slate-400" />
                          {formatThaiDateTime(rec.createdAt)}
                        </span>
                      </div>
                    </div>

                    {/* Score & Actions */}
                    <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0 border-t sm:border-t-0 border-slate-100 pt-3 sm:pt-0">
                      <div className="text-left sm:text-right">
                        <div className="flex items-baseline gap-1 sm:justify-end tabular-nums">
                          <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
                            {scoreFmt.primary}
                          </span>
                          {scoreFmt.secondary && (
                            <span className="text-xs font-medium text-slate-400">
                              {scoreFmt.secondary}
                            </span>
                          )}
                        </div>
                        <p
                          className={`text-[11px] font-semibold ${
                            rec.isPass ? 'text-emerald-600' : 'text-amber-600'
                          }`}
                        >
                          {rec.isPass ? 'ผ่านเกณฑ์' : 'ควรฝึกเพิ่มเติม'}
                        </p>
                      </div>

                      {rec.id && (
                        <div className="flex items-center">
                          {isConfirmingDelete ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingId === rec.id}
                                onClick={() => handleConfirmDelete(rec)}
                                className="px-2.5 py-1.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                              >
                                {deletingId === rec.id ? 'กำลังลบ...' : 'ยืนยันลบ'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                              >
                                ยกเลิก
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(rec.id || null)}
                              title="ลบบันทึกผลสอบนี้"
                              aria-label="ลบบันทึกผลสอบนี้"
                              className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Part Scores Strip */}
                  {rec.partScores && (
                    <div className="mt-3.5 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                      {rec.partScores.listening && rec.partScores.listening.max > 0 && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-500">การฟัง (Listening):</span>
                          <span className="font-bold text-slate-800 tabular-nums">
                            {Math.round(rec.partScores.listening.score)} / {rec.partScores.listening.max}
                          </span>
                        </div>
                      )}
                      {rec.partScores.reading && rec.partScores.reading.max > 0 && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-500">การอ่าน (Reading):</span>
                          <span className="font-bold text-slate-800 tabular-nums">
                            {Math.round(rec.partScores.reading.score)} / {rec.partScores.reading.max}
                          </span>
                        </div>
                      )}
                      {rec.partScores.writing && rec.partScores.writing.max > 0 && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-slate-500">การเขียน (Writing):</span>
                          <span className="font-bold text-indigo-700 tabular-nums">
                            {Math.round(rec.partScores.writing.score)} / {rec.partScores.writing.max}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Expand AI Writing / Evaluation Toggle */}
                  {hasExpandableAi && (
                    <div className="mt-3.5 pt-3 border-t border-slate-100 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => toggleExpand(recKey)}
                        className="inline-flex items-center gap-2 text-xs font-semibold text-indigo-700 hover:text-indigo-800 transition-colors cursor-pointer"
                      >
                        <PenTool className="w-3.5 h-3.5" />
                        {hasAiWriting
                          ? isExpanded
                            ? 'ซ่อนรายละเอียดข้อเขียนและคำแนะนำ AI'
                            : `ดูรายละเอียดข้อเขียนและคำแนะนำ AI${
                                writingEvals.length > 0 ? ` (${writingEvals.length} ข้อ)` : ''
                              }`
                          : isExpanded
                          ? 'ซ่อนคำแนะนำจาก AI'
                          : 'ดูคำแนะนำจาก AI'}
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {/* Expanded AI Writing Evaluations Body */}
                {hasExpandableAi && isExpanded && (
                  <div className="border-t border-slate-200 bg-slate-50/70 p-4 sm:p-5 space-y-4">
                    {/* Individual AI-Graded Writing Items */}
                    {writingEvals.length > 0 && (
                      <div className="space-y-3.5">
                        {writingEvals.map((ev, evIdx) => (
                          <div
                            key={`${recKey}_ev_${evIdx}`}
                            className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <h4 className="text-xs sm:text-sm font-bold text-slate-900">
                                  {ev.itemLabel}
                                </h4>
                                {ev.promptHint && (
                                  <p className="text-xs text-slate-500 mt-0.5">
                                    โจทย์/คำสำคัญ: <span className="font-medium text-slate-700">{ev.promptHint}</span>
                                  </p>
                                )}
                              </div>
                              {typeof ev.score === 'number' && typeof ev.maxScore === 'number' && (
                                <span className="text-xs font-bold text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-md tabular-nums">
                                  {ev.score} / {ev.maxScore} คะแนน
                                </span>
                              )}
                            </div>

                            {/* Student's Written Answer */}
                            <div className="bg-slate-50 border border-slate-200/80 rounded-lg p-3">
                              <p className="text-[11px] font-semibold text-slate-500 mb-1">
                                คำตอบที่คุณเขียน
                              </p>
                              <p
                                className={`text-slate-900 whitespace-pre-wrap leading-relaxed ${
                                  isChineseRec ? 'font-serif text-base' : 'text-sm'
                                }`}
                              >
                                {ev.studentAnswer || '(ไม่ได้กรอกคำตอบ)'}
                              </p>
                            </div>

                            {/* AI Feedback for this writing item */}
                            {ev.aiFeedback && (
                              <div className="bg-indigo-50/60 border border-indigo-100 rounded-lg p-3">
                                <p className="text-[11px] font-semibold text-indigo-700 flex items-center gap-1.5 mb-1">
                                  <Sparkles className="w-3.5 h-3.5" />
                                  คำแนะนำและผลการตรวจจาก AI
                                </p>
                                <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">
                                  {ev.aiFeedback}
                                </p>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Overall AI Feedback (IELTS Writing / Speaking or Summary) */}
                    {rec.aiFeedback && (
                      <div className="bg-white border border-indigo-200/70 rounded-xl p-4">
                        <p className="text-xs font-bold text-indigo-800 flex items-center gap-1.5 mb-1.5">
                          <Sparkles className="w-4 h-4" />
                          สรุปการประเมินภาพรวมจาก AI
                        </p>
                        <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">
                          {rec.aiFeedback}
                        </p>
                      </div>
                    )}

                    {/* Strengths & Areas for Improvement (IELTS Writing / Speaking) */}
                    {((rec.strengths && rec.strengths.length > 0) ||
                      (rec.weaknesses && rec.weaknesses.length > 0)) && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {rec.strengths && rec.strengths.length > 0 && (
                          <div className="bg-white border border-emerald-200/80 rounded-xl p-4">
                            <p className="text-xs font-bold text-emerald-700 flex items-center gap-1.5 mb-2">
                              <CheckCircle2 className="w-4 h-4" />
                              จุดแข็งที่ทำได้ดี
                            </p>
                            <ul className="space-y-1.5 text-xs text-slate-700 leading-relaxed">
                              {rec.strengths.map((item, sIdx) => (
                                <li key={sIdx} className="flex items-start gap-2">
                                  <span className="text-emerald-500 mt-0.5">•</span>
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {rec.weaknesses && rec.weaknesses.length > 0 && (
                          <div className="bg-white border border-amber-200/80 rounded-xl p-4">
                            <p className="text-xs font-bold text-amber-700 flex items-center gap-1.5 mb-2">
                              <PenTool className="w-4 h-4" />
                              จุดที่ควรพัฒนาต่อ
                            </p>
                            <ul className="space-y-1.5 text-xs text-slate-700 leading-relaxed">
                              {rec.weaknesses.map((item, wIdx) => (
                                <li key={wIdx} className="flex items-start gap-2">
                                  <span className="text-amber-500 mt-0.5">•</span>
                                  <span>{item}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default ExamResultsArchiveView;
