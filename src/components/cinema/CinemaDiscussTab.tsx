import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  MessageSquare,
  PhoneCall,
  Sparkles,
  Theater,
  Users,
} from 'lucide-react';
import {
  CinemaChunkData,
  CinemaClipSummary,
  CinemaLine,
  CinemaVideoSession,
} from '../../types/cinema';
import { WordbookEntry } from '../../types/wordbook';
import { ByokQuotaStatus } from '../../services/byokService';
import {
  buildDiscussVideoPrompt,
  DiscussVideoMode,
} from '../../utils/cinemaPracticeUtils';

interface CinemaDiscussTabProps {
  session: CinemaVideoSession;
  lines: CinemaLine[];
  totalAvailableTranscriptLines: number;
  expressions: CinemaChunkData['keyExpressions'];
  savedWordsInClip: WordbookEntry[];
  clipSummary?: CinemaClipSummary;
  isSummarizingClip: boolean;
  summarizeError: string | null;
  summaryByokQuota: ByokQuotaStatus;
  onSummarizeClip: () => void;
  onDiscussWithAiTutor?: (prompt: string) => void;
  onOpenSrsWordbook?: () => void;
}

const MODE_OPTIONS: Array<{
  id: DiscussVideoMode;
  title: string;
  desc: string;
  icon: typeof MessageSquare;
}> = [
  {
    id: 'discussion',
    title: 'คุยแลกเปลี่ยนจากคลิป',
    desc: 'อาจารย์ AI ตั้งคำถามปลายเปิดจากเนื้อหาคลิป ชวนคุยต่อยอดและแก้ประโยคให้เป็นธรรมชาติ',
    icon: MessageSquare,
  },
  {
    id: 'roleplay',
    title: 'สวมบทบาทต่อจากฉาก',
    desc: 'เล่นบทบาทสมมติต่อจากบทสนทนาในคลิปทันที ฝึกโต้ตอบสดในสถานการณ์จริง',
    icon: Theater,
  },
  {
    id: 'vocab_drill',
    title: 'ฝึกใช้ศัพท์จากคลิป',
    desc: 'อาจารย์ AI ชวนแต่งประโยคและทดสอบใช้คำศัพท์ที่เลือกจากสมุด SRS และสำนวนในคลิป',
    icon: Sparkles,
  },
];

