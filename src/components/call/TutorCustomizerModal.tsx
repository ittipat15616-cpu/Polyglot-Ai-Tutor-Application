import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Crown,
  Flame,
  Loader2,
  Lock,
  RotateCcw,
  Search,
  Sliders,
  Square,
  UserCheck,
  Volume2,
  X,
} from 'lucide-react';
import {
  CURATED_LIVE_VOICES,
  TUTOR_CORRECTION_OPTIONS,
  TUTOR_PERSONAS,
  TUTOR_PERSONA_MAP,
  TUTOR_SPEECH_OPTIONS,
  getDefaultTutorProfile,
  getEffectiveTutorName,
  type TutorCustomProfile,
  type TutorLang,
  type TutorPersonaDefinition,
  type TutorVoiceItem,
} from '../../data/tutorPersonas';
import {
  fetchTutorVoiceCatalog,
  fetchTutorVoicePreviewAudio,
} from '../../services/tutorProfileService';

interface TutorCustomizerModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: TutorLang;
  currentProfile: TutorCustomProfile;
  hasFullPageAccess: boolean;
  onSaveProfile: (next: TutorCustomProfile) => Promise<void> | void;
  onOpenSubscription?: (tab?: 'tiers' | 'topup' | 'lifetime') => void;
}

export const TutorCustomizerModal: React.FC<TutorCustomizerModalProps> = ({
  isOpen,
  onClose,
  lang,
  currentProfile,
  hasFullPageAccess,
  onSaveProfile,
  onOpenSubscription,
}) => {
  const [activeTab, setActiveTab] = useState<'persona' | 'voice'>('persona');
  const [draft, setDraft] = useState<TutorCustomProfile>(currentProfile);
  const [isSaving, setIsSaving] = useState(false);

  // Street Slang confirmation dialog
  const [showSlangWarning, setShowSlangWarning] = useState(false);

  // Voice catalog state
  const [voices, setVoices] = useState<TutorVoiceItem[]>(CURATED_LIVE_VOICES);
  const [totalAvailableVoices, setTotalAvailableVoices] = useState<number>(
    CURATED_LIVE_VOICES.length
  );
  const [isLoadingVoices, setIsLoadingVoices] = useState(false);
  const [genderFilter, setGenderFilter] = useState<'all' | 'male' | 'female'>('all');
  const [featuredOnly, setFeaturedOnly] = useState(true);
  const [voiceSearch, setVoiceSearch] = useState('');

  // Audio preview state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
  const [playingPreviewId, setPlayingPreviewId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setDraft(currentProfile);
      setPreviewError(null);
      setShowSlangWarning(false);
    } else {
      stopPreviewAudio();
    }
  }, [isOpen, currentProfile]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setIsLoadingVoices(true);
      const res = await fetchTutorVoiceCatalog({
        gender: genderFilter,
        search: voiceSearch,
        featuredOnly: voiceSearch.trim() ? false : featuredOnly,
      });
      if (!cancelled) {
        setVoices(res.voices);
        setTotalAvailableVoices(res.totalAvailable);
        setIsLoadingVoices(false);
      }
    }, voiceSearch.trim() ? 280 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, genderFilter, featuredOnly, voiceSearch]);

  useEffect(() => {
    return () => {
      stopPreviewAudio();
    };
  }, []);

  const stopPreviewAudio = () => {
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {}
      audioRef.current = null;
    }
    setPlayingPreviewId(null);
  };

  const handlePlayPreview = async (voice: TutorVoiceItem) => {
    setPreviewError(null);
    if (playingPreviewId === voice.id) {
      stopPreviewAudio();
      return;
    }
    stopPreviewAudio();
    setLoadingPreviewId(voice.id);
    try {
      const dataUrl = await fetchTutorVoicePreviewAudio({
        voiceName: voice.id,
        displayName: voice.displayName,
        lang,
      });
      const audio = new Audio(dataUrl);
      audioRef.current = audio;
      audio.onended = () => {
        setPlayingPreviewId(null);
        audioRef.current = null;
      };
      audio.onerror = () => {
        setPlayingPreviewId(null);
        setPreviewError('ไม่สามารถเล่นไฟล์เสียงตัวอย่างบนอุปกรณ์นี้ได้');
      };
      setPlayingPreviewId(voice.id);
      await audio.play();
    } catch (err: any) {
      setPreviewError(err?.message || 'ไม่สามารถโหลดตัวอย่างเสียงได้ในขณะนี้');
    } finally {
      setLoadingPreviewId(null);
    }
  };

  const handleSelectPersona = (persona: TutorPersonaDefinition) => {
    if (persona.isPremium && !hasFullPageAccess) {
      onOpenSubscription?.('tiers');
      return;
    }
    const recVoice =
      lang === 'CN'
        ? persona.recommendedVoiceCN
        : lang === 'TH'
        ? persona.recommendedVoiceTH
        : persona.recommendedVoiceEN;
    setDraft((prev) => ({
      ...prev,
      personaId: persona.id,
      voiceName: prev.voiceName === getDefaultTutorProfile(lang).voiceName ? recVoice : prev.voiceName,
      voiceDisplayName:
        prev.voiceName === getDefaultTutorProfile(lang).voiceName ? recVoice : prev.voiceDisplayName,
    }));
  };

  const handleToggleStreetSlang = () => {
    if (draft.streetSlangMode) {
      setDraft((prev) => ({ ...prev, streetSlangMode: false }));
    } else {
      setShowSlangWarning(true);
    }
  };

  const handleResetDefault = () => {
    stopPreviewAudio();
    setDraft(getDefaultTutorProfile(lang));
  };

  const handleSave = async () => {
    setIsSaving(true);
    stopPreviewAudio();
    try {
      await onSaveProfile({ ...draft, updatedAt: Date.now() });
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const selectedPersona = TUTOR_PERSONA_MAP[draft.personaId] || TUTOR_PERSONA_MAP.warm_default;
  const effectiveName = getEffectiveTutorName(draft, lang);
  const freePersonas = TUTOR_PERSONAS.filter((p) => !p.isPremium);
  const memberPersonas = TUTOR_PERSONAS.filter((p) => p.isPremium);

  const modalContent = (
    <div
      className="fixed inset-0 z-[120] bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white w-full sm:max-w-3xl max-h-[92vh] sm:max-h-[88vh] rounded-t-3xl sm:rounded-3xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-900 truncate">
              ปรับแต่ง AI ติวเตอร์ (คุยอิสระ)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 truncate">
              ติวเตอร์ปัจจุบัน: <span className="font-semibold text-slate-800">{effectiveName}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>{selectedPersona.nameTh}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>เสียง {draft.voiceDisplayName || draft.voiceName}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่างปรับแต่งติวเตอร์"
            className="w-10 h-10 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-100 bg-slate-50/70 shrink-0">
          <div className="inline-flex p-1 bg-slate-200/70 rounded-xl gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('persona')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'persona'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sliders size={15} />
              <span>บุคลิก & สไตล์การสอน (10 แบบ)</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('voice')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'voice'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Volume2 size={15} />
              <span>คลังเสียงติวเตอร์ ({totalAvailableVoices}+ เสียง)</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          {activeTab === 'persona' ? (
            <>
              {/* Free Personas (5) */}
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    บุคลิกมาตรฐาน (ใช้ได้ฟรีทุกคน · 5 แบบ)
                  </h3>
                  <span className="text-xs text-slate-500">เลือกเปลี่ยนได้ทันที</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {freePersonas.map((p) => {
                    const active = draft.personaId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectPersona(p)}
                        className={`text-left p-3.5 rounded-2xl border transition-all cursor-pointer flex flex-col gap-1 ${
                          active
                            ? 'bg-sky-50/70 border-sky-500 ring-1 ring-sky-500/30'
                            : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-slate-900">{p.nameTh}</span>
                          {active && (
                            <span className="text-xs font-semibold text-sky-700 inline-flex items-center gap-1 shrink-0">
                              <Check size={14} /> เลือกอยู่
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed">{p.descriptionTh}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          ชื่อแนะนำ: {lang === 'CN' ? p.defaultTutorNameCN : lang === 'TH' ? p.defaultTutorNameTH : p.defaultTutorNameEN}
                          {' · '}เสียงแนะนำ: {lang === 'CN' ? p.recommendedVoiceCN : p.recommendedVoiceEN}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Member / Lifetime Personas (5) */}
              <section className="space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900 inline-flex items-center gap-1.5">
                    <Crown size={15} className="text-amber-600" />
                    <span>บุคลิกพิเศษเฉพาะสมาชิก & ตลอดชีพ (5 แบบ)</span>
                  </h3>
                  {!hasFullPageAccess ? (
                    <button
                      type="button"
                      onClick={() => onOpenSubscription?.('tiers')}
                      className="text-xs font-bold text-amber-700 hover:text-amber-800 underline cursor-pointer"
                    >
                      อัปเกรดเพื่อปลดล็อกครบ 10 บุคลิก
                    </button>
                  ) : (
                    <span className="text-xs font-semibold text-emerald-700">
                      ปลดล็อกครบทั้งหมดแล้ว
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {memberPersonas.map((p) => {
                    const active = draft.personaId === p.id;
                    const locked = !hasFullPageAccess;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleSelectPersona(p)}
                        className={`text-left p-3.5 rounded-2xl border transition-all cursor-pointer flex flex-col gap-1 ${
                          locked
                            ? 'bg-slate-50/80 border-slate-200 hover:border-amber-300 opacity-90'
                            : active
                            ? 'bg-sky-50/70 border-sky-500 ring-1 ring-sky-500/30'
                            : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-slate-900">{p.nameTh}</span>
                          {locked ? (
                            <span className="text-[11px] font-semibold text-amber-700 inline-flex items-center gap-1 shrink-0">
                              <Lock size={12} /> เฉพาะสมาชิก
                            </span>
                          ) : active ? (
                            <span className="text-xs font-semibold text-sky-700 inline-flex items-center gap-1 shrink-0">
                              <Check size={14} /> เลือกอยู่
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed">{p.descriptionTh}</p>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          ชื่อแนะนำ: {lang === 'CN' ? p.defaultTutorNameCN : lang === 'TH' ? p.defaultTutorNameTH : p.defaultTutorNameEN}
                          {' · '}เสียงแนะนำ: {lang === 'CN' ? p.recommendedVoiceCN : p.recommendedVoiceEN}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Teaching & Speech Axes */}
              <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-800">
                    สไตล์การแก้คำผิด
                  </label>
                  <div className="space-y-1.5">
                    {TUTOR_CORRECTION_OPTIONS.map((opt) => {
                      const active = draft.correctionStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, correctionStyle: opt.id }))
                          }
                          className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
                            active
                              ? 'bg-sky-50/70 border-sky-500 text-slate-900'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="text-xs font-bold flex items-center justify-between">
                            <span>{opt.labelTh}</span>
                            {active && <Check size={13} className="text-sky-600" />}
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">{opt.descTh}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-800">
                    ความเร็วและระดับภาษา
                  </label>
                  <div className="space-y-1.5">
                    {TUTOR_SPEECH_OPTIONS.map((opt) => {
                      const active = draft.speechStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({ ...prev, speechStyle: opt.id }))
                          }
                          className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
                            active
                              ? 'bg-sky-50/70 border-sky-500 text-slate-900'
                              : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="text-xs font-bold flex items-center justify-between">
                            <span>{opt.labelTh}</span>
                            {active && <Check size={13} className="text-sky-600" />}
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5">{opt.descTh}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </section>

              {/* Custom Name & Trait */}
              <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-800">
                    ตั้งชื่อติวเตอร์เอง (ไม่บังคับ)
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={draft.customName}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, customName: e.target.value }))
                    }
                    placeholder={`ค่าเริ่มต้น: ${
                      lang === 'CN'
                        ? selectedPersona.defaultTutorNameCN
                        : lang === 'TH'
                        ? selectedPersona.defaultTutorNameTH
                        : selectedPersona.defaultTutorNameEN
                    }`}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-800">
                    นิสัยหรือหัวข้อเพิ่มเติม (ไม่บังคับ · สูงสุด 240 ตัวอักษร)
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={draft.customTrait}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, customTrait: e.target.value }))
                    }
                    placeholder="เช่น ชอบคุยเรื่องฟุตบอล อธิบายสั้นกระชับ ถามกลับทุกครั้ง"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15"
                  />
                </div>
              </section>

              {/* Street Slang / Unfiltered Casual Toggle */}
              <section className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                      <Flame size={16} className="text-orange-600 shrink-0" />
                      <span>โหมดภาษาดิบ & สแลงข้างถนน (Street Slang / Unfiltered Casual)</span>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      ปิดไว้เป็นค่าเริ่มต้น · เปิดเพื่อให้ติวเตอร์คุยสไตล์เพื่อนซี้ปากจัด ใช้สแลงและคำอุทานระดับในหนังได้จริง พร้อมช่วยแยกความแรงของคำ (ยังคงบล็อกคำเหยียดและการคุกคามตามเกณฑ์ความปลอดภัยของ AI)
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.streetSlangMode}
                    onClick={handleToggleStreetSlang}
                    className={`w-12 h-7 rounded-full transition-colors relative shrink-0 cursor-pointer ${
                      draft.streetSlangMode ? 'bg-orange-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                        draft.streetSlangMode ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {showSlangWarning && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
                    <div className="flex items-start gap-2 text-xs text-amber-900 leading-relaxed">
                      <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">ยืนยันการเปิดโหมดภาษาดิบ & สแลงข้างถนน?</p>
                        <p className="mt-1">
                          ติวเตอร์จะใช้ภาษาพูดกันเองสุดๆ แซวแรงแบบเพื่อนสนิท และอาจใช้คำอุทานหรือคำสบถระดับภาพยนตร์เพื่อให้คุณฟังเจ้าของภาษารู้เรื่อง ทั้งนี้ระบบความปลอดภัยของโมเดล AI จะยังคงป้องกันคำเหยียดเชื้อชาติ เพศ ศาสนา หรือการคุกคามรุนแรงอยู่เสมอ
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => setShowSlangWarning(false)}
                        className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 cursor-pointer"
                      >
                        ยกเลิก
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, streetSlangMode: true }));
                          setShowSlangWarning(false);
                        }}
                        className="px-3.5 py-2 rounded-lg text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 cursor-pointer"
                      >
                        ยืนยันเปิดโหมดนี้
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          ) : (
            /* ── VOICE LIBRARY TAB ── */
            <section className="space-y-4">
              {/* Filter Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <div className="relative flex-1">
                  <Search
                    size={15}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  />
                  <input
                    type="text"
                    value={voiceSearch}
                    onChange={(e) => setVoiceSearch(e.target.value)}
                    placeholder="ค้นหาชื่อเสียง, สำเนียง (UK/US/AU) หรือโทนเสียง (warm, deep, bright)..."
                    className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-sky-500 focus:ring-2 focus:ring-sky-500/15"
                  />
                </div>
                <div className="inline-flex p-1 bg-slate-100 rounded-xl gap-0.5 shrink-0">
                  {(['all', 'female', 'male'] as const).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setGenderFilter(g)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                        genderFilter === g
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {g === 'all' ? 'ทุกเพศ' : g === 'female' ? 'เสียงหญิง' : 'เสียงชาย'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setFeaturedOnly(true)}
                    className={`font-semibold cursor-pointer ${
                      featuredOnly && !voiceSearch.trim()
                        ? 'text-sky-700 underline underline-offset-4'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    เสียงคัดสรรยอดนิยม ({CURATED_LIVE_VOICES.length})
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => setFeaturedOnly(false)}
                    className={`font-semibold cursor-pointer ${
                      !featuredOnly || voiceSearch.trim()
                        ? 'text-sky-700 underline underline-offset-4'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    ดูทั้งหมดในคลัง Gemini Live ({totalAvailableVoices}+)
                  </button>
                </div>
                <span>กดปุ่มลำโพงเพื่อฟังเสียงจริงก่อนเริ่มสาย (ฟรี 0 เครดิต)</span>
              </div>

              {previewError && (
                <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
                  {previewError}
                </div>
              )}

              {isLoadingVoices ? (
                <div className="py-12 flex items-center justify-center gap-2 text-sm text-slate-500">
                  <Loader2 size={18} className="animate-spin text-sky-600" />
                  <span>กำลังโหลดคลังเสียง...</span>
                </div>
              ) : voices.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  ไม่พบเสียงที่ตรงกับคำค้นหา ลองเปลี่ยนคำค้นหรือเลือกดูทุกเพศครับ
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {voices.map((v) => {
                    const selected = draft.voiceName.toLowerCase() === v.id.toLowerCase();
                    const isLoadingThis = loadingPreviewId === v.id;
                    const isPlayingThis = playingPreviewId === v.id;
                    const genderLabel =
                      v.gender === 'female' ? 'หญิง' : v.gender === 'male' ? 'ชาย' : 'กลาง';

                    return (
                      <div
                        key={v.id}
                        className={`p-3.5 rounded-2xl border transition-all flex items-center justify-between gap-3 ${
                          selected
                            ? 'bg-sky-50/70 border-sky-500 ring-1 ring-sky-500/25'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((prev) => ({
                              ...prev,
                              voiceName: v.id,
                              voiceDisplayName: v.displayName,
                            }))
                          }
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-bold text-slate-900 truncate">
                              {v.displayName}
                            </span>
                            {selected && (
                              <Check size={14} className="text-sky-600 shrink-0" />
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 truncate">
                            <span>{genderLabel}</span>
                            <span className="mx-1" aria-hidden="true">·</span>
                            <span>{v.accent}</span>
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                            {v.toneTh}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handlePlayPreview(v)}
                          disabled={isLoadingThis}
                          aria-label={`ฟังตัวอย่างเสียง ${v.displayName}`}
                          className={`min-h-[40px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer ${
                            isPlayingThis
                              ? 'bg-sky-600 text-white border-sky-600'
                              : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                          }`}
                        >
                          {isLoadingThis ? (
                            <Loader2 size={14} className="animate-spin" />
                          ) : isPlayingThis ? (
                            <Square size={13} fill="currentColor" />
                          ) : (
                            <Volume2 size={14} />
                          )}
                          <span>{isPlayingThis ? 'หยุด' : 'ฟัง'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            onClick={handleResetDefault}
            className="min-h-[42px] px-3.5 rounded-xl text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RotateCcw size={14} />
            <span>คืนค่าเริ่มต้น</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 rounded-xl text-xs sm:text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 cursor-pointer"
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={isSaving}
              className="min-h-[42px] px-5 rounded-xl text-xs sm:text-sm font-bold text-white bg-sky-600 hover:bg-sky-700 inline-flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-60"
            >
              {isSaving ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <UserCheck size={15} />
              )}
              <span>บันทึกติวเตอร์นี้</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
