import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Globe,
  Loader2,
  Play,
  Scissors,
  Search,
  Sparkles,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { KaraokeLanguage, KaraokeLine } from '../../types/karaoke';
import { ResolveKaraokeResult } from '../../services/karaokeService';
import {
  detectKaraokeLanguageFromText,
  detectNeedsSmartSplit,
  getKaraokeLanguageMeta,
  hasSyncedLrcTimestamps,
  KARAOKE_LANGUAGE_OPTIONS,
  OTHER_LANGUAGE_OPTIONS,
  parsePastedLyricsToLines,
  smartSplitLongLyrics,
} from '../../utils/karaokeUtils';

interface KaraokeImportChooserModalProps {
  resolved: NonNullable<ResolveKaraokeResult['resolved']>;
  isOtherLanguagesHub: boolean;
  byokQuota: {
    hasKey: boolean;
    canUseFree: boolean;
    remaining: number;
    limit: number;
    perCycleUnitThai?: string;
  };
  isBusy: boolean;
  onClose: () => void;
  onRetryLrcSearch: (query: string, language: KaraokeLanguage) => Promise<void>;
  onOpenFreeLyricsOnly: (params: {
    language: KaraokeLanguage;
    languageLabel: string;
    lines: KaraokeLine[];
    isSynced: boolean;
    lrcSource: 'lrclib' | 'manual' | 'plain' | 'none';
  }) => void;
  onRunAiTranslate: (params: {
    language: KaraokeLanguage;
    languageLabel: string;
    lines: KaraokeLine[];
    isSynced: boolean;
    lrcSource: 'lrclib' | 'manual' | 'plain';
    publishToCommunity: boolean;
  }) => void;
}