const CinemaDiscussTab: React.FC<CinemaDiscussTabProps> = ({
  session,
  lines,
  totalAvailableTranscriptLines,
  expressions,
  savedWordsInClip,
  clipSummary,
  isSummarizingClip,
  summarizeError,
  summaryByokQuota,
  onSummarizeClip,
  onDiscussWithAiTutor,
  onOpenSrsWordbook,
}) => {
  const [mode, setMode] = useState<DiscussVideoMode>('discussion');
  const [customTopic, setCustomTopic] = useState('');
  const [summaryExpanded, setSummaryExpanded] = useState(true);

  // Collect selectable target words (saved SRS words from this clip + top key expressions)
  const selectableTerms = useMemo(() => {
    const seen = new Set<string>();
    const items: Array<{ word: string; meaningTh: string; fromSrs: boolean }> = [];
    for (const w of savedWordsInClip) {
      const k = w.word.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        items.push({ word: w.word, meaningTh: w.meaningTh, fromSrs: true });
      }
    }
    for (const e of expressions) {
      const k = e.expression.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        items.push({ word: e.expression, meaningTh: e.meaningTh, fromSrs: false });
      }
    }
    return items.slice(0, 14);
  }, [savedWordsInClip, expressions]);

  const [selectedTerms, setSelectedTerms] = useState<Set<string>>(
    () => new Set(selectableTerms.slice(0, 5).map((t) => t.word))
  );
  const seenTermsRef = useRef<Set<string>>(
    new Set(selectableTerms.map((t) => t.word))
  );

  // Auto-select newly saved SRS words or newly unlocked expressions while respecting manual unchecks
  useEffect(() => {
    const newlyAdded: string[] = [];
    for (const item of selectableTerms) {
      if (!seenTermsRef.current.has(item.word)) {
        seenTermsRef.current.add(item.word);
        newlyAdded.push(item.word);
      }
    }
    if (newlyAdded.length > 0) {
      setSelectedTerms((prev) => {
        const next = new Set(prev);
        for (const w of newlyAdded) {
          if (next.size < 8) next.add(w);
        }
        return next;
      });
    }
  }, [selectableTerms]);

  const toggleTerm = (word: string) => {
    setSelectedTerms((prev) => {
      const next = new Set(prev);
      if (next.has(word)) next.delete(word);
      else next.add(word);
      return next;
    });
  };

  // Use AI-tailored questions from full-clip summary when available, else deterministic starters
  const quickStarters = useMemo(() => {
    if (clipSummary && clipSummary.discussionQuestions.length > 0) {
      return clipSummary.discussionQuestions;
    }
    const isZh = session.language === 'zh';
    return isZh
      ? [
          `ช่วยสรุปประเด็นหลักของคลิป "${session.title.slice(0, 40)}" แล้วชวนฉันคุยเป็นภาษาจีนทีละคำถาม`,
          'อยากฝึกพูดออกความเห็นว่าชอบหรือไม่ชอบฉากนี้ พร้อมให้ช่วยปรับรูปประโยคให้เหมือนเจ้าของภาษา',
          'ลองสมมติเหตุการณ์ที่คล้ายกับในคลิปแล้วให้ฉันลองตอบโต้เป็นภาษาจีน',
        ]
      : [
          `Summarize the main idea of "${session.title.slice(0, 40)}" and ask me open-ended questions in English one by one`,
          'I want to share my opinion about this clip and practice sounding more natural in English',
          'Let us roleplay a follow-up scene inspired by this video using expressions from the clip',
        ];
  }, [clipSummary, session.language, session.title]);

  const handleLaunchDiscussion = (overrideTopic?: string) => {
    if (!onDiscussWithAiTutor) return;
    const prompt = buildDiscussVideoPrompt({
      session,
      mode,
      lines,
      selectedWords: Array.from(selectedTerms),
      expressions,
      clipSummary,
      customTopic: overrideTopic ?? customTopic,
    });
    onDiscussWithAiTutor(prompt);
  };

  const canSummarize = totalAvailableTranscriptLines >= 2;
  const summaryCostLabel = summaryByokQuota.canUseFree
    ? `ฟรี BYOK เหลือ ${summaryByokQuota.remaining}/${summaryByokQuota.limit}`
    : '1 เครดิต (แคชฟรีตลอดไป)';

  return (
    <div className="flex-1 overflow-y-auto p-3.5 space-y-4 min-h-[380px]">
      {/* Header Summary */}
      <div className="space-y-1">
        <div className="text-sm font-extrabold text-slate-900">
          ต่อยอดฝึกพูดกับอาจารย์ AI จากคลิปนี้
        </div>
        <div className="text-xs text-slate-500 leading-relaxed">
          ให้ AI อ่านสรุปเนื้อหาทั้งคลิปไว้ล่วงหน้า แล้วส่งเข้าสายวิดีโอคอลเพื่อคุยสดได้ครบทุกประเด็นโดยไม่เพิ่มค่าคอล
        </div>
      </div>

      {/* Deep Clip Memory Summary Card */}
      <div
        className={`rounded-2xl border p-3.5 space-y-3 ${
          clipSummary
            ? 'bg-emerald-50/50 border-emerald-200'
            : 'bg-indigo-50/50 border-indigo-200'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                clipSummary
                  ? 'bg-emerald-600 text-white'
                  : 'bg-indigo-600 text-white'
              }`}
            >
              {clipSummary ? <CheckCircle2 size={17} /> : <FileText size={17} />}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-extrabold text-slate-900">
                {clipSummary
                  ? 'สรุปเนื้อหาทั้งคลิปพร้อมคุยกับ AI แล้ว'
                  : 'สรุปเนื้อหาทั้งคลิปไว้คุยกับ AI'}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
                {clipSummary
                  ? `แคชเก็บไว้แล้ว · ใช้คุยซ้ำฟรี 0 เครดิต · อ่านครบ ${clipSummary.lineCount} บรรทัด`
                  : `อ่านบทพูดทั้งคลิป (${totalAvailableTranscriptLines} บรรทัด) ย่อเหลือ ~250 คำ · แคชไว้ใช้ซ้ำฟรี`}
              </div>
            </div>
          </div>

          {clipSummary && (
            <button
              type="button"
              onClick={() => setSummaryExpanded((prev) => !prev)}
              className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-bold text-slate-700 hover:bg-white/80 inline-flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
            >
              <span>{summaryExpanded ? 'ซ่อน' : 'อ่านสรุป'}</span>
              {summaryExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          )}
        </div>

        {!clipSummary ? (
          <div className="space-y-2">
            <button
              type="button"
              disabled={!canSummarize || isSummarizingClip}
              onClick={onSummarizeClip}
              className="w-full min-h-[42px] px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              {isSummarizingClip ? (
                <>
                  <Loader2 size={15} className="animate-spin" />
                  <span>กำลังอ่านบทพูดทั้งคลิปและสรุปเนื้อหา...</span>
                </>
              ) : (
                <>
                  <Sparkles size={15} />
                  <span>สรุปเนื้อหาทั้งคลิปไว้คุยกับ AI · {summaryCostLabel}</span>
                </>
              )}
            </button>

            {!canSummarize && (
              <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                คลิปนี้ยังไม่มีบทพูด/ซับไตเติล กรุณาโหลดซับไตเติลหรือวางสคริปต์ในแท็บ "บทพูด" ก่อนกดสรุปครับ
              </div>
            )}

            {summarizeError && (
              <div className="text-[11px] text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                {summarizeError}
              </div>
            )}
          </div>
        ) : (
          summaryExpanded && (
            <div className="space-y-2.5 pt-1 border-t border-emerald-200/70">
              <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-line">
                {clipSummary.summaryTh}
              </p>

              {clipSummary.keyCharactersOrSpeakers.length > 0 && (
                <div className="text-[11px] text-slate-700 flex items-start gap-1.5">
                  <Users size={13} className="text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold text-slate-900">ผู้พูด/ตัวละคร: </span>
                    {clipSummary.keyCharactersOrSpeakers.join(' · ')}
                  </div>
                </div>
              )}

              {clipSummary.mainThemes.length > 0 && (
                <div className="text-[11px] text-slate-700">
                  <span className="font-bold text-slate-900">ประเด็นหลัก: </span>
                  {clipSummary.mainThemes.join(' · ')}
                </div>
              )}
            </div>
          )
        )}
      </div>

      {/* Mode Selection */}
      <div className="space-y-2">
        <div className="text-xs font-bold text-slate-700">1. เลือกรูปแบบการฝึกคุย</div>
        <div className="space-y-2">
          {MODE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMode(opt.id)}
                className={`w-full text-left rounded-2xl border p-3 transition-all cursor-pointer flex items-start gap-3 ${
                  active
                    ? 'bg-sky-50/80 border-sky-400'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                }`}
              >
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    active ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  <Icon size={16} />
                </div>
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-extrabold text-slate-900">{opt.title}</div>
                  <div className="text-[11px] text-slate-600 leading-snug">{opt.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Selectable Vocab from SRS + Clip Expressions */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-700 tabular-nums">
            2. เลือกคำศัพท์ที่อยากฝึกใช้ในบทสนทนา ({selectedTerms.size})
          </span>
          {onOpenSrsWordbook && (
            <button
              type="button"
              onClick={onOpenSrsWordbook}
              className="text-[11px] font-bold text-sky-700 hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <BookOpen size={12} />
              <span>เปิดสมุด SRS</span>
            </button>
          )}
        </div>

        {selectableTerms.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-500">
            แตะคำศัพท์ในซับไตเติลแล้วกดบันทึกเข้าสมุด SRS คำเหล่านั้นจะมาปรากฏให้เลือกฝึกพูดที่นี่อัตโนมัติครับ
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {selectableTerms.map((item) => {
              const checked = selectedTerms.has(item.word);
              return (
                <button
                  key={item.word}
                  type="button"
                  onClick={() => toggleTerm(item.word)}
                  className={`min-h-[34px] px-2.5 py-1 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    checked
                      ? 'bg-sky-600 border-sky-600 text-white'
                      : item.fromSrs
                      ? 'bg-amber-50/80 border-amber-300 text-amber-950 hover:border-amber-400'
                      : 'bg-white border-slate-200 text-slate-700 hover:border-sky-300'
                  }`}
                  title={item.meaningTh}
                >
                  {checked && <Check size={12} />}
                  <span>{item.word}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Quick Conversation Starters & Custom Prompt */}
      <div className="space-y-2">
        <div className="text-xs font-bold text-slate-700">
          3. {clipSummary ? 'คำถามชวนคุยที่ AI สร้างจากเนื้อหาคลิปนี้' : 'หัวข้อหรือคำถามที่อยากคุย'} (ไม่บังคับ)
        </div>
        <div className="space-y-1.5">
          {quickStarters.map((starter, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => setCustomTopic(starter)}
              className={`w-full text-left px-3 py-2 rounded-xl border text-[11px] leading-snug transition-colors cursor-pointer ${
                customTopic === starter
                  ? 'bg-sky-50 border-sky-300 text-sky-900 font-semibold'
                  : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
              }`}
            >
              {starter}
            </button>
          ))}
        </div>
        <textarea
          value={customTopic}
          onChange={(e) => setCustomTopic(e.target.value)}
          rows={2}
          placeholder="หรือพิมพ์ประเด็นจากคลิปที่คุณอยากคุยกับอาจารย์ AI..."
          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
        />
      </div>

      {/* Primary Launch Action */}
      <div className="pt-1 space-y-2">
        <button
          type="button"
          disabled={!onDiscussWithAiTutor}
          onClick={() => handleLaunchDiscussion()}
          className="w-full min-h-[46px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 text-white text-xs font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          <PhoneCall size={16} />
          <span>
            {clipSummary
              ? 'เริ่มคุยสดกับอาจารย์ AI (พร้อมความจำทั้งคลิป)'
              : 'เริ่มคุยสดกับอาจารย์ AI จากคลิปนี้'}
          </span>
        </button>

        {onOpenSrsWordbook && (
          <button
            type="button"
            onClick={onOpenSrsWordbook}
            className="w-full min-h-[42px] px-4 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <BookOpen size={15} />
            <span>ไปทบทวนแฟลชการ์ดในสมุด SRS ({savedWordsInClip.length} คำจากคลิปนี้)</span>
          </button>
        )}
      </div>
    </div>
  );
};

export default CinemaDiscussTab;
