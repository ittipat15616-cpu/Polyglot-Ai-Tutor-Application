import React, { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  CheckCircle2,
  Edit3,
  KeyRound,
  Loader2,
  Mail,
  MessageCircle,
  Search,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  callCommunityApi,
  getCommunityDisplayName,
  updateCommunityNickname,
  type CommunityFriendshipDoc,
  type CommunityProfileDoc,
} from './communityTypes';

interface CommunityFriendsTabProps {
  currentUser: User;
  myProfile: CommunityProfileDoc | null;
  friendships: CommunityFriendshipDoc[];
  onOpenChatById: (chatId: string) => void;
}

interface FoundFriendResult {
  uid: string;
  displayName: string;
  photoURL?: string;
  relationStatus: 'none' | 'pending_sent' | 'pending_received' | 'accepted';
  pairId: string;
  dmChatId?: string;
}

interface FoundGroupPreview {
  id: string;
  title: string;
  lang: string;
  memberCount: number;
  alreadyMember: boolean;
}

export const CommunityFriendsTab: React.FC<CommunityFriendsTabProps> = ({
  currentUser,
  myProfile,
  friendships,
  onOpenChatById,
}) => {
  // Exact email search state
  const [emailInput, setEmailInput] = useState('');
  const [searchingEmail, setSearchingEmail] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [foundUser, setFoundUser] = useState<FoundFriendResult | null>(null);
  const [sendingRequest, setSendingRequest] = useState(false);

  // Join group by 7-char code state
  const [groupCodeInput, setGroupCodeInput] = useState('');
  const [lookingUpGroup, setLookingUpGroup] = useState(false);
  const [groupLookupMsg, setGroupLookupMsg] = useState<string | null>(null);
  const [foundGroup, setFoundGroup] = useState<FoundGroupPreview | null>(null);
  const [joiningGroup, setJoiningGroup] = useState(false);

  // Friendship response busy state
  const [respondingPairId, setRespondingPairId] = useState<string | null>(null);

  // Nickname settings state
  const currentNickname = getCommunityDisplayName(myProfile, currentUser);
  const [nicknameInput, setNicknameInput] = useState(currentNickname);
  const [savingNickname, setSavingNickname] = useState(false);

  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  };

  const incomingRequests = useMemo(
    () =>
      friendships.filter(
        (f) => f.status === 'pending' && f.recipientUid === currentUser.uid
      ),
    [friendships, currentUser.uid]
  );

  const outgoingRequests = useMemo(
    () =>
      friendships.filter(
        (f) => f.status === 'pending' && f.requesterUid === currentUser.uid
      ),
    [friendships, currentUser.uid]
  );

  const acceptedFriends = useMemo(
    () => friendships.filter((f) => f.status === 'accepted'),
    [friendships]
  );

  const getOtherMember = (f: CommunityFriendshipDoc) => {
    return (
      f.memberProfiles.find((m) => m.uid !== currentUser.uid) || {
        uid: f.memberUids.find((u) => u !== currentUser.uid) || '',
        displayName: 'เพื่อนในชุมชน',
      }
    );
  };

  const handleFindByEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = emailInput.trim();
    if (!clean) return;
    setSearchingEmail(true);
    setSearchMessage(null);
    setFoundUser(null);
    try {
      const res = await callCommunityApi<{
        ok: boolean;
        found: boolean;
        user?: FoundFriendResult;
      }>('/api/community/friends/find-by-email', { email: clean });
      if (!res.found || !res.user) {
        setSearchMessage('ไม่พบผู้ใช้ที่ลงทะเบียนด้วยอีเมลนี้ในระบบครับ');
      } else {
        setFoundUser(res.user);
      }
    } catch (err: any) {
      setSearchMessage(err?.message || 'ไม่สามารถค้นหาอีเมลนี้ได้');
    } finally {
      setSearchingEmail(false);
    }
  };

  const handleSendFriendRequest = async (targetUid: string) => {
    setSendingRequest(true);
    try {
      const res = await callCommunityApi<{
        ok: boolean;
        status: 'pending' | 'accepted';
        dmChatId?: string;
      }>('/api/community/friends/request', { targetUid });
      if (res.status === 'accepted') {
        showToast('เป็นเพื่อนกันเรียบร้อยแล้ว! เปิดแชท 1-on-1 ได้ทันที');
        setFoundUser((prev) =>
          prev ? { ...prev, relationStatus: 'accepted', dmChatId: res.dmChatId } : null
        );
      } else {
        showToast('ส่งคำขอเป็นเพื่อนเรียบร้อยแล้ว รออีกฝ่ายกดยืนยันครับ');
        setFoundUser((prev) => (prev ? { ...prev, relationStatus: 'pending_sent' } : null));
      }
    } catch (err: any) {
      showToast(err?.message || 'ไม่สามารถส่งคำขอเป็นเพื่อนได้');
    } finally {
      setSendingRequest(false);
    }
  };

  const handleRespondRequest = async (
    pairId: string,
    action: 'accept' | 'decline' | 'cancel' | 'unfriend'
  ) => {
    setRespondingPairId(pairId);
    try {
      const res = await callCommunityApi<{ ok: boolean; dmChatId?: string }>(
        '/api/community/friends/respond',
        { pairId, action }
      );
      if (action === 'accept') {
        showToast('ยืนยันเป็นเพื่อนแล้ว! เริ่มแชท 1-on-1 ได้เลย');
        if (foundUser?.pairId === pairId) {
          setFoundUser((prev) =>
            prev ? { ...prev, relationStatus: 'accepted', dmChatId: res.dmChatId } : null
          );
        }
      } else if (action === 'decline') {
        showToast('ปฏิเสธคำขอเป็นเพื่อนแล้ว');
      } else if (action === 'cancel') {
        showToast('ยกเลิกคำขอเป็นเพื่อนแล้ว');
      } else {
        showToast('ลบออกจากรายชื่อเพื่อนแล้ว');
      }
    } catch (err: any) {
      showToast(err?.message || 'ไม่สามารถดำเนินการได้ในขณะนี้');
    } finally {
      setRespondingPairId(null);
    }
  };

  const handleLookupGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = groupCodeInput.trim().toUpperCase();
    if (clean.length !== 7) {
      setGroupLookupMsg('กรุณากรอกรหัสเข้ากลุ่มให้ครบ 7 ตัวอักษรหรือตัวเลขครับ');
      return;
    }
    setLookingUpGroup(true);
    setGroupLookupMsg(null);
    setFoundGroup(null);
    try {
      const res = await callCommunityApi<{
        ok: boolean;
        found: boolean;
        group?: FoundGroupPreview;
      }>('/api/community/groups/lookup', { joinCode: clean });
      if (!res.found || !res.group) {
        setGroupLookupMsg(`ไม่พบกลุ่มที่ใช้รหัส "${clean}" กรุณาตรวจสอบรหัสอีกครั้งครับ`);
      } else {
        setFoundGroup(res.group);
      }
    } catch (err: any) {
      setGroupLookupMsg(err?.message || 'ไม่สามารถค้นหากลุ่มได้');
    } finally {
      setLookingUpGroup(false);
    }
  };

  const handleJoinFoundGroup = async () => {
    const clean = groupCodeInput.trim().toUpperCase();
    if (!foundGroup || clean.length !== 7) return;
    setJoiningGroup(true);
    try {
      const res = await callCommunityApi<{ ok: boolean; groupId: string; title: string }>(
        '/api/community/groups/join-by-code',
        { joinCode: clean }
      );
      showToast(`เข้าร่วมกลุ่ม "${res.title}" เรียบร้อยแล้ว!`);
      setFoundGroup(null);
      setGroupCodeInput('');
      if (res.groupId) onOpenChatById(res.groupId);
    } catch (err: any) {
      showToast(err?.message || 'ไม่สามารถเข้าร่วมกลุ่มได้');
    } finally {
      setJoiningGroup(false);
    }
  };

  const handleSaveNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingNickname(true);
    try {
      const updated = await updateCommunityNickname(currentUser, nicknameInput);
      setNicknameInput(updated);
      showToast(`เปลี่ยนชื่อแสดงผลเป็น "${updated}" เรียบร้อยแล้ว`);
    } catch (err: any) {
      showToast(err?.message || 'ไม่สามารถบันทึกชื่อแสดงผลได้');
    } finally {
      setSavingNickname(false);
    }
  };

  return (
    <div className="space-y-5">
      {toast && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {toast}
          </span>
          <button type="button" onClick={() => setToast(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top Row: Add Friend by Email + Join Group by 7-Digit Code */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Card 1: Find Friend by Exact Email */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-indigo-600" />
              เพิ่มเพื่อนด้วยอีเมล
            </h3>
            <p className="text-xs text-slate-500">
              กรอกอีเมลของเพื่อนให้ถูกต้องเพื่อส่งคำขอเป็นเพื่อน (ระบบไม่เปิดเผยอีเมลของผู้อื่น)
            </p>
          </div>

          <form onSubmit={handleFindByEmail} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="example@gmail.com"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <button
              type="submit"
              disabled={searchingEmail || !emailInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
            >
              {searchingEmail ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Search className="w-3.5 h-3.5" />
              )}
              ค้นหา
            </button>
          </form>

          {searchMessage && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {searchMessage}
            </div>
          )}

          {foundUser && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {foundUser.photoURL ? (
                  <img
                    src={foundUser.photoURL}
                    alt={foundUser.displayName}
                    className="w-10 h-10 rounded-full object-cover border border-slate-200"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center">
                    {foundUser.displayName.slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">
                    {foundUser.displayName}
                  </div>
                  <div className="text-[11px] text-slate-500">สมาชิก Polyglot Community</div>
                </div>
              </div>

              {foundUser.relationStatus === 'accepted' ? (
                <button
                  type="button"
                  onClick={() => foundUser.dmChatId && onOpenChatById(foundUser.dmChatId)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  แชท 1-1
                </button>
              ) : foundUser.relationStatus === 'pending_sent' ? (
                <span className="text-xs font-semibold text-amber-700 px-2.5 py-1 rounded-lg bg-amber-100">
                  ส่งคำขอแล้ว
                </span>
              ) : foundUser.relationStatus === 'pending_received' ? (
                <button
                  type="button"
                  disabled={respondingPairId === foundUser.pairId}
                  onClick={() => void handleRespondRequest(foundUser.pairId, 'accept')}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  ยืนยันเป็นเพื่อน
                </button>
              ) : (
                <button
                  type="button"
                  disabled={sendingRequest}
                  onClick={() => void handleSendFriendRequest(foundUser.uid)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                >
                  {sendingRequest ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <UserPlus className="w-3.5 h-3.5" />
                  )}
                  เพิ่มเพื่อน
                </button>
              )}
            </div>
          )}
        </div>

        {/* Card 2: Join Group by 7-Digit Code */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-600" />
              เข้าร่วมกลุ่มด้วยรหัส 7 หลัก
            </h3>
            <p className="text-xs text-slate-500">
              นำรหัส 7 ตัวที่ได้จากผู้สร้างกลุ่มมากรอกเพื่อเข้าร่วมแชทกลุ่มได้ทันที (ไม่ต้องเป็นเพื่อนกันก่อนก็ได้)
            </p>
          </div>

          <form onSubmit={handleLookupGroup} className="flex items-center gap-2">
            <input
              type="text"
              value={groupCodeInput}
              onChange={(e) =>
                setGroupCodeInput(
                  e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 7)
                )
              }
              maxLength={7}
              placeholder="กรอกรหัส 7 ตัว เช่น 4829105"
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-bold tracking-widest uppercase tabular-nums text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <button
              type="submit"
              disabled={lookingUpGroup || groupCodeInput.trim().length !== 7}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
            >
              {lookingUpGroup ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Search className="w-3.5 h-3.5" />
              )}
              ค้นหากลุ่ม
            </button>
          </form>

          {groupLookupMsg && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {groupLookupMsg}
            </div>
          )}

          {foundGroup && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-emerald-600 shrink-0" />
                  {foundGroup.title}
                </div>
                <div className="text-[11px] text-slate-600 tabular-nums">
                  สมาชิก {foundGroup.memberCount} คน · ภาษา {foundGroup.lang}
                </div>
              </div>
              {foundGroup.alreadyMember ? (
                <button
                  type="button"
                  onClick={() => onOpenChatById(foundGroup.id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
                >
                  เปิดแชทกลุ่ม
                </button>
              ) : (
                <button
                  type="button"
                  disabled={joiningGroup}
                  onClick={() => void handleJoinFoundGroup()}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap"
                >
                  {joiningGroup ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Check className="w-3.5 h-3.5" />
                  )}
                  ยืนยันเข้ากลุ่ม
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Incoming Friend Requests */}
      {incomingRequests.length > 0 && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-bold text-indigo-950 flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-indigo-600" />
            คำขอเป็นเพื่อนที่รอการยืนยัน ({incomingRequests.length})
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {incomingRequests.map((req) => {
              const other = getOtherMember(req);
              const busy = respondingPairId === req.id;
              return (
                <div
                  key={req.id}
                  className="rounded-xl border border-indigo-200 bg-white p-3 flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-700 font-bold text-xs flex items-center justify-center shrink-0">
                      {other.displayName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">
                        {other.displayName}
                      </div>
                      <div className="text-[11px] text-slate-500">ส่งคำขอเป็นเพื่อนถึงคุณ</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRespondRequest(req.id, 'accept')}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      ยืนยัน
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRespondRequest(req.id, 'decline')}
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                    >
                      ปฏิเสธ
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Friends List + Outgoing Requests */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-600" />
              รายชื่อเพื่อนของคุณ ({acceptedFriends.length})
            </h3>
          </div>

          {acceptedFriends.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
              ยังไม่มีรายชื่อเพื่อน ลองค้นหาเพื่อนด้วยอีเมลด้านบนเพื่อเริ่มแชท 1-on-1 ได้เลยครับ
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {acceptedFriends.map((f) => {
                const other = getOtherMember(f);
                return (
                  <div key={f.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {other.photoURL ? (
                        <img
                          src={other.photoURL}
                          alt={other.displayName}
                          className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className="w-9 h-9 rounded-full bg-emerald-100 text-emerald-700 font-bold text-xs flex items-center justify-center shrink-0">
                          {other.displayName.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <span className="text-sm font-semibold text-slate-900 truncate">
                        {other.displayName}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {f.dmChatId && (
                        <button
                          type="button"
                          onClick={() => onOpenChatById(f.dmChatId!)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 whitespace-nowrap"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          แชท
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={respondingPairId === f.id}
                        onClick={() => void handleRespondRequest(f.id, 'unfriend')}
                        className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:text-rose-600 hover:border-rose-200"
                      >
                        ลบเพื่อน
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {outgoingRequests.length > 0 && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              <div className="text-xs font-semibold text-slate-500">
                คำขอที่คุณส่งออกไปแล้ว ({outgoingRequests.length})
              </div>
              <div className="space-y-1.5">
                {outgoingRequests.map((req) => {
                  const other = getOtherMember(req);
                  return (
                    <div
                      key={req.id}
                      className="rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-semibold text-slate-700 truncate">
                        {other.displayName} (รออีกฝ่ายยืนยัน)
                      </span>
                      <button
                        type="button"
                        disabled={respondingPairId === req.id}
                        onClick={() => void handleRespondRequest(req.id, 'cancel')}
                        className="text-rose-600 hover:text-rose-800 font-semibold whitespace-nowrap"
                      >
                        ยกเลิกคำขอ
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Community Display Nickname Settings Card */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 space-y-3.5">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Edit3 className="w-4 h-4 text-indigo-600" />
              ชื่อแสดงผลในชุมชน (เปลี่ยนได้ตลอดเวลา)
            </h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              ชื่อนี้จะถูกใช้เป็นชื่อเริ่มต้นเวลาคุณโพสต์ แชทสาธารณะ แชทกลุ่ม เข้าห้องเรียน ร้องคาราโอเกะ
              หรือเล่นเกมคำศัพท์ โดยไม่แสดงชื่อจริงจากอีเมลของคุณครับ
            </p>
          </div>

          <form onSubmit={handleSaveNickname} className="space-y-2.5">
            <input
              type="text"
              value={nicknameInput}
              onChange={(e) => setNicknameInput(e.target.value)}
              maxLength={40}
              placeholder="ตั้งชื่อเล่นที่อยากให้คนอื่นเห็น..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              disabled={savingNickname || nicknameInput.trim().length < 2}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {savingNickname ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              บันทึกชื่อแสดงผล
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
