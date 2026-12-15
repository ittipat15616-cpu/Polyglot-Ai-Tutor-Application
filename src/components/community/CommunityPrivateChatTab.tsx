import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  Check,
  Copy,
  Edit3,
  Flag,
  KeyRound,
  Languages,
  Loader2,
  MessageCircle,
  Music,
  Plus,
  Send,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import {
  awardCommunityXp,
  callCommunityApi,
  canTranslateToThai,
  formatRelativeTimeTh,
  getCommunityDisplayName,
  getSafePhotoUrl,
  submitCommunityReport,
  translateCommunityTextFreeToThai,
  type CommunityChatDoc,
  type CommunityChatMessageDoc,
  type CommunityFriendshipDoc,
  type CommunityLang,
  type CommunityProfileDoc,
} from './communityTypes';

interface CommunityPrivateChatTabProps {
  currentUser: User;
  activeLang: 'EN' | 'CN';
  myProfile: CommunityProfileDoc | null;
  friendships: CommunityFriendshipDoc[];
  initialChatId?: string | null;
  onConsumedInitialChatId?: () => void;
  onGoToFriendsTab?: () => void;
  onJoinRoomInvite?: (roomMode: string, roomCode: string) => void;
}

export const CommunityPrivateChatTab: React.FC<CommunityPrivateChatTabProps> = ({
  currentUser,
  activeLang,
  myProfile,
  friendships,
  initialChatId,
  onConsumedInitialChatId,
  onGoToFriendsTab,
  onJoinRoomInvite,
}) => {
  const [chats, setChats] = useState<CommunityChatDoc[]>([]);
  const [loadingChats, setLoadingChats] = useState(true);
  const [selectedChatId, setSelectedChatId] = useState<string>('');
  const [messages, setMessages] = useState<CommunityChatMessageDoc[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const lastSendAtRef = useRef<number>(0);

  // Create Group modal
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newGroupTitle, setNewGroupTitle] = useState('');
  const [newGroupLang, setNewGroupLang] = useState<CommunityLang>(activeLang);
  const [creatingGroup, setCreatingGroup] = useState(false);

  // Edit 7-char Group Code (creator only)
  const [editingCode, setEditingCode] = useState(false);
  const [newCodeInput, setNewCodeInput] = useState('');
  const [savingCode, setSavingCode] = useState(false);

  // Invite Friend to Group modal
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [invitingUid, setInvitingUid] = useState<string | null>(null);
  const [invitedUidsInSession, setInvitedUidsInSession] = useState<Record<string, boolean>>({});

  // Accept Invite from DM message
  const [acceptingInviteMsgId, setAcceptingInviteMsgId] = useState<string | null>(null);

  // Thai-only translations
  const [translations, setTranslations] = useState<
    Record<string, { translatedTh: string; loading?: boolean }>
  >({});

  // Report modal
  const [reportTarget, setReportTarget] = useState<{ id: string; snippet: string } | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  const [notice, setNotice] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const myNickname = getCommunityDisplayName(myProfile, currentUser);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((cur) => (cur === msg ? null : cur)), 3400);
  };

  // Subscribe to user's private DMs and Groups (bounded limit 40)
  useEffect(() => {
    const q = query(
      collection(db, 'community_chats'),
      where('participantUids', 'array-contains', currentUser.uid),
      limit(40)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityChatDoc[] = [];
        snap.forEach((d) => {
          const item = d.data() as CommunityChatDoc;
          if (!item.isPublic && (item.chatType === 'dm' || item.chatType === 'group')) {
            list.push(item);
          }
        });
        list.sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0));
        setChats(list);
        setLoadingChats(false);
      },
      (err) => {
        console.warn('[CommunityPrivateChat] chat list error:', err);
        setLoadingChats(false);
      }
    );
    return () => unsub();
  }, [currentUser.uid]);

  // Open deep-linked chat from Friends tab
  useEffect(() => {
    if (initialChatId) {
      setSelectedChatId(initialChatId);
      onConsumedInitialChatId?.();
    }
  }, [initialChatId, onConsumedInitialChatId]);

  // Auto-select first chat when available
  useEffect(() => {
    if (!selectedChatId && chats.length > 0) {
      setSelectedChatId(chats[0].id);
    }
  }, [chats, selectedChatId]);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === selectedChatId) || null,
    [chats, selectedChatId]
  );

  // Reset code editor when switching chats
  useEffect(() => {
    setEditingCode(false);
    setNewCodeInput(activeChat?.joinCode || '');
    setInvitedUidsInSession({});
  }, [activeChat?.id, activeChat?.joinCode]);

  // Subscribe to messages in active chat (bounded limit 80)
  useEffect(() => {
    if (!selectedChatId) {
      setMessages([]);
      return;
    }
    setLoadingMessages(true);
    const q = query(
      collection(db, 'community_chats', selectedChatId, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(80)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityChatMessageDoc[] = [];
        snap.forEach((d) => list.push(d.data() as CommunityChatMessageDoc));
        list.reverse();
        setMessages(list);
        setLoadingMessages(false);
        window.setTimeout(() => {
          messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        }, 60);
      },
      (err) => {
        console.warn('[CommunityPrivateChat] messages listener error:', err);
        setLoadingMessages(false);
      }
    );
    return () => unsub();
  }, [selectedChatId]);

  // Accepted friends map for DM naming and group invites
  const acceptedFriends = useMemo(() => {
    return friendships
      .filter((f) => f.status === 'accepted')
      .map((f) => {
        const other = f.memberProfiles.find((p) => p.uid !== currentUser.uid);
        return other
          ? { uid: other.uid, displayName: other.displayName, photoURL: other.photoURL, dmChatId: f.dmChatId }
          : null;
      })
      .filter(Boolean) as Array<{
      uid: string;
      displayName: string;
      photoURL?: string;
      dmChatId?: string;
    }>;
  }, [friendships, currentUser.uid]);

  const getChatDisplayTitle = (chat: CommunityChatDoc): string => {
    if (chat.chatType === 'dm') {
      const otherUid = chat.participantUids.find((u) => u !== currentUser.uid);
      if (otherUid) {
        const friend = acceptedFriends.find((f) => f.uid === otherUid);
        if (friend?.displayName) return friend.displayName;
        const idx = chat.participantUids.indexOf(otherUid);
        if (idx !== -1 && chat.participantNames?.[idx]) {
          return chat.participantNames[idx];
        }
      }
    }
    return chat.title;
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupTitle.trim()) return;
    setCreatingGroup(true);
    try {
      const res = await callCommunityApi<{ ok: boolean; group: CommunityChatDoc }>(
        '/api/community/groups/create',
        { title: newGroupTitle.trim(), lang: newGroupLang }
      );
      if (res.group?.id) {
        setSelectedChatId(res.group.id);
        showNotice(`สร้างกลุ่ม "${res.group.title}" แล้ว · รหัสเข้ากลุ่ม ${res.group.joinCode}`);
      }
      setNewGroupTitle('');
      setShowCreateGroup(false);
    } catch (err: any) {
      showNotice(err?.message || 'ไม่สามารถสร้างกลุ่มได้ในขณะนี้');
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleSaveJoinCode = async () => {
    if (!activeChat) return;
    const clean = newCodeInput.trim().toUpperCase();
    if (!/^[A-Z0-9]{7}$/.test(clean)) {
      showNotice('รหัสเข้ากลุ่มต้องเป็นตัวเลขหรือตัวอักษรภาษาอังกฤษ 7 ตัวพอดีครับ');
      return;
    }
    setSavingCode(true);
    try {
      const res = await callCommunityApi<{ ok: boolean; joinCode: string }>(
        '/api/community/groups/update-code',
        { groupId: activeChat.id, newCode: clean }
      );
      setEditingCode(false);
      showNotice(`เปลี่ยนรหัสเข้ากลุ่มเป็น ${res.joinCode} เรียบร้อยแล้ว`);
    } catch (err: any) {
      showNotice(err?.message || 'ไม่สามารถเปลี่ยนรหัสเข้ากลุ่มได้');
    } finally {
      setSavingCode(false);
    }
  };

  const handleInviteFriendToGroup = async (friendUid: string, friendName: string) => {
    if (!activeChat) return;
    setInvitingUid(friendUid);
    try {
      await callCommunityApi('/api/community/groups/invite-friend', {
        groupId: activeChat.id,
        friendUid,
      });
      setInvitedUidsInSession((prev) => ({ ...prev, [friendUid]: true }));
      showNotice(`ส่งคำเชิญเข้ากลุ่มไปที่แชทส่วนตัวของ ${friendName} แล้ว`);
    } catch (err: any) {
      showNotice(err?.message || 'ไม่สามารถส่งคำเชิญได้');
    } finally {
      setInvitingUid(null);
    }
  };

  const handleAcceptGroupInvite = async (msg: CommunityChatMessageDoc) => {
    if (!activeChat || !msg.inviteGroupId) return;
    setAcceptingInviteMsgId(msg.id);
    try {
      const res = await callCommunityApi<{ ok: boolean; groupId: string; title: string }>(
        '/api/community/groups/accept-invite',
        {
          groupId: msg.inviteGroupId,
          dmChatId: activeChat.id,
          messageId: msg.id,
        }
      );
      showNotice(`เข้าร่วมกลุ่ม "${res.title}" เรียบร้อยแล้ว!`);
      if (res.groupId) setSelectedChatId(res.groupId);
    } catch (err: any) {
      showNotice(err?.message || 'ไม่สามารถเข้าร่วมกลุ่มได้');
    } finally {
      setAcceptingInviteMsgId(null);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !draft.trim() || sending) return;
    const now = Date.now();
    if (now - lastSendAtRef.current < 1000) {
      showNotice('กรุณารอสักครู่ก่อนส่งข้อความถัดไปครับ');
      return;
    }
    lastSendAtRef.current = now;

    const text = draft.trim().slice(0, 2000);
    setSending(true);
    try {
      const msgId = `msg_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const photoURL = getSafePhotoUrl(currentUser.photoURL);
      const msgDoc: CommunityChatMessageDoc = {
        id: msgId,
        senderUid: currentUser.uid,
        senderName: myNickname,
        ...(photoURL ? { senderPhotoURL: photoURL } : {}),
        content: text,
        lang: activeChat.lang === 'BOTH' ? activeLang : activeChat.lang,
        createdAt: now,
      };
      await setDoc(doc(db, 'community_chats', activeChat.id, 'messages', msgId), msgDoc);
      await updateDoc(doc(db, 'community_chats', activeChat.id), {
        lastMessageText: text.slice(0, 260),
        lastMessageAt: now,
        updatedAt: now,
      });
      setDraft('');
      void awardCommunityXp(currentUser, { xp: 5 });
    } catch (err) {
      console.error('[CommunityPrivateChat] send error:', err);
      showNotice('ไม่สามารถส่งข้อความได้ กรุณาลองอีกครั้งครับ');
    } finally {
      setSending(false);
    }
  };

  const handleTranslateToThai = async (msg: CommunityChatMessageDoc) => {
    if (!canTranslateToThai(msg.content)) return;
    setTranslations((prev) => ({
      ...prev,
      [msg.id]: { translatedTh: prev[msg.id]?.translatedTh || '', loading: true },
    }));
    try {
      const translatedTh = await translateCommunityTextFreeToThai(msg.content);
      setTranslations((prev) => ({
        ...prev,
        [msg.id]: {
          translatedTh: translatedTh || 'ไม่สามารถแปลข้อความนี้ได้',
          loading: false,
        },
      }));
    } catch (err: any) {
      setTranslations((prev) => ({
        ...prev,
        [msg.id]: {
          translatedTh: err?.message || 'ไม่สามารถแปลได้ชั่วคราว',
          loading: false,
        },
      }));
    }
  };

  const handleSubmitReport = async () => {
    if (!reportTarget || !reportReason.trim()) return;
    setSubmittingReport(true);
    try {
      await submitCommunityReport(currentUser, 'chat_message', reportTarget.id, reportReason);
      setReportTarget(null);
      setReportReason('');
      showNotice('ส่งรายงานข้อความถึงผู้ดูแลระบบเรียบร้อยแล้ว');
    } catch {
      showNotice('ไม่สามารถส่งรายงานได้ในขณะนี้');
    } finally {
      setSubmittingReport(false);
    }
  };

  const invitableFriends = useMemo(() => {
    if (!activeChat || activeChat.chatType !== 'group') return [];
    const currentSet = new Set(activeChat.participantUids || []);
    return acceptedFriends.filter((f) => !currentSet.has(f.uid));
  }, [activeChat, acceptedFriends]);

  const myGroupIds = useMemo(
    () => new Set(chats.filter((c) => c.chatType === 'group').map((c) => c.id)),
    [chats]
  );

  return (
    <div className="space-y-3">
      {notice && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-semibold text-indigo-800 flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[560px]">
        {/* Left Sidebar: 1-on-1 DMs & Private Group Chats */}
        <div className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden">
          <div className="p-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">แชทส่วนตัว & กลุ่ม</h3>
            <button
              type="button"
              onClick={() => setShowCreateGroup((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              สร้างกลุ่ม
            </button>
          </div>

          {showCreateGroup && (
            <form
              onSubmit={handleCreateGroup}
              className="p-3 border-b border-slate-200 bg-slate-50 space-y-2"
            >
              <input
                type="text"
                value={newGroupTitle}
                onChange={(e) => setNewGroupTitle(e.target.value)}
                placeholder="ชื่อกลุ่ม เช่น ติวสอบ IELTS รอบค่ำ"
                maxLength={140}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <div className="flex items-center gap-2">
                <select
                  value={newGroupLang}
                  onChange={(e) => setNewGroupLang(e.target.value as CommunityLang)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                >
                  <option value="EN">EN</option>
                  <option value="CN">CN</option>
                  <option value="BOTH">EN + CN</option>
                </select>
                <button
                  type="submit"
                  disabled={creatingGroup || !newGroupTitle.trim()}
                  className="flex-1 rounded-lg bg-indigo-600 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {creatingGroup ? 'กำลังสร้าง...' : 'สร้างกลุ่ม (สุ่มรหัส 7 หลัก)'}
                </button>
              </div>
            </form>
          )}

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {loadingChats ? (
              <div className="py-10 text-center text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin mx-auto mb-1 text-indigo-600" />
                กำลังโหลดรายการแชท...
              </div>
            ) : chats.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-2.5">
                <MessageCircle className="w-7 h-7 text-slate-300 mx-auto" />
                <p className="text-xs font-semibold text-slate-700">ยังไม่มีแชทส่วนตัวหรือกลุ่ม</p>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  เพิ่มเพื่อนด้วยอีเมล เข้ากลุ่มด้วยรหัส 7 หลัก หรือกดปุ่ม “สร้างกลุ่ม” ด้านบนได้เลยครับ
                </p>
                {onGoToFriendsTab && (
                  <button
                    type="button"
                    onClick={onGoToFriendsTab}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    ไปหน้าเพิ่มเพื่อน & เข้ากลุ่ม
                  </button>
                )}
              </div>
            ) : (
              chats.map((chat) => {
                const isSelected = selectedChatId === chat.id;
                const displayTitle = getChatDisplayTitle(chat);
                return (
                  <button
                    key={chat.id}
                    type="button"
                    onClick={() => setSelectedChatId(chat.id)}
                    className={`w-full text-left rounded-xl px-3 py-2.5 transition-colors ${
                      isSelected
                        ? 'bg-indigo-50 border border-indigo-200'
                        : 'hover:bg-slate-50 border border-transparent'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 truncate flex items-center gap-1.5">
                        {chat.chatType === 'dm' ? (
                          <MessageCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        ) : (
                          <Users className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                        )}
                        {displayTitle}
                      </span>
                      <span className="text-[11px] text-slate-400 shrink-0">
                        {formatRelativeTimeTh(chat.lastMessageAt)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      <span className="text-[11px] text-slate-500 truncate">
                        {chat.lastMessageText || 'เริ่มบทสนทนา'}
                      </span>
                      {chat.chatType === 'group' && (
                        <span className="text-[10px] font-semibold text-slate-400 shrink-0 tabular-nums">
                          {chat.participantUids.length} คน
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Chat Area */}
        <div className="lg:col-span-8 rounded-2xl border border-slate-200 bg-white flex flex-col overflow-hidden max-h-[72vh]">
          {!activeChat ? (
            <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-2">
              <MessageCircle className="w-8 h-8 text-slate-300" />
              <p className="text-sm font-semibold text-slate-700">
                เลือกแชทเพื่อนหรือกลุ่มทางซ้ายเพื่อเริ่มคุย
              </p>
              <p className="text-xs text-slate-500">
                ข้อความที่ไม่ใช่ภาษาไทยสามารถกดปุ่ม “แปลเป็นไทย” ได้ทันทีครับ
              </p>
            </div>
          ) : (
            <>
              {/* Active Chat Header */}
              <div className="p-3.5 border-b border-slate-200 bg-slate-50/70 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-900 truncate">
                      {getChatDisplayTitle(activeChat)}
                    </div>
                    <div className="text-xs text-slate-500">
                      {activeChat.chatType === 'dm'
                        ? 'แชทส่วนตัว 1-on-1'
                        : `แชทกลุ่ม · สมาชิก ${activeChat.participantUids.length} คน`}
                    </div>
                  </div>

                  {activeChat.chatType === 'group' && (
                    <div className="flex flex-wrap items-center gap-2">
                      {activeChat.joinCode && (
                        <div className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-800 tabular-nums">
                          <KeyRound className="w-3.5 h-3.5" />
                          รหัสกลุ่ม: {activeChat.joinCode}
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(activeChat.joinCode || '');
                              showNotice(`คัดลอกรหัสเข้ากลุ่ม ${activeChat.joinCode} แล้ว`);
                            }}
                            title="คัดลอกรหัสเข้ากลุ่ม"
                            className="ml-1 text-indigo-600 hover:text-indigo-900"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      {activeChat.createdByUid === currentUser.uid && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCode((v) => !v);
                            setNewCodeInput(activeChat.joinCode || '');
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          เปลี่ยนรหัส
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setShowInviteModal(true)}
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        เชิญเพื่อนเข้ากลุ่ม
                      </button>
                    </div>
                  )}
                </div>

                {/* Inline Group Owner Code Editor */}
                {activeChat.chatType === 'group' &&
                  activeChat.createdByUid === currentUser.uid &&
                  editingCode && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200 bg-white p-2.5">
                      <span className="text-xs font-semibold text-slate-700">
                        ตั้งรหัสเข้ากลุ่มใหม่ (7 ตัวอักษร/ตัวเลข):
                      </span>
                      <input
                        type="text"
                        value={newCodeInput}
                        onChange={(e) =>
                          setNewCodeInput(
                            e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 7)
                          )
                        }
                        maxLength={7}
                        placeholder="เช่น 4829105"
                        className="w-32 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold tracking-wider uppercase tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <button
                        type="button"
                        disabled={savingCode || newCodeInput.trim().length !== 7}
                        onClick={() => void handleSaveJoinCode()}
                        className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {savingCode ? 'กำลังบันทึก...' : 'บันทึกรหัสใหม่'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCode(false)}
                        className="text-xs text-slate-500 hover:text-slate-800 px-1.5"
                      >
                        ยกเลิก
                      </button>
                    </div>
                  )}
              </div>

              {/* Messages */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-50/30">
                {loadingMessages ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin mx-auto mb-1 text-indigo-600" />
                    กำลังโหลดข้อความ...
                  </div>
                ) : messages.length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-500">
                    ยังไม่มีข้อความ เริ่มทักทายกันได้เลยครับ!
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isMine = msg.senderUid === currentUser.uid;
                    const translatable = canTranslateToThai(msg.content);
                    const tr = translations[msg.id];
                    const isGroupInviteCard = Boolean(msg.inviteGroupId);
                    const isRoomInviteCard = Boolean(msg.inviteRoomCode);
                    const alreadyInInvitedGroup = Boolean(
                      msg.inviteGroupId && myGroupIds.has(msg.inviteGroupId)
                    );

                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                      >
                        <div className="text-[11px] text-slate-400 mb-0.5 px-1">
                          {msg.senderName} · {formatRelativeTimeTh(msg.createdAt)}
                        </div>

                        {isRoomInviteCard ? (
                          <div className="max-w-[85%] rounded-2xl border border-amber-300 bg-gradient-to-br from-indigo-950 to-indigo-900 text-white p-3.5 space-y-2.5 shadow-sm">
                            <div className="flex items-center gap-2 text-xs font-extrabold text-amber-300">
                              <Music className="w-4 h-4 shrink-0" />
                              {msg.inviteRoomMode === 'karaoke_duet'
                                ? 'คำเชิญเข้าห้องร้องคาราโอเกะ'
                                : msg.inviteRoomMode === 'game_arena'
                                ? 'คำเชิญเข้าสนามแข่งคำศัพท์'
                                : 'คำเชิญเข้าห้องเรียนกลุ่ม'}
                            </div>
                            <div className="space-y-0.5">
                              <p className="text-sm font-bold text-white">
                                {msg.inviteRoomTitle || msg.content}
                              </p>
                              <p className="text-[11px] text-indigo-200">
                                รหัสห้อง: <span className="font-mono font-extrabold text-amber-300">{msg.inviteRoomCode}</span>
                              </p>
                            </div>
                            {onJoinRoomInvite ? (
                              <button
                                type="button"
                                onClick={() =>
                                  onJoinRoomInvite(
                                    msg.inviteRoomMode || 'karaoke_duet',
                                    msg.inviteRoomCode!
                                  )
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 px-3.5 py-2 text-xs font-extrabold text-slate-950 transition-colors"
                              >
                                <Music className="w-3.5 h-3.5" />
                                {isMine ? 'เปิดห้องนี้เลย' : 'เข้าร่วมห้องทันที'}
                              </button>
                            ) : (
                              <div className="text-[11px] text-indigo-200">
                                กรอกรหัส {msg.inviteRoomCode} เพื่อเข้าร่วมห้อง
                              </div>
                            )}
                          </div>
                        ) : isGroupInviteCard ? (
                          <div className="max-w-[85%] rounded-2xl border border-indigo-200 bg-indigo-50/80 p-3.5 space-y-2.5">
                            <div className="flex items-center gap-2 text-xs font-bold text-indigo-900">
                              <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                              คำเชิญเข้าร่วมกลุ่มแชท
                            </div>
                            <p className="text-sm font-semibold text-slate-900">
                              {msg.inviteGroupTitle || msg.content}
                            </p>
                            {isMine ? (
                              <div className="text-[11px] text-indigo-700">
                                ส่งคำเชิญเข้ากลุ่มนี้แล้ว
                              </div>
                            ) : alreadyInInvitedGroup ? (
                              <button
                                type="button"
                                onClick={() => setSelectedChatId(msg.inviteGroupId!)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                              >
                                <Check className="w-3.5 h-3.5" />
                                อยู่ในกลุ่มนี้แล้ว · เปิดกลุ่ม
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={acceptingInviteMsgId === msg.id}
                                onClick={() => void handleAcceptGroupInvite(msg)}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                              >
                                {acceptingInviteMsgId === msg.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                ยืนยันเข้าร่วมกลุ่ม
                              </button>
                            )}
                          </div>
                        ) : (
                          <>
                            <div
                              className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                                isMine
                                  ? 'bg-indigo-600 text-white'
                                  : 'bg-white border border-slate-200 text-slate-800'
                              }`}
                            >
                              <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                              {tr && !tr.loading && (
                                <div
                                  className={`mt-2 pt-2 border-t text-xs ${
                                    isMine
                                      ? 'border-indigo-500/60 text-indigo-100'
                                      : 'border-slate-100 text-slate-600'
                                  }`}
                                >
                                  แปลเป็นไทย: {tr.translatedTh}
                                </div>
                              )}
                            </div>

                            {/* ONLY "แปลเป็นไทย" (disabled for pure Thai) + Report */}
                            <div className="flex items-center gap-3 mt-1 px-1">
                              <button
                                type="button"
                                onClick={() => void handleTranslateToThai(msg)}
                                disabled={!translatable || Boolean(tr?.loading)}
                                title={
                                  translatable
                                    ? 'แปลข้อความนี้เป็นภาษาไทย'
                                    : 'ข้อความนี้เป็นภาษาไทยอยู่แล้ว'
                                }
                                className={`inline-flex items-center gap-1 text-[11px] font-medium transition-colors ${
                                  translatable
                                    ? 'text-slate-500 hover:text-indigo-600'
                                    : 'text-slate-300 cursor-not-allowed'
                                }`}
                              >
                                {tr?.loading ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Languages className="w-3 h-3" />
                                )}
                                แปลเป็นไทย
                              </button>

                              {!isMine && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReportTarget({
                                      id: `${activeChat.id}_${msg.id}`,
                                      snippet: `${msg.senderName}: ${msg.content.slice(0, 80)}`,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-amber-600"
                                >
                                  <Flag className="w-3 h-3" />
                                  รายงาน
                                </button>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Clean Message Composer */}
              <form
                onSubmit={handleSendMessage}
                className="p-3 border-t border-slate-200 bg-white flex items-center gap-2"
              >
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={2000}
                  placeholder="พิมพ์ข้อความ..."
                  className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                >
                  {sending ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  ส่ง
                </button>
              </form>
            </>
          )}
        </div>
      </div>

      {/* Invite Friends to Group Modal */}
      {showInviteModal && activeChat && activeChat.chatType === 'group' && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-indigo-600" />
                เชิญเพื่อนเข้ากลุ่ม “{activeChat.title}”
              </h4>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              ระบบจะส่งการ์ดคำเชิญไปที่แชทส่วนตัวของเพื่อน เพื่อนสามารถกดยืนยันเพื่อเข้ากลุ่มได้ทันที
              (หรือแชร์รหัสกลุ่ม <strong className="text-slate-800">{activeChat.joinCode}</strong> ให้เพื่อนกรอกเข้ากลุ่มได้เลย)
            </p>

            {invitableFriends.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                เพื่อนของคุณทุกคนอยู่ในกลุ่มนี้แล้ว หรือยังไม่มีรายชื่อเพื่อนในระบบ
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                {invitableFriends.map((f) => {
                  const sent = Boolean(invitedUidsInSession[f.uid]);
                  return (
                    <div key={f.uid} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {f.photoURL ? (
                          <img
                            src={f.photoURL}
                            alt={f.displayName}
                            className="w-8 h-8 rounded-full object-cover border border-slate-200"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-full bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center">
                            {f.displayName.slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <span className="text-xs font-semibold text-slate-800 truncate">
                          {f.displayName}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={sent || invitingUid === f.uid}
                        onClick={() => void handleInviteFriendToGroup(f.uid, f.displayName)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                          sent
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50'
                        }`}
                      >
                        {sent
                          ? 'ส่งคำเชิญแล้ว'
                          : invitingUid === f.uid
                          ? 'กำลังส่ง...'
                          : 'ส่งคำเชิญ'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Report Modal */}
      {reportTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Flag className="w-4 h-4 text-amber-600" />
                รายงานข้อความไม่เหมาะสม
              </h4>
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 line-clamp-2">“{reportTarget.snippet}”</p>
            <textarea
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              rows={3}
              maxLength={400}
              placeholder="ระบุเหตุผลในการรายงาน..."
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={submittingReport || !reportReason.trim()}
                onClick={() => void handleSubmitReport()}
                className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {submittingReport ? 'กำลังส่ง...' : 'ส่งรายงาน'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
