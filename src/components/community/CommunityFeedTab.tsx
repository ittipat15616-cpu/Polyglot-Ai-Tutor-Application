import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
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
  BookmarkPlus,
  Check,
  CheckCircle2,
  Edit3,
  EyeOff,
  Flag,
  Heart,
  ImagePlus,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../../firebase';
import { saveWordToWordbook } from '../../services/wordbookService';
import {
  awardCommunityXp,
  callCommunityApi,
  formatRelativeTimeTh,
  getCommunityDisplayName,
  getSafePhotoUrl,
  submitCommunityReport,
  type CommunityCommentDoc,
  type CommunityLang,
  type CommunityPostDoc,
  type CommunityProfileDoc,
} from './communityTypes';

interface CommunityFeedTabProps {
  currentUser: User;
  activeLang: 'EN' | 'CN';
  myProfile: CommunityProfileDoc | null;
}

type ActivePostType = 'discussion' | 'milestone' | 'correction';
type FeedFilter = 'all' | 'EN' | 'CN' | 'milestone' | 'correction';

interface RedactBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const POST_TYPE_META: Record<
  ActivePostType,
  { label: string; accent: string; shortPrompt: string }
> = {
  discussion: {
    label: 'แชร์ความรู้ / ถามตอบ',
    accent: 'text-slate-700',
    shortPrompt: 'แชร์เทคนิคการจำศัพท์ แนะนำซีรีส์ หรือถามข้อสงสัยภาษา...',
  },
  milestone: {
    label: 'แชร์ผลสอบ (แนบภาพผลสอบ)',
    accent: 'text-emerald-700',
    shortPrompt: 'เล่าประสบการณ์การเตรียมสอบ แนวข้อสอบ หรือความภูมิใจครั้งนี้...',
  },
  correction: {
    label: 'ขอให้เพื่อนช่วยแก้ประโยค',
    accent: 'text-indigo-700',
    shortPrompt: 'อธิบายบริบทว่าอยากสื่อสารอะไร เพื่อให้เพื่อนช่วยเกลาประโยคได้ตรงจุด...',
  },
};

