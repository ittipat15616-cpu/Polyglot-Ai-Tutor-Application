import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, limit, onSnapshot, query, where } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  Check,
  Edit3,
  Flame,
  Globe,
  GraduationCap,
  Loader2,
  LogIn,
  MessageCircle,
  MessageSquareText,
  Radio,
  Trophy,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import { CommunityFeedTab } from './CommunityFeedTab';
import { CommunityChatTab } from './CommunityChatTab';
import { CommunityRoomsTab, type ActiveClassroomBannerInfo } from './CommunityRoomsTab';
import { CommunityPrivateChatTab } from './CommunityPrivateChatTab';
import { CommunityFriendsTab } from './CommunityFriendsTab';
import {
  ensureCommunityProfile,
  getCommunityDisplayName,
  getLeagueTier,
  updateCommunityNickname,
  type CommunityFriendshipDoc,
  type CommunityProfileDoc,
} from './communityTypes';

export type CommunitySubTab = 'feed' | 'public_chat' | 'rooms' | 'private_chat' | 'friends';

interface CommunityHubAreaProps {
  currentUser: User | null;
  activeLang: 'EN' | 'CN';
  onRequestLogin: () => void;
  initialRoomCode?: string | null;
  onConsumedInitialRoom?: () => void;
  onJoinRoomInvite?: (roomMode: string, roomCode: string) => void;
}

const SUB_TABS: Array<{
  id: CommunitySubTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'feed', label: 'ฟีด & แก้ประโยค', icon: MessageSquareText },
  { id: 'public_chat', label: 'แชทสาธารณะ', icon: Globe },
  { id: 'rooms', label: 'ห้องเรียน & คอลกลุ่ม', icon: GraduationCap },
  { id: 'private_chat', label: 'แชท', icon: MessageCircle },
  { id: 'friends', label: 'เพิ่มเพื่อน & เข้ากลุ่ม', icon: UserPlus },
];

