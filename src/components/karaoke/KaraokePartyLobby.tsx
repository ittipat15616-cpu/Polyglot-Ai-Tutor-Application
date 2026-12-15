import React, { useState } from 'react';
import {
  Copy,
  Link2,
  Loader2,
  LogIn,
  LogOut,
  Mic,
  Music,
  Play,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { openLoginModal } from '../../services/authHeaders';
import type { KaraokePartyController } from './useKaraokePartyRoom';

interface KaraokePartyLobbyProps {
  party: KaraokePartyController;
  defaultLang: 'EN' | 'CN';
  onPickSongInLibrary: () => void;
}

export const KaraokePartyLobby: React.FC<KaraokePartyLobbyProps> = ({
  party,
  defaultLang,
  onPickSongInLibrary,
}) => {
  const [roomTitle, setRoomTitle] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [joinCode, setJoinCode] = useState('');
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const showCopied = (msg: string) => {
    setCopiedNotice(msg);
    window.setTimeout(() => setCopiedNotice((c) => (c === msg ? null : c)), 2800);
  };

  if (!party.currentUser) {
    return (
      <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
          <Users size={28} />
        </div>
        <div className="space-y-1 max-w-md mx-auto">
          <h3 className="text-base font-extrabold text-slate-900">ร้องคาราโอเกะกับเพื่อนแบบเรียลไทม์</h3>
          <p className="text-xs text-slate-500 leading-relaxed">
            เข้าสู่ระบบด้วยบัญชี Google เพื่อสร้างห้องปาร์ตี้คาราโอเกะ ชวนเพื่อนเข้ามาร้องดูเอ็ตซิงก์เวลาเพลงและเนื้อร้องพร้อมกัน
            เปิดไมค์คุย/ร้องสด และส่งอิโมจิเชียร์กันได้ทันที
          </p>
        </div>
        <button
          type="button"
          onClick={() => openLoginModal()}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 text-xs font-extrabold text-white"
        >
          <LogIn size={15} />
          เข้าสู่ระบบเพื่อสร้างหรือเข้าห้องคาราโอเกะ
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {copiedNotice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-800">
          {copiedNotice}
        </div>
      )}

      {party.error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-bold text-rose-700 flex items-center justify-between gap-2">
          <span>{party.error}</span>
          <button type="button" onClick={party.clearError} className="text-rose-500 hover:text-rose-800">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Active Party Room Status Card (when Host is picking a song or Friend is waiting for Host to pick a song) */}
      {party.room ? (
        <div className="bg-white rounded-3xl border-2 border-indigo-200 p-5 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-0.5 text-[11px] font-extrabold text-white">
                  <Mic size={12} /> กำลังอยู่ในห้องคาราโอเกะ
                </span>
                <span className="font-mono text-xs font-extrabold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 rounded-lg">
                  รหัส {party.room.code}
                </span>
                <span className="text-xs font-bold text-slate-500 tabular-nums">
                  {party.room.members.length} คนในห้อง
                </span>
              </div>
              <h3 className="text-base font-extrabold text-slate-900">{party.room.title}</h3>
              <p className="text-xs text-slate-500">
                {party.isHost
                  ? 'คุณเป็น Host — กดเลือกเพลงจากคลังเพลงฮิต เพลงชุมชน หรือค้นหา YouTube แล้วระบบจะเปิดเพลงพร้อมเนื้อร้องซิงก์ให้ทุกคนในห้องทันทีครับ!'
                  : `รอ Host (${party.room.hostName}) เลือกเพลงจากคลัง เมื่อ Host เปิดเพลงหน้าสตูดิโอจะเด้งขึ้นมาให้ร้องพร้อมกันอัตโนมัติ (ฟรี 0 เครดิต!)`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(party.room!.code);
                  showCopied(`คัดลอกรหัสห้อง ${party.room!.code} แล้ว!`);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 px-3 py-2 text-xs font-bold text-slate-700"
              >
                <Copy size={13} /> คัดลอกรหัส
              </button>
              <button
                type="button"
                onClick={() => {
                  const url = `${window.location.origin}${window.location.pathname}?tab=karaoke&karaokeRoom=${party.room!.code}`;
                  void navigator.clipboard?.writeText(url);
                  showCopied(`คัดลอกลิงก์ชวนเพื่อนเข้าห้อง ${party.room!.code} แล้ว!`);
                }}
                className="inline-flex items-center gap-1 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-3 py-2 text-xs font-bold text-indigo-700"
              >
                <Link2 size={13} /> คัดลอกลิงก์ชวนเพื่อน
              </button>
              {party.isHost && (
                <button
                  type="button"
                  onClick={onPickSongInLibrary}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-extrabold text-white"
                >
                  <Music size={14} /> เลือกเพลงเปิดให้ห้อง
                </button>
              )}
              <button
                type="button"
                onClick={party.leaveRoom}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 px-3 py-2 text-xs font-bold text-rose-700"
              >
                <LogOut size={13} /> ออกจากห้อง
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
            {party.room.members.map((m) => (
              <div
                key={m.peerId}
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700"
              >
                {m.name} {m.isHost ? '(Host)' : ''} ·{' '}
                <span className="text-indigo-600">
                  {m.roleSlot === 'A' ? 'นักร้อง A' : m.roleSlot === 'B' ? 'นักร้อง B' : 'คนเชียร์'}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Create OR Join Karaoke Party Room */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Create Party Room (7 cols) */}
          <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200 p-5 space-y-4">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <Mic size={18} className="text-indigo-600" />
                สร้างห้องปาร์ตี้คาราโอเกะกับเพื่อน
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Host เลือกเพลงไหนก็ได้จากคลังเพลงฮิต เพลงชุมชน หรือ YouTube — เพื่อนทุกคนจะเห็นเนื้อร้อง คำอ่าน คำแปลไทย และซิงก์เวลาเล่นเพลงตรงกันทันที (เพื่อนร้องฟรี 0 เครดิต)
              </p>
            </div>

            <div className="space-y-3">
              <input
                type="text"
                value={roomTitle}
                onChange={(e) => setRoomTitle(e.target.value)}
                maxLength={80}
                placeholder="ตั้งชื่อห้องคาราโอเกะ (เช่น คืนนี้ร้องเพลงชิลๆ ฝึกสำเนียง)"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isPublic}
                    onChange={(e) => setIsPublic(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>เปิดเป็นห้องสาธารณะ (หากไม่ติ๊ก เข้าได้เฉพาะรหัสห้อง 6 หลัก)</span>
                </label>

                <button
                  type="button"
                  disabled={party.connecting}
                  onClick={() =>
                    void party.createRoom({
                      title: roomTitle,
                      lang: defaultLang,
                      isPublic,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 px-5 py-2.5 text-xs font-extrabold text-white disabled:opacity-50 whitespace-nowrap"
                >
                  {party.connecting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Play size={14} fill="currentColor" />
                  )}
                  สร้างห้องคาราโอเกะเลย
                </button>
              </div>
            </div>
          </div>

          {/* Join by Code (5 cols) */}
          <div className="lg:col-span-5 bg-white rounded-3xl border border-slate-200 p-5 space-y-3 flex flex-col justify-between">
            <div className="space-y-1">
              <h3 className="text-sm font-extrabold text-slate-900">มีรหัสห้องจากเพื่อน?</h3>
              <p className="text-xs text-slate-500">
                กรอกรหัส 6 หลักเพื่อจอยเข้าไปร้องดูเอ็ตและเปิดไมค์คุยกับเพื่อนได้เลย (ชื่อที่แสดง: <strong>{party.myDisplayName}</strong>)
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="รหัสห้อง..."
                maxLength={8}
                className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs font-extrabold uppercase tracking-wider text-slate-900"
              />
              <button
                type="button"
                disabled={party.connecting || joinCode.trim().length < 4}
                onClick={() => void party.joinRoom(joinCode)}
                className="rounded-xl bg-slate-900 hover:bg-slate-800 px-4 py-2.5 text-xs font-extrabold text-white disabled:opacity-40 whitespace-nowrap"
              >
                เข้าร่วมห้อง
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Active Public Karaoke Rooms */}
      <div className="bg-white rounded-3xl border border-slate-200 p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <Users size={15} className="text-indigo-600" />
            ห้องคาราโอเกะสาธารณะที่กำลังเปิดอยู่ ({party.publicRooms.length})
          </h3>
          <button
            type="button"
            onClick={() => void party.refreshPublicRooms()}
            className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-indigo-600"
          >
            <RefreshCw size={13} className={party.loadingPublicRooms ? 'animate-spin' : ''} />
            รีเฟรช
          </button>
        </div>

        {party.publicRooms.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
            ยังไม่มีห้องคาราโอเกะสาธารณะในตอนนี้ — กดสร้างห้องใหม่ด้านบน หรือเปิดเพลงที่ชอบแล้วกดปุ่ม <strong>“ชวนเพื่อนร้องเพลงนี้”</strong> ได้เลยครับ!
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {party.publicRooms.map((r) => (
              <div
                key={r.code}
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-extrabold text-slate-900 truncate">{r.title}</div>
                  {r.karaokeSongTitle && (
                    <div className="text-[11px] font-semibold text-indigo-700 truncate">
                      เพลง: {r.karaokeSongTitle}
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    รหัส {r.code} · Host: {r.hostName} · {r.memberCount} คน
                  </div>
                </div>
                <button
                  type="button"
                  disabled={party.connecting || party.room?.code === r.code}
                  onClick={() => void party.joinRoom(r.code)}
                  className="rounded-xl bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-xs font-extrabold text-white disabled:opacity-50 shrink-0"
                >
                  {party.room?.code === r.code ? 'อยู่ในห้อง' : 'จอยห้อง'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default KaraokePartyLobby;