export const KaraokeImportChooserModal: React.FC<KaraokeImportChooserModalProps> = ({
  resolved,
  isOtherLanguagesHub,
  byokQuota,
  isBusy,
  onClose,
  onRetryLrcSearch,
  onOpenFreeLyricsOnly,
  onRunAiTranslate,
}) => {
  const hasAutoLyrics = Array.isArray(resolved.rawLines) && resolved.rawLines.length > 0;

  const [selectedLang, setSelectedLang] = useState<KaraokeLanguage>(() => {
    if (isOtherLanguagesHub && (resolved.language === 'en' || resolved.language === 'zh')) {
      return detectKaraokeLanguageFromText(
        `${resolved.title} ${resolved.artist} ${(resolved.rawLines || []).slice(0, 6).map((l) => l.text).join(' ')}`,
        'ja'
      );
    }
    return resolved.language || (isOtherLanguagesHub ? 'ja' : 'en');
  });
  const [customLangLabel, setCustomLangLabel] = useState(
    resolved.language === 'other' ? resolved.languageLabel || '' : ''
  );
  const [publishToCommunity, setPublishToCommunity] = useState(true);

  // Missing-lyrics helpers
  const [lrcQuery, setLrcQuery] = useState(() =>
    resolved.title
      .replace(/\([^)]*\)/g, '')
      .replace(/\[[^\]]*\]/g, '')
      .replace(/official|music video|lyric video|mv|hd|4k|lyrics/gi, '')
      .trim()
  );
  const [lrcSearching, setLrcSearching] = useState(false);
  const [pastedLyrics, setPastedLyrics] = useState('');
  const [stripSectionHeaders, setStripSectionHeaders] = useState(true);

  useEffect(() => {
    setSelectedLang(
      isOtherLanguagesHub && (resolved.language === 'en' || resolved.language === 'zh')
        ? detectKaraokeLanguageFromText(
            `${resolved.title} ${resolved.artist} ${(resolved.rawLines || []).slice(0, 6).map((l) => l.text).join(' ')}`,
            'ja'
          )
        : resolved.language || (isOtherLanguagesHub ? 'ja' : 'en')
    );
  }, [resolved.videoId, resolved.language, isOtherLanguagesHub, resolved.title, resolved.artist, resolved.rawLines]);

  // Auto-detect language when user pastes manual lyrics in Other Languages hub
  useEffect(() => {
    if (!pastedLyrics.trim() || !isOtherLanguagesHub) return;
    const detected = detectKaraokeLanguageFromText(pastedLyrics.slice(0, 600), selectedLang);
    if (detected && detected !== 'en' && detected !== 'zh') {
      setSelectedLang(detected);
    }
  }, [pastedLyrics, isOtherLanguagesHub]);

  const langOptions = isOtherLanguagesHub ? OTHER_LANGUAGE_OPTIONS : KARAOKE_LANGUAGE_OPTIONS;
  const langMeta = getKaraokeLanguageMeta(selectedLang, customLangLabel);

  const needsSmartSplit = useMemo(() => detectNeedsSmartSplit(pastedLyrics), [pastedLyrics]);
  const pastedPreview = useMemo(() => {
    if (!pastedLyrics.trim()) return null;
    return parsePastedLyricsToLines(pastedLyrics, {
      fallbackDuration: resolved.durationSec || 240,
      stripSectionHeaders,
      autoSplitLongLines: false,
    });
  }, [pastedLyrics, resolved.durationSec, stripSectionHeaders]);

  const activeLines: KaraokeLine[] = useMemo(() => {
    if (hasAutoLyrics) {
      return resolved.rawLines.map((l, idx) => ({
        index: idx,
        timeSec: l.timeSec,
        endSec: l.endSec,
        text: l.text,
        thaiTranslation: '',
      }));
    }
    return pastedPreview?.lines || [];
  }, [hasAutoLyrics, resolved.rawLines, pastedPreview]);

  const activeIsSynced = hasAutoLyrics ? resolved.isSynced : Boolean(pastedPreview?.isSynced);
  const activeSource: 'lrclib' | 'manual' | 'plain' | 'none' = hasAutoLyrics
    ? resolved.lrcSource
    : pastedPreview && pastedPreview.lines.length > 0
    ? 'manual'
    : 'none';

  const handleSmartSplit = () => {
    const split = smartSplitLongLyrics(pastedLyrics, { stripSectionHeaders });
    setPastedLyrics(split);
  };

  const handleSearchLrc = async () => {
    if (!lrcQuery.trim() || lrcSearching) return;
    setLrcSearching(true);
    try {
      await onRetryLrcSearch(lrcQuery.trim(), selectedLang);
    } finally {
      setLrcSearching(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-4 bg-slate-900/55 backdrop-blur-xs overflow-y-auto">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-2xl w-full overflow-hidden my-auto">
        {/* Header with Song Preview */}
        <div className="p-4 sm:p-5 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={resolved.thumbnailUrl}
              alt={resolved.title}
              className="w-16 h-11 rounded-xl object-cover border border-slate-200 shrink-0 bg-slate-100"
            />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                {resolved.title}
              </h3>
              <div className="flex items-center gap-1.5 text-xs text-slate-500 flex-wrap mt-0.5">
                <span className="truncate max-w-[200px]">{resolved.artist}</span>
                <span>·</span>
                {hasAutoLyrics ? (
                  <span className="text-emerald-700 font-bold">
                    พบเนื้อร้อง {resolved.rawLines.length} ท่อน ({resolved.isSynced ? 'ซิงก์เวลาแล้ว' : 'ข้อความธรรมดา'})
                  </span>
                ) : (
                  <span className="text-amber-700 font-bold">ไม่พบเนื้อร้องอัตโนมัติ (เล่นคลิปได้ทันที)</span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 shrink-0"
            aria-label="ปิดหน้าต่าง"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-4 max-h-[78vh] overflow-y-auto">
          {/* Language Selector Row */}
          <div className="flex flex-wrap items-center gap-2.5 bg-slate-50 rounded-2xl border border-slate-200 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-bold text-slate-700">
              <Globe size={14} className="text-teal-600" />
              <span>ภาษาของเพลงนี้:</span>
            </div>
            <select
              value={selectedLang}
              onChange={(e) => setSelectedLang(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500"
            >
              {langOptions.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.labelTh} ({opt.shortCode})
                </option>
              ))}
            </select>
            {selectedLang === 'other' && (
              <input
                type="text"
                value={customLangLabel}
                onChange={(e) => setCustomLangLabel(e.target.value.slice(0, 30))}
                placeholder="ระบุชื่อภาษา (เช่น ตากาล็อก)"
                className="px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-teal-500 flex-1 min-w-[150px]"
              />
            )}
          </div>

          {/* When NO automatic lyrics were found: offer Retry LRCLIB + Paste Lyrics + Play Immediately */}
          {!hasAutoLyrics && (
            <div className="space-y-3.5">
              {/* Option A: Quick LRCLIB Retry */}
              <div className="rounded-2xl border border-slate-200 p-3.5 space-y-2 bg-white">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">
                    1) ลองค้นหาเนื้อเพลงใหม่จากฐานข้อมูล (เผื่อชื่อคลิป YouTube ยาวเกินไป)
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={lrcQuery}
                    onChange={(e) => setLrcQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleSearchLrc()}
                    placeholder="พิมพ์ชื่อเพลง + ศิลปินสั้นๆ (เช่น Lemon Kenshi Yonezu)"
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    disabled={lrcSearching || !lrcQuery.trim()}
                    onClick={handleSearchLrc}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-xs inline-flex items-center gap-1.5 shrink-0"
                  >
                    {lrcSearching ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                    <span>ค้นหาอีกครั้ง</span>
                  </button>
                </div>
              </div>

              {/* Option B: Paste Custom Lyrics with Smart Split & Live Preview */}
              <div className="rounded-2xl border border-teal-200 bg-teal-50/35 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-extrabold text-teal-900">
                    <FileText size={14} className="text-teal-600" />
                    <span>2) วางเนื้อเพลงเองได้เลย (รองรับทั้งข้อความธรรมดาและ LRC [mm:ss])</span>
                  </div>
                  {pastedPreview && pastedPreview.lines.length > 0 && (
                    <span className="text-[11px] font-bold text-teal-700 tabular-nums">
                      แบ่งได้ {pastedPreview.lines.length} ท่อน
                      {hasSyncedLrcTimestamps(pastedLyrics) ? ' · มีเวลา LRC' : ' · จับเวลาในสตูดิโอได้'}
                    </span>
                  )}
                </div>

                <textarea
                  rows={5}
                  value={pastedLyrics}
                  onChange={(e) => setPastedLyrics(e.target.value)}
                  placeholder="วางเนื้อเพลงที่นี่ (แยกบรรทัดละ 1 ท่อน หรือวางข้อความยาวๆ แล้วกดปุ่มแบ่งท่อนอัตโนมัติได้) — หรือเว้นว่างไว้เพื่อกดเข้าเล่นคลิปก่อนแล้วค่อยวางในสตูดิโอก็ได้ครับ"
                  className="w-full px-3 py-2.5 rounded-xl bg-white border border-slate-200 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500 leading-relaxed"
                />

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <label className="inline-flex items-center gap-1.5 text-slate-600 font-medium cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={stripSectionHeaders}
                      onChange={(e) => setStripSectionHeaders(e.target.checked)}
                      className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                    />
                    <span>ตัดหัวข้อ [Verse] / [Chorus] ออกอัตโนมัติ</span>
                  </label>

                  {needsSmartSplit && (
                    <button
                      type="button"
                      onClick={handleSmartSplit}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 font-bold transition-colors"
                    >
                      <Scissors size={12} />
                      <span>พบข้อความยาว · กดแบ่งท่อนอัตโนมัติ (ฟรี)</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Mode Chooser Cards: 100% Free Lyrics-Only vs AI Translate + Reading */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Card 1: 100% FREE Lyrics-Only (or Play Video Now if 0 lyrics) */}
            <div className="rounded-2xl border-2 border-emerald-200 bg-emerald-50/40 p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-emerald-900">
                    {activeLines.length > 0 ? 'เปิดเฉพาะเนื้อร้อง (ส่วนตัว)' : 'เข้าสตูดิโอเล่นคลิปทันที'}
                  </span>
                  <span className="text-[11px] font-extrabold text-emerald-700 bg-white border border-emerald-200 px-2 py-0.5 rounded-md">
                    ฟรี 100%
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {activeLines.length > 0
                    ? '0 เครดิต · ไม่หักสิทธิ์ BYOK · เล่นคลิปร้องตามและจับเวลาส่วนตัวได้ทันที (ยังไม่แชร์ชุมชนจนกว่าจะแปลและใส่คำอ่าน)'
                    : '0 เครดิต · ไม่หักสิทธิ์ BYOK · เปิดดู/ฟังคลิป YouTube ในสตูดิโอได้ทันที แล้วค่อยวางเนื้อเพลงข้างในเมื่อไหร่ก็ได้'}
                </p>
              </div>

              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  onOpenFreeLyricsOnly({
                    language: langMeta.code,
                    languageLabel: langMeta.labelTh,
                    lines: activeLines,
                    isSynced: activeIsSynced,
                    lrcSource: activeSource,
                  })
                }
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 shadow-2xs transition-colors"
              >
                <Play size={13} fill="currentColor" />
                <span>
                  {activeLines.length > 0
                    ? `เปิดเนื้อร้องฟรี (${activeLines.length} ท่อน)`
                    : 'เข้าสตูดิโอเล่นคลิปเลย (ฟรี)'}
                </span>
              </button>
            </div>

            {/* Card 2: AI Translate + Reading + Vocab Deck */}
            <div
              className={`rounded-2xl border-2 p-4 flex flex-col justify-between gap-3 ${
                activeLines.length > 0
                  ? 'border-indigo-200 bg-indigo-50/40'
                  : 'border-slate-200 bg-slate-50 opacity-70'
              }`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-indigo-950 inline-flex items-center gap-1">
                    <Sparkles size={13} className="text-indigo-600" />
                    <span>ให้ AI แปลไทย + ใส่{langMeta.readingLabelTh}</span>
                  </span>
                  <span className="text-[11px] font-bold text-indigo-700 bg-white border border-indigo-200 px-2 py-0.5 rounded-md tabular-nums">
                    {byokQuota.hasKey && byokQuota.canUseFree
                      ? `BYOK ฟรี (${byokQuota.remaining}/${byokQuota.limit})`
                      : '2 เครดิต'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  ได้ครบทั้งคำแปลไทย, {langMeta.readingLabelTh}ทุกท่อน, คลังคำศัพท์เด่น และปลดล็อกสิทธิ์แชร์เพลงลงคลังชุมชน
                </p>

                {activeLines.length >= 4 && (
                  <label className="flex items-start gap-2 pt-1 text-[11px] text-slate-700 font-semibold cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={publishToCommunity}
                      onChange={(e) => setPublishToCommunity(e.target.checked)}
                      className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="leading-snug">
                      <Users size={11} className="inline mr-1 text-emerald-600" />
                      แชร์ลงคลังชุมชนทันทีหลังแปลเสร็จ{' '}
                      <span className="text-slate-400 font-normal">
                        (หรือเอาติ๊กออกเพื่อไปปรับเวลาก่อนแล้วค่อยกดแชร์ทีหลัง)
                      </span>
                    </span>
                  </label>
                )}
              </div>

              <button
                type="button"
                disabled={isBusy || activeLines.length === 0}
                onClick={() =>
                  onRunAiTranslate({
                    language: langMeta.code,
                    languageLabel: langMeta.labelTh,
                    lines: activeLines,
                    isSynced: activeIsSynced,
                    lrcSource: activeSource === 'none' ? 'manual' : activeSource,
                    publishToCommunity: activeLines.length >= 4 && publishToCommunity,
                  })
                }
                className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 shadow-2xs transition-colors"
              >
                {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Wand2 size={13} />}
                <span>
                  {activeLines.length > 0
                    ? `แปลไทย + ${langMeta.readingLabelTh}ด้วย AI`
                    : 'วางเนื้อร้องก่อนเพื่อใช้ AI แปล'}
                </span>
              </button>
            </div>
          </div>

          {hasAutoLyrics && (
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500 px-1">
              <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
              <span>
                เลือกเปิดฟรีไปก่อนได้เสมอ แล้วค่อยกดให้ AI แปลไทยและใส่{langMeta.readingLabelTh}ทีหลังจากในสตูดิโอได้ทุกเมื่อครับ
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default KaraokeImportChooserModal;