export const CommunityHubArea: React.FC<CommunityHubAreaProps> = ({
  currentUser,
  activeLang,
  onRequestLogin,
  initialRoomCode,
  onConsumedInitialRoom,
  onJoinRoomInvite,
}) => {
  const [subTab, setSubTab] = useState<CommunitySubTab>(initialRoomCode ? 'rooms' : 'feed');
  const [myProfile, setMyProfile] = useState<CommunityProfileDoc | null>(null);
  const [friendships, setFriendships] = useState<CommunityFriendshipDoc[]>([]);
  const [initialPrivateChatId, setInitialPrivateChatId] = useState<string | null>(null);
  const [activeClassroomInfo, setActiveClassroomInfo] = useState<ActiveClassroomBannerInfo | null>(null);

  // Community Nickname modal state
  const [showNicknameModal, setShowNicknameModal] = useState(false);
  const [nicknameDraft, setNicknameDraft] = useState('');
  const [savingNickname, setSavingNickname] = useState(false);
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [dismissedNicknameBanner, setDismissedNicknameBanner] = useState(false);

  // If deep-linked with ?room=CODE, jump directly to Live Rooms subtab
  useEffect(() => {
    if (initialRoomCode) {
      setSubTab('rooms');
    }
  }, [initialRoomCode]);

  // Ensure public-safe community profile exists once on mount/login, then listen cleanly
  useEffect(() => {
    if (!currentUser?.uid) {
      setMyProfile(null);
      return;
    }

    let cancelled = false;
    void ensureCommunityProfile(currentUser, activeLang).then((p) => {
      if (!cancelled && p) setMyProfile(p);
    });

    const unsub = onSnapshot(
      doc(db, 'community_profiles', currentUser.uid),
      (snap) => {
        if (snap.exists()) {
          setMyProfile(snap.data() as CommunityProfileDoc);
        }
      },
      (err) => console.warn('[CommunityHub] profile listener error:', err)
    );

    return () => {
      cancelled = true;
      unsub();
    };
  }, [currentUser, activeLang]);

  // Shared real-time listener for user's friendships & pending friend requests (bounded limit 50)
  useEffect(() => {
    if (!currentUser?.uid) {
      setFriendships([]);
      return;
    }
    const q = query(
      collection(db, 'community_friendships'),
      where('memberUids', 'array-contains', currentUser.uid),
      limit(50)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityFriendshipDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityFriendshipDoc));
        setFriendships(list);
      },
      (err) => console.warn('[CommunityHub] friendships listener error:', err)
    );
    return () => unsub();
  }, [currentUser?.uid]);

  const incomingRequestCount = useMemo(
    () =>
      friendships.filter(
        (f) => f.status === 'pending' && f.recipientUid === currentUser?.uid
      ).length,
    [friendships, currentUser?.uid]
  );

  if (!currentUser) {
    return (
      <div className="max-w-2xl mx-auto my-8 rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
          <Users className="w-7 h-7" />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-xl font-bold text-slate-900">Polyglot Community Hub</h2>
          <p className="text-sm text-slate-600">
            เข้าสู่ระบบด้วยบัญชี Google เพื่อแชร์ผลสอบ ช่วยเพื่อนแก้ประโยค แชทสาธารณะตามภาษา
            เพิ่มเพื่อนและสร้างกลุ่มแชทส่วนตัว รวมถึงเข้าห้องเรียนกลุ่มพร้อมอาจารย์ AI
          </p>
        </div>
        <button
          type="button"
          onClick={onRequestLogin}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
        >
          <LogIn className="w-4 h-4" />
          เข้าสู่ระบบเพื่อเข้าชุมชน
        </button>
      </div>
    );
  }

  const league = getLeagueTier(myProfile?.weeklyXp || 0);
  const myNickname = getCommunityDisplayName(myProfile, currentUser);

  const openNicknameModal = () => {
    setNicknameDraft(myNickname);
    setNicknameError(null);
    setShowNicknameModal(true);
  };

  const handleSaveNicknameModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNickname(true);
    setNicknameError(null);
    try {
      await updateCommunityNickname(currentUser, nicknameDraft);
      setShowNicknameModal(false);
    } catch (err: any) {
      setNicknameError(err?.message || 'ไม่สามารถบันทึกชื่อแสดงผลได้');
    } finally {
      setSavingNickname(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-5 py-4 sm:py-6 space-y-4">
      {/* Compact Community Header + Always-Accessible Nickname Control */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-0.5">
          <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 flex items-center gap-2">
            <Users className="w-5 h-5 text-indigo-600" />
            ชุมชนคนเรียนภาษา Polyglot
          </h2>
          <p className="text-xs sm:text-sm text-slate-500">
            แชร์ผลสอบ ช่วยแก้ประโยค แชทสาธารณะ แชทส่วนตัว/กลุ่ม และเข้าห้องเรียนกลุ่มพร้อมอาจารย์ AI
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <button
            type="button"
            onClick={openNicknameModal}
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 font-semibold text-indigo-800 hover:bg-indigo-100 whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5" />
            ชื่อในชุมชน: {myNickname}
          </button>

          <div className="flex items-center gap-1.5 font-bold text-slate-800 tabular-nums">
            <Trophy className="w-4 h-4 text-amber-500" />
            <span>{(myProfile?.weeklyXp || 0).toLocaleString()} XP</span>
            <span className={`font-semibold ${league.textClass}`}>({league.name})</span>
          </div>
          <div className="flex items-center gap-1 font-bold text-amber-600 tabular-nums">
            <Flame className="w-4 h-4 fill-amber-500 text-amber-500" />
            <span>Streak {myProfile?.streakDays || 1} วัน</span>
          </div>
        </div>
      </div>

      {/* Gentle First-Visit Nickname Prompt (Privacy-first: never forces showing Google real name) */}
      {myProfile && myProfile.hasCustomNickname === false && !dismissedNicknameBanner && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="text-indigo-950">
            <span className="font-bold">ความเป็นส่วนตัว:</span>{' '}
            ตอนนี้ระบบใช้ชื่อเริ่มต้นว่า <strong>{myNickname}</strong> เพื่อไม่ให้แสดงชื่อจริงจากอีเมลของคุณ
            คุณสามารถตั้งชื่อเล่นที่ต้องการแสดงในชุมชนและห้องเรียนได้ทันที
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openNicknameModal}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              ตั้งชื่อเล่นของฉัน
            </button>
            <button
              type="button"
              onClick={() => setDismissedNicknameBanner(true)}
              className="p-1 text-indigo-600 hover:text-indigo-900"
              aria-label="ปิดแถบแจ้งเตือน"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* 5 Clean Sub-navigation Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {SUB_TABS.map(({ id, label, icon: Icon }) => {
          const active = subTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs sm:text-sm font-bold whitespace-nowrap transition-colors ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {label}
              {id === 'friends' && incomingRequestCount > 0 && (
                <span
                  className={`ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${
                    active ? 'bg-white text-indigo-700' : 'bg-rose-500 text-white'
                  }`}
                >
                  {incomingRequestCount}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Persistent Background Classroom Return Banner (keeps call & AI audio alive across Community tabs) */}
      {activeClassroomInfo && subTab !== 'rooms' && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50/90 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Radio className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-bold text-emerald-950 truncate">
                กำลังอยู่ในห้องเรียน: {activeClassroomInfo.title}{' '}
                <span className="font-mono text-emerald-700">({activeClassroomInfo.code})</span>
              </div>
              <div className="text-[11px] text-emerald-800 truncate">
                สมาชิก {activeClassroomInfo.memberCount} คน
                {activeClassroomInfo.aiRunning
                  ? activeClassroomInfo.aiPaused
                    ? ' · อาจารย์ AI พักสอนชั่วคราว'
                    : activeClassroomInfo.aiSpeakerName
                    ? ` · ${activeClassroomInfo.aiSpeakerName} กำลังสอนอยู่`
                    : ' · อาจารย์ AI เปิดสอนอยู่เบื้องหลัง'
                  : ' · เชื่อมต่อเสียงห้องเรียนอยู่เบื้องหลัง'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSubTab('rooms')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <GraduationCap className="w-3.5 h-3.5" />
            กลับเข้าห้องเรียน
          </button>
        </div>
      )}

      {/* Active Sub-tab Content */}
      {subTab === 'feed' && (
        <CommunityFeedTab
          currentUser={currentUser}
          activeLang={activeLang}
          myProfile={myProfile}
        />
      )}

      {subTab === 'public_chat' && (
        <CommunityChatTab
          currentUser={currentUser}
          activeLang={activeLang}
          myProfile={myProfile}
          onOpenNicknameModal={openNicknameModal}
        />
      )}

      {(subTab === 'rooms' || Boolean(activeClassroomInfo)) && (
        <div className={subTab === 'rooms' ? '' : 'hidden'}>
          <CommunityRoomsTab
            currentUser={currentUser}
            activeLang={activeLang}
            myProfile={myProfile}
            initialRoomCode={initialRoomCode}
            onConsumedInitialRoom={onConsumedInitialRoom}
            onActiveRoomChange={setActiveClassroomInfo}
          />
        </div>
      )}

      {subTab === 'private_chat' && (
        <CommunityPrivateChatTab
          currentUser={currentUser}
          activeLang={activeLang}
          myProfile={myProfile}
          friendships={friendships}
          initialChatId={initialPrivateChatId}
          onConsumedInitialChatId={() => setInitialPrivateChatId(null)}
          onGoToFriendsTab={() => setSubTab('friends')}
          onJoinRoomInvite={onJoinRoomInvite}
        />
      )}

      {subTab === 'friends' && (
        <CommunityFriendsTab
          currentUser={currentUser}
          myProfile={myProfile}
          friendships={friendships}
          onOpenChatById={(chatId) => {
            setInitialPrivateChatId(chatId);
            setSubTab('private_chat');
          }}
        />
      )}

      {/* Community Nickname Modal */}
      {showNicknameModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveNicknameModal}
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-indigo-600" />
                เปลี่ยนชื่อแสดงผลในชุมชน
              </h4>
              <button
                type="button"
                onClick={() => setShowNicknameModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              ชื่อนี้จะถูกแสดงเป็นชื่อเริ่มต้นเวลาโพสต์ แชทสาธารณะ แชทส่วนตัว/กลุ่ม เข้าห้องเรียนกลุ่ม
              ร้องคาราโอเกะ และเล่นเกมคำศัพท์กับเพื่อน โดยไม่เปิดเผยชื่อจริงจากอีเมลของคุณครับ
            </p>

            <input
              type="text"
              value={nicknameDraft}
              onChange={(e) => setNicknameDraft(e.target.value)}
              maxLength={40}
              autoFocus
              placeholder="กรอกชื่อแสดงผล (2-40 ตัวอักษร)"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />

            {nicknameError && (
              <div className="text-xs font-medium text-rose-600">{nicknameError}</div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNicknameModal(false)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={savingNickname || nicknameDraft.trim().length < 2}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingNickname ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                บันทึกชื่อ
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