export const CommunityFeedTab: React.FC<CommunityFeedTabProps> = ({
  currentUser,
  activeLang,
  myProfile,
}) => {
  const [posts, setPosts] = useState<CommunityPostDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FeedFilter>('all');
  const [likedIds, setLikedIds] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);

  // Composer state
  const [postType, setPostType] = useState<ActivePostType>('discussion');
  const [postLang, setPostLang] = useState<CommunityLang>(activeLang);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [originalSentence, setOriginalSentence] = useState('');
  const [scoreLabel, setScoreLabel] = useState('');
  const [scoreValue, setScoreValue] = useState('');
  const [scoreLevel, setScoreLevel] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Score proof image & optional privacy redaction canvas state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const redactCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedImageRef = useRef<HTMLImageElement | null>(null);
  const [scoreImagePreview, setScoreImagePreview] = useState<string | null>(null);
  const [redactBoxes, setRedactBoxes] = useState<RedactBox[]>([]);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);

  // Expanded comments drawer per post
  const [expandedPostId, setExpandedPostId] = useState<string | null>(null);
  const [comments, setComments] = useState<CommunityCommentDoc[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [isCorrectionMode, setIsCorrectionMode] = useState(false);
  const [correctedSentence, setCorrectedSentence] = useState('');
  const [explanationTh, setExplanationTh] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [savedWordKeys, setSavedWordKeys] = useState<Record<string, boolean>>({});

  // Report modal state (supports both posts & comments)
  const [reportTarget, setReportTarget] = useState<{
    targetType: 'post' | 'comment';
    id: string;
    snippet: string;
  } | null>(null);
  const [reportReason, setReportReason] = useState('');
  const [submittingReport, setSubmittingReport] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  };

  // Sync composer language when top bar switches
  useEffect(() => {
    setPostLang(activeLang);
  }, [activeLang]);

  // Load bounded community posts (limit 40), excluding legacy voice_diary posts
  useEffect(() => {
    const q = query(
      collection(db, 'community_posts'),
      orderBy('createdAt', 'desc'),
      limit(40)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityPostDoc[] = [];
        snap.forEach((docSnap) => {
          const item = docSnap.data() as CommunityPostDoc;
          if (item.postType !== 'voice_diary') {
            list.push(item);
          }
        });
        setPosts(list);
        setLoading(false);
      },
      (err) => {
        console.warn('[CommunityFeed] snapshot error:', err);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  // Load comments for the currently expanded post (bounded limit 30)
  useEffect(() => {
    if (!expandedPostId) {
      setComments([]);
      return;
    }
    setLoadingComments(true);
    const q = query(
      collection(db, 'community_posts', expandedPostId, 'comments'),
      orderBy('createdAt', 'asc'),
      limit(30)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: CommunityCommentDoc[] = [];
        snap.forEach((docSnap) => list.push(docSnap.data() as CommunityCommentDoc));
        setComments(list);
        setLoadingComments(false);
      },
      (err) => {
        console.warn('[CommunityFeed] comments error:', err);
        setLoadingComments(false);
      }
    );
    return () => unsub();
  }, [expandedPostId]);

  // Draw score image + black privacy redaction bars onto canvas
  useEffect(() => {
    const canvas = redactCanvasRef.current;
    const img = loadedImageRef.current;
    if (!canvas || !img || !scoreImagePreview) return;

    const maxW = 1100;
    const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, w, h);

    // Draw saved redaction bars
    ctx.fillStyle = '#0f172a';
    for (const box of redactBoxes) {
      ctx.fillRect(box.x * w, box.y * h, box.w * w, box.h * h);
    }

    // Draw active drag preview
    if (dragStart && dragCurrent) {
      const rx = Math.min(dragStart.x, dragCurrent.x) * w;
      const ry = Math.min(dragStart.y, dragCurrent.y) * h;
      const rw = Math.abs(dragCurrent.x - dragStart.x) * w;
      const rh = Math.abs(dragCurrent.y - dragStart.y) * h;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.strokeRect(rx, ry, rw, rh);
    }
  }, [scoreImagePreview, redactBoxes, dragStart, dragCurrent]);

  const handleSelectScoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('กรุณาเลือกไฟล์รูปภาพ (JPG, PNG หรือ WebP) เท่านั้นครับ');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      showToast('ไฟล์รูปภาพใหญ่เกิน 8 MB กรุณาเลือกภาพที่เล็กลงครับ');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        loadedImageRef.current = img;
        setRedactBoxes([]);
        setDragStart(null);
        setDragCurrent(null);
        setScoreImagePreview(dataUrl);
      };
      img.onerror = () => {
        showToast('ไม่สามารถอ่านไฟล์รูปภาพนี้ได้ กรุณาลองไฟล์อื่นครับ');
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const getRelativeCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = redactCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getRelativeCanvasPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragStart(pt);
    setDragCurrent(pt);
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart) return;
    const pt = getRelativeCanvasPoint(e);
    if (pt) setDragCurrent(pt);
  };

  const handleCanvasPointerUp = () => {
    if (dragStart && dragCurrent) {
      const x = Math.min(dragStart.x, dragCurrent.x);
      const y = Math.min(dragStart.y, dragCurrent.y);
      const w = Math.abs(dragCurrent.x - dragStart.x);
      const h = Math.abs(dragCurrent.y - dragStart.y);
      if (w > 0.01 && h > 0.01) {
        setRedactBoxes((prev) => [...prev, { x, y, w, h }]);
      }
    }
    setDragStart(null);
    setDragCurrent(null);
  };

  const filteredPosts = useMemo(() => {
    return posts.filter((p) => {
      if (filter === 'all') return true;
      if (filter === 'EN' || filter === 'CN') return p.lang === filter || p.lang === 'BOTH';
      return p.postType === filter;
    });
  }, [posts, filter]);

  const handleCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanContent = content.trim();
    if (!cleanContent) {
      showToast('กรุณาเขียนเนื้อหาโพสต์ก่อนเผยแพร่ครับ');
      return;
    }
    if (postType === 'correction' && !originalSentence.trim()) {
      showToast('กรุณากรอกประโยคที่อยากให้เพื่อนช่วยแก้ครับ');
      return;
    }
    if (postType === 'milestone' && !scoreImagePreview) {
      showToast('กรุณาอัปโหลดรูปภาพผลสอบก่อนโพสต์ในหมวดแชร์ผลสอบครับ');
      return;
    }

    setSubmitting(true);
    try {
      let uploadedScoreImageUrl: string | undefined;

      if (postType === 'milestone' && redactCanvasRef.current) {
        const compressedDataUrl = redactCanvasRef.current.toDataURL('image/jpeg', 0.84);
        const uploadRes = await callCommunityApi<{ ok: boolean; imageUrl: string }>(
          '/api/community/upload-score-image',
          { imageBase64: compressedDataUrl }
        );
        if (!uploadRes?.imageUrl) {
          throw new Error('ไม่สามารถอัปโหลดรูปภาพผลสอบได้');
        }
        uploadedScoreImageUrl = uploadRes.imageUrl;
      }

      const now = Date.now();
      const postId = `post_${now}_${Math.random().toString(36).slice(2, 8)}`;
      const parsedTags = tagsInput
        .split(/[\s,]+/)
        .map((t) => t.replace(/^#/, '').trim())
        .filter(Boolean)
        .slice(0, 6);

      const photoURL = getSafePhotoUrl(currentUser.photoURL);
      const payload: CommunityPostDoc = {
        id: postId,
        postType,
        lang: postLang,
        ...(parsedTags.length > 0 ? { tags: parsedTags } : {}),
        authorUid: currentUser.uid,
        authorName: getCommunityDisplayName(myProfile, currentUser),
        ...(photoURL ? { authorPhotoURL: photoURL } : {}),
        ...(myProfile?.levelLabel ? { authorLevel: myProfile.levelLabel.slice(0, 60) } : {}),
        ...(title.trim() ? { title: title.trim().slice(0, 180) } : {}),
        content: cleanContent.slice(0, 3000),
        ...(postType === 'correction' && originalSentence.trim()
          ? { originalSentence: originalSentence.trim().slice(0, 800) }
          : {}),
        ...(postType === 'milestone' && scoreLabel.trim() && scoreValue.trim()
          ? {
              scoreCard: {
                label: scoreLabel.trim().slice(0, 100),
                score: scoreValue.trim().slice(0, 100),
                ...(scoreLevel.trim() ? { level: scoreLevel.trim().slice(0, 60) } : {}),
              },
            }
          : {}),
        ...(uploadedScoreImageUrl ? { scoreImageUrl: uploadedScoreImageUrl } : {}),
        likesCount: 0,
        commentsCount: 0,
        createdAt: now,
        updatedAt: now,
      };

      await setDoc(doc(db, 'community_posts', postId), payload);
      void awardCommunityXp(currentUser, { xp: 20 });

      setTitle('');
      setContent('');
      setOriginalSentence('');
      setScoreLabel('');
      setScoreValue('');
      setScoreLevel('');
      setTagsInput('');
      setScoreImagePreview(null);
      setRedactBoxes([]);
      loadedImageRef.current = null;
      if (fileInputRef.current) fileInputRef.current.value = '';
      showToast('เผยแพร่โพสต์เรียบร้อยแล้ว (+20 XP)');
    } catch (err: any) {
      console.error('[CommunityFeed] create post error:', err);
      showToast(err?.message || 'ไม่สามารถเผยแพร่โพสต์ได้ กรุณาลองใหม่อีกครั้งครับ');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleLike = async (post: CommunityPostDoc) => {
    const alreadyLiked = Boolean(likedIds[post.id]);
    const nextLikes = Math.max(0, post.likesCount + (alreadyLiked ? -1 : 1));
    setLikedIds((prev) => ({ ...prev, [post.id]: !alreadyLiked }));
    try {
      await updateDoc(doc(db, 'community_posts', post.id), {
        likesCount: nextLikes,
        updatedAt: Date.now(),
      });
    } catch (err) {
      console.warn('[CommunityFeed] like update failed:', err);
      setLikedIds((prev) => ({ ...prev, [post.id]: alreadyLiked }));
    }
  };

  const handleDeletePost = async (postId: string) => {
    try {
      await deleteDoc(doc(db, 'community_posts', postId));
      if (expandedPostId === postId) setExpandedPostId(null);
      showToast('ลบโพสต์ของคุณเรียบร้อยแล้ว');
    } catch {
      showToast('ไม่สามารถลบโพสต์นี้ได้');
    }
  };

  const handleSubmitComment = async (post: CommunityPostDoc) => {
    const cleanText = commentText.trim();
    if (!cleanText) return;
    if (isCorrectionMode && !correctedSentence.trim()) {
      showToast('กรุณากรอกประโยคที่แก้ไขแล้วในโหมดช่วยแก้ประโยคครับ');
      return;
    }

    setPostingComment(true);
    try {
      const now = Date.now();
      const commentId = `cmt_${now}_${Math.random().toString(36).slice(2, 7)}`;
      const photoURL = getSafePhotoUrl(currentUser.photoURL);
      const commentPayload: CommunityCommentDoc = {
        id: commentId,
        authorUid: currentUser.uid,
        authorName: getCommunityDisplayName(myProfile, currentUser),
        ...(photoURL ? { authorPhotoURL: photoURL } : {}),
        isCorrection: isCorrectionMode,
        content: cleanText.slice(0, 1500),
        ...(isCorrectionMode && correctedSentence.trim()
          ? { correctedSentence: correctedSentence.trim().slice(0, 800) }
          : {}),
        ...(isCorrectionMode && explanationTh.trim()
          ? { explanationTh: explanationTh.trim().slice(0, 1200) }
          : {}),
        createdAt: now,
      };

      await setDoc(
        doc(db, 'community_posts', post.id, 'comments', commentId),
        commentPayload
      );
      await updateDoc(doc(db, 'community_posts', post.id), {
        commentsCount: (post.commentsCount || 0) + 1,
        updatedAt: Date.now(),
      });

      void awardCommunityXp(currentUser, {
        xp: isCorrectionMode ? 25 : 10,
        helpfulDelta: isCorrectionMode ? 1 : 0,
      });

      setCommentText('');
      setCorrectedSentence('');
      setExplanationTh('');
      setIsCorrectionMode(false);
      showToast(
        isCorrectionMode
          ? 'ส่งคำแนะนำแก้ประโยคให้เพื่อนแล้ว (+25 XP)'
          : 'ส่งความคิดเห็นแล้ว (+10 XP)'
      );
    } catch (err) {
      console.error('[CommunityFeed] comment failed:', err);
      showToast('ไม่สามารถส่งความคิดเห็นได้ในขณะนี้');
    } finally {
      setPostingComment(false);
    }
  };

  const handleSavePhraseToWordbook = async (
    key: string,
    phrase: string,
    meaning: string,
    lang: CommunityLang
  ) => {
    try {
      await saveWordToWordbook({
        lang: lang === 'CN' ? 'CN' : 'EN',
        word: phrase.slice(0, 140),
        meaningTh: meaning.slice(0, 220) || 'ประโยคที่ได้จากการแก้ในชุมชน Polyglot',
        source: 'manual',
        sourceLabel: 'ชุมชน Polyglot',
      });
      setSavedWordKeys((prev) => ({ ...prev, [key]: true }));
      showToast('บันทึกประโยคเข้าสมุดคำศัพท์ส่วนตัว (SRS) เรียบร้อยแล้ว');
    } catch {
      showToast('ไม่สามารถบันทึกคำศัพท์ได้');
    }
  };

  const handleSubmitReport = async () => {
    if (!reportTarget || !reportReason.trim()) return;
    setSubmittingReport(true);
    try {
      await submitCommunityReport(
        currentUser,
        reportTarget.targetType,
        reportTarget.id,
        reportReason
      );
      setReportTarget(null);
      setReportReason('');
      showToast('ส่งรายงานถึงผู้ดูแลระบบเรียบร้อยแล้ว ขอบคุณที่ช่วยดูแลชุมชนครับ');
    } catch {
      showToast('ไม่สามารถส่งรายงานได้ในขณะนี้');
    } finally {
      setSubmittingReport(false);
    }
  };

  return (
    <div className="space-y-5">
      {toast && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-800 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {toast}
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Post Composer (3 Clean Types — Voice Diary Removed) */}
      <form
        onSubmit={handleCreatePost}
        className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['discussion', 'ถามตอบ / แชร์ทริค'],
                ['milestone', 'แชร์ผลสอบ'],
                ['correction', 'ให้เพื่อนแก้ประโยค'],
              ] as Array<[ActivePostType, string]>
            ).map(([type, label]) => (
              <button
                key={type}
                type="button"
                onClick={() => setPostType(type)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                  postType === type
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            value={postLang}
            onChange={(e) => setPostLang(e.target.value as CommunityLang)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            <option value="EN">ภาษาอังกฤษ (EN)</option>
            <option value="CN">ภาษาจีน (CN)</option>
            <option value="BOTH">EN + CN</option>
          </select>
        </div>

        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="หัวข้อโพสต์สั้นๆ (ไม่บังคับ)"
          maxLength={180}
          className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />

        {postType === 'milestone' && (
          <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3.5">
            {/* Privacy Warning Banner */}
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-900">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-bold">คำเตือนความเป็นส่วนตัวก่อนอัปโหลดภาพผลสอบ</div>
                <p className="text-amber-800 leading-relaxed">
                  กรุณาปิดบังชื่อ-นามสกุล เลขประจำตัวประชาชน เลขผู้เข้าสอบ หรือข้อมูลส่วนตัวบนภาพก่อนเผยแพร่
                  (คุณสามารถลากเมาส์หรือนิ้วบนภาพด้านล่างเพื่อขีดแถบดำปิดข้อมูลส่วนตัวได้ทันทีครับ)
                </p>
              </div>
            </div>

            {/* Required Image Upload + Built-in Redaction Canvas */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-bold text-emerald-900">
                  อัปโหลดภาพผลสอบจริง / ภาพแคปหน้าจอผลสอบ <span className="text-rose-600">*บังคับ</span>
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleSelectScoreFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 whitespace-nowrap"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  {scoreImagePreview ? 'เปลี่ยนรูปภาพผลสอบ' : 'เลือกรูปภาพผลสอบ'}
                </button>
              </div>

              {scoreImagePreview ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                      <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                      ลากคลุมบนรูปภาพเพื่อขีดแถบดำปิดบังข้อมูลส่วนตัว ({redactBoxes.length} จุด)
                    </span>
                    <div className="flex items-center gap-2">
                      {redactBoxes.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => setRedactBoxes((prev) => prev.slice(0, -1))}
                            className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:text-slate-900"
                          >
                            <RotateCcw className="w-3 h-3" />
                            ย้อนกลับ
                          </button>
                          <button
                            type="button"
                            onClick={() => setRedactBoxes([])}
                            className="font-semibold text-rose-600 hover:text-rose-800"
                          >
                            ล้างแถบดำ
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setScoreImagePreview(null);
                          setRedactBoxes([]);
                          loadedImageRef.current = null;
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }}
                        className="font-semibold text-slate-500 hover:text-rose-600"
                      >
                        ลบรูป
                      </button>
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-900/5 overflow-hidden flex justify-center">
                    <canvas
                      ref={redactCanvasRef}
                      onPointerDown={handleCanvasPointerDown}
                      onPointerMove={handleCanvasPointerMove}
                      onPointerUp={handleCanvasPointerUp}
                      onPointerCancel={handleCanvasPointerUp}
                      className="max-h-80 w-auto max-w-full cursor-crosshair touch-none block"
                    />
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full rounded-xl border-2 border-dashed border-emerald-300 bg-white/80 hover:bg-white py-6 px-4 text-center space-y-1 transition-colors"
                >
                  <ImagePlus className="w-6 h-6 text-emerald-600 mx-auto" />
                  <div className="text-xs font-semibold text-emerald-900">
                    คลิกเพื่อแนบภาพผลสอบ (ใบคะแนนจริง, หน้าเว็บผลสอบทางการ หรือภาพผลสอบออนไลน์)
                  </div>
                  <div className="text-[11px] text-slate-500">
                    รองรับไฟล์ JPG, PNG, WebP (ไม่เกิน 8 MB)
                  </div>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={scoreLabel}
                onChange={(e) => setScoreLabel(e.target.value)}
                placeholder="ชื่อการสอบ เช่น IELTS / TOEIC / HSK 4"
                className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <input
                type="text"
                value={scoreValue}
                onChange={(e) => setScoreValue(e.target.value)}
                placeholder="คะแนน เช่น Band 7.5 / 850 / 265"
                className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
              <input
                type="text"
                value={scoreLevel}
                onChange={(e) => setScoreLevel(e.target.value)}
                placeholder="ระดับ เช่น CEFR B2 / ผ่านเกณฑ์"
                className="rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>
        )}

        {postType === 'correction' && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-1.5">
            <label className="text-xs font-semibold text-indigo-800">
              ประโยคภาษา{postLang === 'CN' ? 'จีน' : 'อังกฤษ'}ที่อยากให้เพื่อนช่วยตรวจแก้
            </label>
            <textarea
              value={originalSentence}
              onChange={(e) => setOriginalSentence(e.target.value)}
              rows={2}
              maxLength={800}
              placeholder={
                postLang === 'CN'
                  ? 'เช่น 我昨天去了咖啡店喝了很好喝的咖啡...'
                  : 'เช่น Yesterday I very enjoy talking with my new colleague...'
              }
              className="w-full rounded-lg border border-indigo-200 bg-white px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
        )}

        <textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          rows={3}
          maxLength={3000}
          placeholder={POST_TYPE_META[postType].shortPrompt}
          className="w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <input
            type="text"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            placeholder="แท็ก (คั่นด้วยเว้นวรรค เช่น IELTS HSK4 Speaking)"
            className="flex-1 min-w-[200px] rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={
              submitting ||
              !content.trim() ||
              (postType === 'milestone' && !scoreImagePreview)
            }
            className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            โพสต์ลงชุมชน
          </button>
        </div>
      </form>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', 'ทั้งหมด'],
              ['EN', 'ภาษาอังกฤษ'],
              ['CN', 'ภาษาจีน'],
              ['milestone', 'แชร์ผลสอบ'],
              ['correction', 'ช่วยแก้ประโยค'],
            ] as Array<[FeedFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                filter === key
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="text-xs font-medium text-slate-500 tabular-nums">
          แสดง {filteredPosts.length} โพสต์ล่าสุด
        </div>
      </div>

      {/* Feed List */}
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2 text-indigo-600" />
          กำลังโหลดฟีดชุมชน...
        </div>
      ) : filteredPosts.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-700">ยังไม่มีโพสต์ในหมวดนี้</p>
          <p className="text-xs text-slate-500">
            ลองเป็นคนแรกที่แชร์ประโยคฝึกภาษา ผลสอบ หรือเทคนิคการเรียนด้านบนได้เลยครับ
          </p>
        </div>
      ) : (
        <div className="space-y-3.5">
          {filteredPosts.map((post) => {
            const isExpanded = expandedPostId === post.id;
            const isMine = post.authorUid === currentUser.uid;
            const meta =
              POST_TYPE_META[(post.postType === 'voice_diary' ? 'discussion' : post.postType) as ActivePostType];
            return (
              <article
                key={post.id}
                className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3"
              >
                {/* Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    {post.authorPhotoURL ? (
                      <img
                        src={post.authorPhotoURL}
                        alt={post.authorName}
                        className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-700 font-bold text-sm flex items-center justify-center shrink-0">
                        {post.authorName.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-semibold text-sm text-slate-900 truncate">
                          {post.authorName}
                        </span>
                        {post.authorLevel && (
                          <span className="text-xs text-slate-500">· {post.authorLevel}</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-2">
                        <span className={`font-semibold ${meta.accent}`}>{meta.label}</span>
                        <span>· {post.lang}</span>
                        <span>· {formatRelativeTimeTh(post.createdAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {isMine ? (
                      <button
                        type="button"
                        onClick={() => handleDeletePost(post.id)}
                        title="ลบโพสต์"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setReportTarget({
                            targetType: 'post',
                            id: post.id,
                            snippet: post.title || post.content.slice(0, 80),
                          })
                        }
                        title="รายงานโพสต์หรือรูปภาพไม่เหมาะสม"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-amber-600 hover:bg-amber-50"
                      >
                        <Flag className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Title & Score Card */}
                {post.title && (
                  <h3 className="text-base font-bold text-slate-900">{post.title}</h3>
                )}

                {post.scoreCard && (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-emerald-800">
                        {post.scoreCard.label}
                      </div>
                      <div className="text-base font-bold text-emerald-950 tabular-nums">
                        {post.scoreCard.score}
                      </div>
                    </div>
                    {post.scoreCard.level && (
                      <div className="text-xs font-semibold text-emerald-700">
                        ระดับ: {post.scoreCard.level}
                      </div>
                    )}
                  </div>
                )}

                {post.scoreImageUrl && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setLightboxImageUrl(post.scoreImageUrl || null)}
                      className="block w-full text-left group"
                      title="คลิกเพื่อดูภาพขนาดเต็ม"
                    >
                      <img
                        src={post.scoreImageUrl}
                        alt="ภาพผลสอบที่แชร์ในชุมชน"
                        className="max-h-96 w-auto max-w-full mx-auto object-contain group-hover:opacity-95 transition-opacity"
                        loading="lazy"
                      />
                    </button>
                  </div>
                )}

                {post.originalSentence && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 px-4 py-3 space-y-1">
                    <span className="text-xs font-semibold text-indigo-800 block">
                      ประโยคที่ขอให้เพื่อนช่วยตรวจแก้
                    </span>
                    <p className="text-sm font-medium text-slate-900 whitespace-pre-wrap">
                      {post.originalSentence}
                    </p>
                  </div>
                )}

                <p className="text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">
                  {post.content}
                </p>

                {post.tags && post.tags.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-xs font-medium text-indigo-600">
                    {post.tags.map((tag) => (
                      <span key={tag}>#{tag}</span>
                    ))}
                  </div>
                )}

                {/* Action Row */}
                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => handleToggleLike(post)}
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg transition-colors tabular-nums ${
                      likedIds[post.id]
                        ? 'bg-rose-50 text-rose-600'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Heart
                      className={`w-4 h-4 ${likedIds[post.id] ? 'fill-rose-500 text-rose-500' : ''}`}
                    />
                    ถูกใจ ({post.likesCount})
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const opening = expandedPostId !== post.id;
                      setExpandedPostId(opening ? post.id : null);
                      if (opening) {
                        setIsCorrectionMode(post.postType === 'correction');
                        setCorrectedSentence(post.originalSentence || '');
                        setExplanationTh('');
                        setCommentText('');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-lg text-slate-600 hover:bg-slate-100 tabular-nums"
                  >
                    <MessageSquare className="w-4 h-4" />
                    {post.postType === 'correction' ? 'ช่วยแก้ประโยค / ความเห็น' : 'ความคิดเห็น'} (
                    {post.commentsCount})
                  </button>
                </div>

                {/* Expanded Comments & 100% Human-to-Human Peer Correction Drawer */}
                {isExpanded && (
                  <div className="pt-3 border-t border-slate-200 space-y-3">
                    {loadingComments ? (
                      <div className="text-xs text-slate-500 py-2">กำลังโหลดความคิดเห็น...</div>
                    ) : comments.length === 0 ? (
                      <div className="text-xs text-slate-500 py-1">
                        ยังไม่มีความคิดเห็น ลองช่วยแก้ประโยคหรือให้กำลังใจเพื่อนเป็นคนแรกครับ
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {comments.map((cmt) => {
                          const saveKey = `${post.id}_${cmt.id}`;
                          return (
                            <div
                              key={cmt.id}
                              className="rounded-xl bg-slate-50 border border-slate-200/80 p-3 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-slate-800">
                                  {cmt.authorName}
                                  {cmt.isCorrection && (
                                    <span className="ml-2 text-emerald-700 font-semibold">
                                      · แนะนำคำแก้ประโยค
                                    </span>
                                  )}
                                </span>
                                <div className="flex items-center gap-2">
                                  <span className="text-slate-400">
                                    {formatRelativeTimeTh(cmt.createdAt)}
                                  </span>
                                  {cmt.authorUid !== currentUser.uid && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setReportTarget({
                                          targetType: 'comment',
                                          id: `${post.id}_${cmt.id}`,
                                          snippet: cmt.content.slice(0, 80),
                                        })
                                      }
                                      title="รายงานความคิดเห็นนี้"
                                      className="text-slate-400 hover:text-amber-600"
                                    >
                                      <Flag className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>

                              {cmt.correctedSentence && (
                                <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 space-y-1.5">
                                  <div className="text-xs font-semibold text-emerald-800">
                                    ประโยคที่เพื่อนแนะนำให้ปรับแก้:
                                  </div>
                                  <p className="text-sm font-semibold text-emerald-950">
                                    {cmt.correctedSentence}
                                  </p>
                                  {cmt.explanationTh && (
                                    <p className="text-xs text-emerald-800">{cmt.explanationTh}</p>
                                  )}
                                  <div className="pt-1">
                                    <button
                                      type="button"
                                      disabled={Boolean(savedWordKeys[saveKey])}
                                      onClick={() =>
                                        handleSavePhraseToWordbook(
                                          saveKey,
                                          cmt.correctedSentence!,
                                          cmt.explanationTh || cmt.content,
                                          post.lang
                                        )
                                      }
                                      className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
                                    >
                                      {savedWordKeys[saveKey] ? (
                                        <>
                                          <Check className="w-3.5 h-3.5" />
                                          บันทึกเข้าสมุดคำศัพท์แล้ว
                                        </>
                                      ) : (
                                        <>
                                          <BookmarkPlus className="w-3.5 h-3.5" />
                                          เก็บเข้าสมุดคำศัพท์ส่วนตัว
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>
                              )}

                              <p className="text-xs text-slate-700 whitespace-pre-wrap">
                                {cmt.content}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Human-only Comment / Correction Form (AI Draft Button Removed) */}
                    <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isCorrectionMode}
                            onChange={(e) => setIsCorrectionMode(e.target.checked)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                          />
                          <Edit3 className="w-3.5 h-3.5 text-indigo-600" />
                          แนบคำแก้ประโยคให้เพื่อน (เพื่อนช่วยเพื่อน)
                        </label>
                      </div>

                      {isCorrectionMode && (
                        <div className="space-y-2 rounded-lg bg-emerald-50/60 border border-emerald-200 p-2.5">
                          <input
                            type="text"
                            value={correctedSentence}
                            onChange={(e) => setCorrectedSentence(e.target.value)}
                            maxLength={800}
                            placeholder="พิมพ์ประโยคที่แก้ไขให้เป็นธรรมชาติขึ้น..."
                            className="w-full rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                          />
                          <input
                            type="text"
                            value={explanationTh}
                            onChange={(e) => setExplanationTh(e.target.value)}
                            maxLength={1200}
                            placeholder="คำอธิบายสั้นๆ เป็นภาษาไทยว่าแก้ตรงไหน (ไม่บังคับ)"
                            className="w-full rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                          />
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={commentText}
                          onChange={(e) => setCommentText(e.target.value)}
                          maxLength={1500}
                          placeholder="เขียนความคิดเห็นหรือให้กำลังใจเพื่อน..."
                          className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              void handleSubmitComment(post);
                            }
                          }}
                        />
                        <button
                          type="button"
                          disabled={postingComment || !commentText.trim()}
                          onClick={() => void handleSubmitComment(post)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                        >
                          {postingComment ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          ส่ง
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Score Image Lightbox */}
      {lightboxImageUrl && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/80 flex items-center justify-center p-4"
          onClick={() => setLightboxImageUrl(null)}
        >
          <div
            className="relative max-w-4xl max-h-[90vh] bg-white rounded-2xl p-2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxImageUrl(null)}
              className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-slate-900 text-white flex items-center justify-center shadow hover:bg-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={lightboxImageUrl}
              alt="ภาพผลสอบขนาดเต็ม"
              className="max-h-[84vh] w-auto max-w-full rounded-xl object-contain"
            />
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
                รายงาน{reportTarget.targetType === 'comment' ? 'ความคิดเห็น' : 'โพสต์ / รูปภาพ'}ไม่เหมาะสม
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
              placeholder="ระบุเหตุผล เช่น ข้อมูลไม่เหมาะสม สแปม ภาพปลอมแปลง หรือมีข้อมูลส่วนตัวหลุด..."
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
