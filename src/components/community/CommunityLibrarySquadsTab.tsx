import React, { useEffect, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  Bell,
  BookOpen,
  Check,
  CheckCircle2,
  CopyPlus,
  Flame,
  Layers,
  Loader2,
  MessageCircle,
  Plus,
  Star,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import { saveWordToWordbook } from '../../services/wordbookService';
import {
  awardCommunityXp,
  computeCommunityBadges,
  getDisplayNameSafe,
  getSafePhotoUrl,
  getTodayDateStr,
  type CommunityDeckDoc,
  type CommunityDeckItem,
  type CommunityLang,
  type CommunityProfileDoc,
  type CommunitySquadDoc,
} from './communityTypes';

interface CommunityLibrarySquadsTabProps {
  currentUser: User;
  activeLang: 'EN' | 'CN';
  myProfile: CommunityProfileDoc | null;
  onStartDirectChat: (target: { uid: string; displayName: string; photoURL?: string }) => void;
}

export const CommunityLibrarySquadsTab: React.FC<CommunityLibrarySquadsTabProps> = ({
  currentUser,
  activeLang,
  myProfile,
  onStartDirectChat,
}) => {
  const [section, setSection] = useState<'decks' | 'buddies' | 'squads'>('decks');
  const [toast, setToast] = useState<string | null>(null);

  // ── 1. Shared Flashcard Decks & Study Sheets ──
  const [decks, setDecks] = useState<CommunityDeckDoc[]>([]);
  const [deckLangFilter, setDeckLangFilter] = useState<'ALL' | 'EN' | 'CN'>('ALL');
  const [showCreateDeck, setShowCreateDeck] = useState(false);
  const [deckType, setDeckType] = useState<'flashcards' | 'study_sheet'>('flashcards');
  const [deckLang, setDeckLang] = useState<'EN' | 'CN'>(activeLang);
  const [deckLevel, setDeckLevel] = useState('CEFR B1 / IELTS 6.5');
  const [deckTitle, setDeckTitle] = useState('');
  const [deckDesc, setDeckDesc] = useState('');
  const [deckBulkLines, setDeckBulkLines] = useState(
    'Resilient | ยืดหยุ่น ฟื้นตัวเร็ว | ri-ZIL-yuhnt\nMitigate | บรรเทา ลดความเสี่ยง | MIT-i-geyt\nPragmatic | เน้นปฏิบัติได้จริง | prag-MAT-ik'
  );
  const [savingDeck, setSavingDeck] = useState(false);
  const [starredDeckIds, setStarredDeckIds] = useState<Record<string, boolean>>({});
  const [cloningDeckId, setCloningDeckId] = useState<string | null>(null);

  // ── 2. Study Buddy Directory & My Profile Editor ──
  const [profiles, setProfiles] = useState<CommunityProfileDoc[]>([]);
  const [buddyLangFilter, setBuddyLangFilter] = useState<'ALL' | 'EN' | 'CN'>('ALL');
  const [editingMyProfile, setEditingMyProfile] = useState(false);
  const [editName, setEditName] = useState('');
  const [editLang, setEditLang] = useState<CommunityLang>(activeLang);
  const [editLevel, setEditLevel] = useState('');
  const [editGoal, setEditGoal] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editLooking, setEditLooking] = useState(true);
  const [savingProfile, setSavingProfile] = useState(false);

  // ── 3. Accountability Study Squads ──
  const [squads, setSquads] = useState<CommunitySquadDoc[]>([]);
  const [showCreateSquad, setShowCreateSquad] = useState(false);
  const [squadName, setSquadName] = useState('');
  const [squadGoal, setSquadGoal] = useState('');
  const [squadLang, setSquadLang] = useState<CommunityLang>(activeLang);
  const [creatingSquad, setCreatingSquad] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 3200);
  };

  // Sync profile form defaults when myProfile loads
  useEffect(() => {
    if (!myProfile) return;
    setEditName(myProfile.displayName || getDisplayNameSafe(currentUser));
    setEditLang(myProfile.targetLang || activeLang);
    setEditLevel(myProfile.levelLabel || 'CEFR B1');
    setEditGoal(myProfile.goal || '');
    setEditBio(myProfile.bio || '');
    setEditLooking(Boolean(myProfile.lookingForBuddy));
  }, [myProfile, currentUser, activeLang]);

  // Bounded subscriptions (limit 30 / 30 / 20)
  useEffect(() => {
    const qDecks = query(
      collection(db, 'community_decks'),
      orderBy('createdAt', 'desc'),
      limit(30)
    );
    const unsubDecks = onSnapshot(
      qDecks,
      (snap) => {
        const list: CommunityDeckDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityDeckDoc));
        setDecks(list);
      },
      (err) => console.warn('[CommunityLibrary] decks error:', err)
    );

    const qProfiles = query(
      collection(db, 'community_profiles'),
      orderBy('updatedAt', 'desc'),
      limit(30)
    );
    const unsubProfiles = onSnapshot(
      qProfiles,
      (snap) => {
        const list: CommunityProfileDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityProfileDoc));
        setProfiles(list);
      },
      (err) => console.warn('[CommunityLibrary] profiles error:', err)
    );

    const qSquads = query(
      collection(db, 'community_squads'),
      orderBy('updatedAt', 'desc'),
      limit(20)
    );
    const unsubSquads = onSnapshot(
      qSquads,
      (snap) => {
        const list: CommunitySquadDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunitySquadDoc));
        setSquads(list);
      },
      (err) => console.warn('[CommunityLibrary] squads error:', err)
    );

    return () => {
      unsubDecks();
      unsubProfiles();
      unsubSquads();
    };
  }, []);

  const handlePublishDeck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deckTitle.trim()) return;
    const parsedItems: CommunityDeckItem[] = deckBulkLines
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 40)
      .map((line) => {
        const [word, meaningTh, reading, example] = line.split('|').map((s) => s.trim());
        return {
          word: (word || '').slice(0, 120),
          meaningTh: (meaningTh || 'คำศัพท์ในชุด').slice(0, 220),
          ...(reading ? { reading: reading.slice(0, 120) } : {}),
          ...(example ? { example: example.slice(0, 220) } : {}),
        };
      })
      .filter((item) => Boolean(item.word));

    if (parsedItems.length === 0) {
      showToast('กรุณากรอกคำศัพท์อย่างน้อย 1 บรรทัด (รูปแบบ: คำศัพท์ | คำแปล | คำอ่าน)');
      return;
    }

    setSavingDeck(true);
    try {
      const now = Date.now();
      const deckId = `deck_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const payload: CommunityDeckDoc = {
        id: deckId,
        deckType,
        lang: deckLang,
        level: deckLevel.trim().slice(0, 60) || 'ทั่วไป',
        title: deckTitle.trim().slice(0, 160),
        ...(deckDesc.trim() ? { description: deckDesc.trim().slice(0, 600) } : {}),
        authorUid: currentUser.uid,
        authorName: myProfile?.displayName || getDisplayNameSafe(currentUser),
        items: parsedItems,
        starsCount: 0,
        clonesCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      await setDoc(doc(db, 'community_decks', deckId), payload);
      void awardCommunityXp(currentUser, { xp: 35, decksSharedDelta: 1 });
      setDeckTitle('');
      setDeckDesc('');
      setShowCreateDeck(false);
      showToast(`แชร์ชุดคำศัพท์ "${payload.title}" เรียบร้อยแล้ว (+35 XP · Deck Creator)`);
    } catch (err) {
      console.error('[CommunityLibrary] publish deck error:', err);
      showToast('ไม่สามารถเผยแพร่ชุดคำศัพท์ได้');
    } finally {
      setSavingDeck(false);
    }
  };

  const handleStarDeck = async (deck: CommunityDeckDoc) => {
    if (starredDeckIds[deck.id]) return;
    setStarredDeckIds((prev) => ({ ...prev, [deck.id]: true }));
    try {
      await updateDoc(doc(db, 'community_decks', deck.id), {
        starsCount: (deck.starsCount || 0) + 1,
        updatedAt: Date.now(),
      });
    } catch {
      setStarredDeckIds((prev) => ({ ...prev, [deck.id]: false }));
    }
  };

  const handleCloneDeck = async (deck: CommunityDeckDoc) => {
    setCloningDeckId(deck.id);
    try {
      let savedCount = 0;
      for (const item of deck.items) {
        if (!item.word) continue;
        await saveWordToWordbook({
          lang: deck.lang,
          word: item.word,
          reading: item.reading,
          meaningTh: item.meaningTh,
          example: item.example,
          source: 'manual',
          sourceLabel: `Deck: ${deck.title.slice(0, 40)}`,
        });
        savedCount++;
      }
      await updateDoc(doc(db, 'community_decks', deck.id), {
        clonesCount: (deck.clonesCount || 0) + 1,
        updatedAt: Date.now(),
      });
      showToast(`โคลนคำศัพท์ ${savedCount} คำจาก "${deck.title}" เข้าสมุดคำศัพท์ส่วนตัว (SRS) แล้ว!`);
    } catch {
      showToast('ไม่สามารถโคลนชุดคำศัพท์ได้ครบถ้วน');
    } finally {
      setCloningDeckId(null);
    }
  };

  const handleSaveMyProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editName.trim()) return;
    setSavingProfile(true);
    try {
      const photoURL = getSafePhotoUrl(currentUser.photoURL);
      const nextWeeklyXp = myProfile?.weeklyXp ?? 50;
      const nextStreak = myProfile?.streakDays ?? 1;
      const nextHelpful = myProfile?.helpfulCount ?? 0;
      const nextDecks = myProfile?.decksSharedCount ?? 0;

      const updated: CommunityProfileDoc = {
        uid: currentUser.uid,
        displayName: editName.trim().slice(0, 120),
        ...(photoURL ? { photoURL } : {}),
        bio: editBio.trim().slice(0, 400),
        targetLang: editLang,
        levelLabel: editLevel.trim().slice(0, 60) || 'กำลังพัฒนา',
        goal: editGoal.trim().slice(0, 200),
        weeklyXp: nextWeeklyXp,
        streakDays: nextStreak,
        helpfulCount: nextHelpful,
        decksSharedCount: nextDecks,
        badges: computeCommunityBadges({
          weeklyXp: nextWeeklyXp,
          streakDays: nextStreak,
          helpfulCount: nextHelpful,
          decksSharedCount: nextDecks,
        }),
        lookingForBuddy: editLooking,
        updatedAt: Date.now(),
      };
      await setDoc(doc(db, 'community_profiles', currentUser.uid), updated);
      setEditingMyProfile(false);
      showToast('อัปเดตการ์ดผู้เรียนของคุณเรียบร้อยแล้ว');
    } catch {
      showToast('ไม่สามารถบันทึกโปรไฟล์ได้');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCreateSquad = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!squadName.trim() || !squadGoal.trim()) return;
    setCreatingSquad(true);
    try {
      const now = Date.now();
      const today = getTodayDateStr();
      const squadId = `sq_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const myName = myProfile?.displayName || getDisplayNameSafe(currentUser);
      const docData: CommunitySquadDoc = {
        id: squadId,
        name: squadName.trim().slice(0, 120),
        goal: squadGoal.trim().slice(0, 240),
        lang: squadLang,
        leaderUid: currentUser.uid,
        leaderName: myName,
        memberUids: [currentUser.uid],
        memberSummaries: [{ uid: currentUser.uid, name: myName, checkedInDate: today }],
        sharedStreak: 1,
        lastSquadActiveDate: today,
        createdAt: now,
        updatedAt: now,
      };
      await setDoc(doc(db, 'community_squads', squadId), docData);
      void awardCommunityXp(currentUser, { xp: 25 });
      setSquadName('');
      setSquadGoal('');
      setShowCreateSquad(false);
      showToast(`สร้างแก๊งเรียน "${docData.name}" แล้ว ชวนเพื่อนเข้าร่วมได้สูงสุด 8 คน!`);
    } catch {
      showToast('ไม่สามารถสร้างแก๊งเรียนได้');
    } finally {
      setCreatingSquad(false);
    }
  };

  const handleJoinSquad = async (squad: CommunitySquadDoc) => {
    if (squad.memberUids.includes(currentUser.uid) || squad.memberUids.length >= 8) return;
    try {
      const myName = myProfile?.displayName || getDisplayNameSafe(currentUser);
      await updateDoc(doc(db, 'community_squads', squad.id), {
        memberUids: [...squad.memberUids, currentUser.uid],
        memberSummaries: [...squad.memberSummaries, { uid: currentUser.uid, name: myName }],
        updatedAt: Date.now(),
      });
      showToast(`เข้าร่วมแก๊ง "${squad.name}" เรียบร้อยแล้ว!`);
    } catch {
      showToast('ไม่สามารถเข้าร่วมแก๊งเรียนนี้ได้');
    }
  };

  const handleCheckInSquad = async (squad: CommunitySquadDoc) => {
    const today = getTodayDateStr();
    const myName = myProfile?.displayName || getDisplayNameSafe(currentUser);
    const updatedSummaries = squad.memberSummaries.map((m) =>
      m.uid === currentUser.uid ? { ...m, name: myName, checkedInDate: today } : m
    );
    const streakIncrement = squad.lastSquadActiveDate === today ? 0 : 1;
    try {
      await updateDoc(doc(db, 'community_squads', squad.id), {
        memberSummaries: updatedSummaries,
        sharedStreak: (squad.sharedStreak || 0) + streakIncrement,
        lastSquadActiveDate: today,
        updatedAt: Date.now(),
      });
      void awardCommunityXp(currentUser, { xp: 15, streakDelta: streakIncrement });
      showToast(
        streakIncrement > 0
          ? `เช็กอินสำเร็จ! Shared Streak ของแก๊งเพิ่มเป็น ${squad.sharedStreak + 1} วันแล้ว`
          : 'เช็กอินวันนี้เรียบร้อยแล้ว (+15 XP)'
      );
    } catch {
      showToast('ไม่สามารถเช็กอินได้');
    }
  };

  const handleNudgeSquad = async (squad: CommunitySquadDoc) => {
    const myName = myProfile?.displayName || getDisplayNameSafe(currentUser);
    try {
      await updateDoc(doc(db, 'community_squads', squad.id), {
        lastNudgeText: `${myName} สะกิดชวนทุกคนมาเรียนวันนี้ เพื่อรักษา Streak ${squad.sharedStreak} วันของแก๊ง!`,
        lastNudgeAt: Date.now(),
        updatedAt: Date.now(),
      });
      showToast('ส่งเสียงสะกิดชวนเพื่อนในแก๊งเรียบร้อยแล้ว!');
    } catch {
      showToast('ไม่สามารถส่งคำสะกิดได้');
    }
  };

  const today = getTodayDateStr();

  return (
    <div className="space-y-5">
      {toast && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-800 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {toast}
          </span>
          <button type="button" onClick={() => setToast(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Sub-section Switcher */}
      <div className="flex flex-wrap items-center gap-2">
        {(
          [
            ['decks', 'คลังแฟลชการ์ด & ชีทสรุปชุมชน', Layers],
            ['buddies', 'หาเพื่อนฝึกภาษา (Study Buddy)', UserCheck],
            ['squads', 'แก๊งเรียนรักษา Streak (Squads)', Users],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSection(key)}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold whitespace-nowrap transition-colors ${
              section === key
                ? 'bg-indigo-600 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      {/* ── SECTION 1: COMMUNITY FLASHCARD DECKS & STUDY SHEETS ── */}
      {section === 'decks' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(['ALL', 'EN', 'CN'] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setDeckLangFilter(lang)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    deckLangFilter === lang
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-600'
                  }`}
                >
                  {lang === 'ALL' ? 'ทุกภาษา' : lang}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setShowCreateDeck((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              แชร์ชุดคำศัพท์ / ชีทสรุป (+35 XP)
            </button>
          </div>

          {showCreateDeck && (
            <form
              onSubmit={handlePublishDeck}
              className="rounded-2xl border border-indigo-200 bg-white p-5 space-y-3"
            >
              <div className="text-sm font-bold text-slate-900">
                เผยแพร่ชุดแฟลชการ์ดหรือชีทสรุปให้ชุมชนโคลนไปฝึกต่อได้
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <select
                  value={deckType}
                  onChange={(e) => setDeckType(e.target.value as 'flashcards' | 'study_sheet')}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold"
                >
                  <option value="flashcards">ชุดแฟลชการ์ด (Flashcards)</option>
                  <option value="study_sheet">ชีทสรุปศัพท์/ไวยากรณ์ (Study Sheet)</option>
                </select>
                <select
                  value={deckLang}
                  onChange={(e) => setDeckLang(e.target.value as 'EN' | 'CN')}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold"
                >
                  <option value="EN">ภาษาอังกฤษ (EN)</option>
                  <option value="CN">ภาษาจีน (CN)</option>
                </select>
                <input
                  type="text"
                  value={deckLevel}
                  onChange={(e) => setDeckLevel(e.target.value)}
                  placeholder="ระดับ เช่น IELTS 7.0 / HSK 4"
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                />
              </div>
              <input
                type="text"
                value={deckTitle}
                onChange={(e) => setDeckTitle(e.target.value)}
                placeholder="ชื่อชุดคำศัพท์ เช่น 20 ศัพท์หรูสำหรับ IELTS Writing Task 2"
                maxLength={160}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
              />
              <input
                type="text"
                value={deckDesc}
                onChange={(e) => setDeckDesc(e.target.value)}
                placeholder="คำอธิบายสั้นๆ (ไม่บังคับ)"
                maxLength={600}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              />
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-600">
                  รายการคำศัพท์ (บรรทัดละ 1 คำ · รูปแบบ: คำศัพท์ | คำแปลไทย | พินอิน/คำอ่าน · สูงสุด 40 คำ)
                </label>
                <textarea
                  value={deckBulkLines}
                  onChange={(e) => setDeckBulkLines(e.target.value)}
                  rows={5}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs font-mono text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateDeck(false)}
                  className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={savingDeck || !deckTitle.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingDeck && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  เผยแพร่ชุดคำศัพท์
                </button>
              </div>
            </form>
          )}

          {decks.filter((d) => deckLangFilter === 'ALL' || d.lang === deckLangFilter).length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
              ยังไม่มีชุดคำศัพท์ในหมวดนี้ — กด “แชร์ชุดคำศัพท์” ด้านบนเพื่อแบ่งปันให้เพื่อนๆ โคลนไปท่องต่อได้เลยครับ
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {decks
                .filter((d) => deckLangFilter === 'ALL' || d.lang === deckLangFilter)
                .map((deck) => (
                  <div
                    key={deck.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-900">{deck.title}</div>
                          <div className="text-xs text-slate-500">
                            {deck.deckType === 'flashcards' ? 'แฟลชการ์ด' : 'ชีทสรุป'} · {deck.lang} ·{' '}
                            {deck.level} · โดย {deck.authorName}
                          </div>
                        </div>
                        <span className="text-xs font-bold text-indigo-700 tabular-nums shrink-0">
                          {deck.items.length} คำ
                        </span>
                      </div>
                      {deck.description && (
                        <p className="text-xs text-slate-600">{deck.description}</p>
                      )}
                      <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-2.5 space-y-1">
                        {deck.items.slice(0, 4).map((item, idx) => (
                          <div
                            key={`${item.word}_${idx}`}
                            className="flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="font-semibold text-slate-900 truncate">
                              {item.word}
                              {item.reading ? (
                                <span className="font-normal text-slate-500"> ({item.reading})</span>
                              ) : null}
                            </span>
                            <span className="text-slate-600 truncate">{item.meaningTh}</span>
                          </div>
                        ))}
                        {deck.items.length > 4 && (
                          <div className="text-[11px] text-slate-400">
                            และอีก {deck.items.length - 4} คำในชุดนี้...
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                      <button
                        type="button"
                        disabled={Boolean(starredDeckIds[deck.id])}
                        onClick={() => void handleStarDeck(deck)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-amber-50 hover:text-amber-700 tabular-nums"
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${
                            starredDeckIds[deck.id] ? 'fill-amber-400 text-amber-500' : ''
                          }`}
                        />
                        {deck.starsCount}
                      </button>

                      <button
                        type="button"
                        disabled={cloningDeckId === deck.id}
                        onClick={() => void handleCloneDeck(deck)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap tabular-nums"
                      >
                        {cloningDeckId === deck.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CopyPlus className="w-3.5 h-3.5" />
                        )}
                        โคลนเข้าสมุดคำศัพท์ ({deck.clonesCount})
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}

      {/* ── SECTION 2: STUDY BUDDY DIRECTORY ── */}
      {section === 'buddies' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(['ALL', 'EN', 'CN'] as const).map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setBuddyLangFilter(lang)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    buddyLangFilter === lang
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-600'
                  }`}
                >
                  {lang === 'ALL' ? 'เพื่อนทุกคน' : `เรียน ${lang}`}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setEditingMyProfile((v) => !v)}
              className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 whitespace-nowrap"
            >
              แก้ไขการ์ดผู้เรียนของฉัน
            </button>
          </div>

          {editingMyProfile && (
            <form
              onSubmit={handleSaveMyProfile}
              className="rounded-2xl border border-indigo-200 bg-white p-5 space-y-3"
            >
              <div className="text-sm font-bold text-slate-900">
                โปรไฟล์สาธารณะในชุมชน (ไม่เปิดเผยอีเมลส่วนตัว)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder="ชื่อที่แสดงในชุมชน"
                  maxLength={120}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                />
                <select
                  value={editLang}
                  onChange={(e) => setEditLang(e.target.value as CommunityLang)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold"
                >
                  <option value="EN">เน้นภาษาอังกฤษ (EN)</option>
                  <option value="CN">เน้นภาษาจีน (CN)</option>
                  <option value="BOTH">เรียนทั้ง EN + CN</option>
                </select>
                <input
                  type="text"
                  value={editLevel}
                  onChange={(e) => setEditLevel(e.target.value)}
                  placeholder="ระดับ เช่น CEFR B1 / HSK 4"
                  maxLength={60}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                />
              </div>
              <input
                type="text"
                value={editGoal}
                onChange={(e) => setEditGoal(e.target.value)}
                placeholder="เป้าหมาย เช่น สอบ IELTS 7.5 ภายในสิ้นปีนี้"
                maxLength={200}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              />
              <textarea
                value={editBio}
                onChange={(e) => setEditBio(e.target.value)}
                rows={2}
                maxLength={400}
                placeholder="แนะนำตัวสั้นๆ ช่วงเวลาที่สะดวกฝึกภาษา..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editLooking}
                    onChange={(e) => setEditLooking(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  เปิดรับเพื่อนฝึกภาษา (Study Buddy)
                </label>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingProfile ? 'กำลังบันทึก...' : 'บันทึกโปรไฟล์'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {profiles
              .filter(
                (p) =>
                  buddyLangFilter === 'ALL' ||
                  p.targetLang === buddyLangFilter ||
                  p.targetLang === 'BOTH'
              )
              .map((p) => {
                const isMe = p.uid === currentUser.uid;
                return (
                  <div
                    key={p.uid}
                    className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center gap-3">
                        {p.photoURL ? (
                          <img
                            src={p.photoURL}
                            alt={p.displayName}
                            className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0">
                            {p.displayName.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-bold text-slate-900 truncate">
                            {p.displayName} {isMe ? '(คุณ)' : ''}
                          </div>
                          <div className="text-xs text-slate-500 truncate">
                            {p.targetLang} · {p.levelLabel}
                          </div>
                        </div>
                      </div>

                      {p.goal && (
                        <div className="text-xs text-indigo-700 font-medium">
                          เป้าหมาย: {p.goal}
                        </div>
                      )}
                      {p.bio && <p className="text-xs text-slate-600 line-clamp-2">{p.bio}</p>}

                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-semibold text-slate-500 tabular-nums">
                        <span>{p.weeklyXp || 0} XP</span>
                        <span>Streak {p.streakDays || 0} วัน</span>
                        <span>ช่วยแก้ {p.helpfulCount || 0} ครั้ง</span>
                      </div>

                      {p.badges && p.badges.length > 0 && (
                        <div className="text-[11px] font-semibold text-emerald-700">
                          {p.badges.join(' · ')}
                        </div>
                      )}
                    </div>

                    {!isMe && (
                      <button
                        type="button"
                        onClick={() =>
                          onStartDirectChat({
                            uid: p.uid,
                            displayName: p.displayName,
                            photoURL: p.photoURL,
                          })
                        }
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        ทักแชทฝึกภาษา 1-on-1
                      </button>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* ── SECTION 3: ACCOUNTABILITY STUDY SQUADS ── */}
      {section === 'squads' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600">
              รวมกลุ่มเล็ก 3–8 คนที่มีเป้าหมายเดียวกัน เช็กอินเรียนทุกวันเพื่อรักษา Shared Streak ร่วมกัน
            </p>
            <button
              type="button"
              onClick={() => setShowCreateSquad((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              สร้างแก๊งเรียนใหม่
            </button>
          </div>

          {showCreateSquad && (
            <form
              onSubmit={handleCreateSquad}
              className="rounded-2xl border border-indigo-200 bg-white p-4 space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  value={squadName}
                  onChange={(e) => setSquadName(e.target.value)}
                  placeholder="ชื่อแก๊ง เช่น แก๊งพิชิต IELTS 7.5"
                  maxLength={120}
                  className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                />
                <select
                  value={squadLang}
                  onChange={(e) => setSquadLang(e.target.value as CommunityLang)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold"
                >
                  <option value="EN">EN</option>
                  <option value="CN">CN</option>
                  <option value="BOTH">EN + CN</option>
                </select>
              </div>
              <input
                type="text"
                value={squadGoal}
                onChange={(e) => setSquadGoal(e.target.value)}
                placeholder="เป้าหมายรายวันของแก๊ง เช่น ท่องศัพท์ 15 คำ + ฝึกพูด 10 นาทีทุกวัน"
                maxLength={240}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateSquad(false)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600"
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  disabled={creatingSquad || !squadName.trim() || !squadGoal.trim()}
                  className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  สร้างแก๊งเรียน
                </button>
              </div>
            </form>
          )}

          {squads.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
              ยังไม่มีแก๊งเรียน — กด “สร้างแก๊งเรียนใหม่” ด้านบนเพื่อเริ่มรักษา Shared Streak กับเพื่อนๆ ครับ
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {squads.map((sq) => {
                const isMember = sq.memberUids.includes(currentUser.uid);
                const myEntry = sq.memberSummaries.find((m) => m.uid === currentUser.uid);
                const checkedInToday = myEntry?.checkedInDate === today;

                return (
                  <div
                    key={sq.id}
                    className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-slate-900">{sq.name}</div>
                        <div className="text-xs text-slate-500">
                          {sq.lang} · สมาชิก {sq.memberUids.length}/8 คน · หัวหน้า {sq.leaderName}
                        </div>
                      </div>
                      <div className="inline-flex items-center gap-1 text-xs font-extrabold text-amber-600 tabular-nums shrink-0">
                        <Flame className="w-4 h-4 fill-amber-500 text-amber-500" />
                        {sq.sharedStreak} วัน
                      </div>
                    </div>

                    <div className="text-xs text-slate-700 flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                      {sq.goal}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {sq.memberSummaries.map((m) => {
                        const done = m.checkedInDate === today;
                        return (
                          <span
                            key={m.uid}
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                              done
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {done && <Check className="w-3 h-3" />}
                            {m.name}
                          </span>
                        );
                      })}
                    </div>

                    {sq.lastNudgeText && (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-1.5 text-[11px] text-amber-900">
                        {sq.lastNudgeText}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
                      {isMember ? (
                        <>
                          <button
                            type="button"
                            disabled={checkedInToday}
                            onClick={() => void handleCheckInSquad(sq)}
                            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 whitespace-nowrap"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {checkedInToday ? 'เช็กอินวันนี้แล้ว' : 'เช็กอินเรียนวันนี้ (+15 XP)'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleNudgeSquad(sq)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 whitespace-nowrap"
                          >
                            <Bell className="w-3.5 h-3.5" />
                            สะกิดชวนเรียน
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={sq.memberUids.length >= 8}
                          onClick={() => void handleJoinSquad(sq)}
                          className="w-full rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                        >
                          {sq.memberUids.length >= 8 ? 'แก๊งเต็มแล้ว (8/8)' : 'เข้าร่วมแก๊งเรียนนี้'}
                        </button>
                      )}
                    </div>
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
