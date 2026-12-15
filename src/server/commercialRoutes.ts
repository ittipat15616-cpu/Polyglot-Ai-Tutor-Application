import crypto from "crypto";
import type { Express, Request, Response } from "express";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { requireFirebaseAuth } from "./authMiddleware";
import { isServerAdmin } from "./billingService";
import { apiGeneralLimiter, authCheckLimiter } from "./rateLimiter";

// =========================================================================
// Helper: Thailand Date Key (UTC+7) & Sensitive String Sanitization
// =========================================================================

export function getThailandDateKey(nowMs = Date.now()): string {
  const bkkMs = nowMs + 7 * 60 * 60 * 1000;
  const d = new Date(bkkMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function sanitizeTelemetryText(input: unknown, maxLen = 400): string {
  const raw = String(input ?? "").trim();
  if (!raw) return "";
  // Scrub any accidental API keys, bearer tokens, or private secrets before logging
  const scrubbed = raw
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/sk-[0-9A-Za-z\-_]{16,}/g, "[REDACTED_KEY]")
    .replace(/ya29\.[0-9A-Za-z\-_]+/g, "[REDACTED_TOKEN]");
  return scrubbed.slice(0, maxLen);
}

// =========================================================================
// Server-Side Daily Analytics Rollup (Quota-Efficient: 1 doc per day)
// =========================================================================

const ALLOWED_ANALYTICS_EVENTS = new Set([
  "visit",
  "login",
  "feature_use",
  "paywall_open",
  "payment_submit",
  "payment_success",
  "tts_edge_ok",
  "tts_fallback",
  "karaoke_ok",
  "karaoke_error",
]);

const ALLOWED_ANALYTICS_FEATURES = new Set([
  "call",
  "karaoke",
  "mocktests",
  "reading",
  "wordbook",
  "translate",
  "lessons",
  "flashcards",
  "vocab",
  "exams",
]);

// Lightweight in-memory mirror if Firestore Admin is temporarily unavailable
const memoryAnalyticsByDay = new Map<string, Record<string, number>>();
const memoryErrorLogs = new Map<string, any>();

export async function recordDailyAnalyticsIncrement(
  db: Firestore | null,
  increments: Record<string, number>,
  nowMs = Date.now()
): Promise<void> {
  const dateKey = getThailandDateKey(nowMs);
  const cleanEntries = Object.entries(increments).filter(
    ([k, v]) => typeof k === "string" && k.length > 0 && Number.isFinite(v) && v > 0
  );
  if (cleanEntries.length === 0) return;

  // Update in-memory mirror
  const existingMem = memoryAnalyticsByDay.get(dateKey) || {};
  for (const [k, v] of cleanEntries) {
    existingMem[k] = (existingMem[k] || 0) + v;
  }
  memoryAnalyticsByDay.set(dateKey, existingMem);

  if (!db) return;
  try {
    const payload: Record<string, any> = {
      dateKey,
      updatedAt: nowMs,
    };
    for (const [k, v] of cleanEntries) {
      payload[k] = FieldValue.increment(v);
    }
    await db.doc(`daily_analytics/${dateKey}`).set(payload, { merge: true });
  } catch (err: any) {
    console.warn("[Analytics] Non-fatal rollup write error:", err?.message || err);
  }
}

// =========================================================================
// Server-Side Deduplicated Error Logger
// =========================================================================

export type SystemErrorSource = "client" | "server" | "tts" | "karaoke";

export async function recordSystemErrorLog(
  db: Firestore | null,
  entry: {
    source: SystemErrorSource;
    severity?: "error" | "warn";
    message: string;
    route?: string;
    stack?: string;
    userAgent?: string;
    uid?: string;
  }
): Promise<void> {
  const now = Date.now();
  const source: SystemErrorSource = ["client", "server", "tts", "karaoke"].includes(entry.source)
    ? entry.source
    : "server";
  const severity: "error" | "warn" = entry.severity === "warn" ? "warn" : "error";
  const cleanMessage = sanitizeTelemetryText(entry.message, 320) || "Unknown error";
  const cleanRoute = sanitizeTelemetryText(entry.route || "", 120);
  const cleanStack = sanitizeTelemetryText(entry.stack || "", 600);
  const cleanUa = sanitizeTelemetryText(entry.userAgent || "", 160);

  // Normalize numeric IDs / timestamps so identical errors aggregate cleanly
  const normalizedMsg = cleanMessage.replace(/\b\d{4,}\b/g, "#").toLowerCase();
  const fingerprint = crypto
    .createHash("sha256")
    .update(`${source}|${cleanRoute}|${normalizedMsg}`)
    .digest("hex")
    .slice(0, 24);

  const memPrev = memoryErrorLogs.get(fingerprint);
  memoryErrorLogs.set(fingerprint, {
    id: fingerprint,
    source,
    severity,
    message: cleanMessage,
    route: cleanRoute,
    stack: cleanStack,
    userAgent: cleanUa,
    count: (memPrev?.count || 0) + 1,
    firstSeenAt: memPrev?.firstSeenAt || now,
    lastSeenAt: now,
    resolved: false,
  });

  if (!db) return;
  try {
    const docRef = db.doc(`system_error_logs/${fingerprint}`);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (snap.exists) {
        tx.update(docRef, {
          count: FieldValue.increment(1),
          lastSeenAt: now,
          message: cleanMessage,
          stack: cleanStack || snap.data()?.stack || "",
          userAgent: cleanUa || snap.data()?.userAgent || "",
          severity,
          resolved: false,
        });
      } else {
        tx.set(docRef, {
          id: fingerprint,
          source,
          severity,
          message: cleanMessage,
          route: cleanRoute,
          stack: cleanStack,
          userAgent: cleanUa,
          count: 1,
          firstSeenAt: now,
          lastSeenAt: now,
          resolved: false,
        });
      }
    });
  } catch (err: any) {
    console.warn("[ErrorLog] Non-fatal write error:", err?.message || err);
  }
}

// =========================================================================
// Package Label Helper for Digital Receipts
// =========================================================================

function formatPackageLabelTh(packageId?: string, creditsGranted?: number): string {
  const pid = String(packageId || "").toUpperCase();
  if (pid.includes("LIFETIME_ALL_IN_ONE")) return "แพ็กเกจตลอดชีพ All-in-One (ทุกหน้า + BYOK ไม่จำกัด)";
  if (pid.includes("LIFETIME_ALL_PAGES")) return "แพ็กเกจตลอดชีพ ปลดล็อกทุกหน้า";
  if (pid.includes("LIFETIME_BYOK")) return "แพ็กเกจตลอดชีพ BYOK ไม่จำกัด";
  if (pid.includes("STARTER")) return pid.includes("ANNUAL") ? "แพ็กเกจ Starter (รายปี)" : "แพ็กเกจ Starter (รายเดือน)";
  if (pid.includes("BASIC")) return pid.includes("ANNUAL") ? "แพ็กเกจ Basic (รายปี)" : "แพ็กเกจ Basic (รายเดือน)";
  if (pid.includes("PLUS")) return pid.includes("ANNUAL") ? "แพ็กเกจ Plus (รายปี)" : "แพ็กเกจ Plus (รายเดือน)";
  if (pid.includes("TOPUP") || (creditsGranted && creditsGranted > 0)) {
    return `เติมเครดิต AI (+${creditsGranted || 0} เครดิต)`;
  }
  return packageId ? `แพ็กเกจ ${packageId}` : "บริการ Polyglot AI";
}

// =========================================================================
// Register Commercial Readiness Routes (Items 2–4)
// =========================================================================

export function registerCommercialRoutes(app: Express, db: Firestore | null): void {
  // -----------------------------------------------------------------------
  // 1. PDPA Instant Account & Personal Data Deletion (DELETE /api/account/me)
  // -----------------------------------------------------------------------
  app.delete("/api/account/me", requireFirebaseAuth, authCheckLimiter, async (req: Request, res: Response) => {
    try {
      const authUser = (req as any).authUser;
      const confirmText = typeof req.body?.confirmText === "string" ? req.body.confirmText.trim() : "";
      if (confirmText !== "ลบบัญชีของฉัน") {
        return res.status(400).json({
          error: 'กรุณาพิมพ์คำยืนยัน "ลบบัญชีของฉัน" ให้ตรงกันก่อนดำเนินการ',
        });
      }

      if (!db) {
        return res.status(503).json({
          error: "ไม่สามารถเชื่อมต่อฐานข้อมูลเพื่อลบข้อมูลได้ในขณะนี้ กรุณาลองใหม่ภายหลัง",
        });
      }

      const uid = authUser.uid;
      const anonTag = `deleted_${crypto.createHash("sha256").update(uid).digest("hex").slice(0, 12)}`;
      let anonymizedSlipsCount = 0;

      // 1a. Anonymize payment ledger slips (retain transRef/amount/fileHash for accounting & anti-replay)
      try {
        const slipsSnap = await db.collection("verified_slips").where("userId", "==", uid).get();
        if (!slipsSnap.empty) {
          const batch = db.batch();
          slipsSnap.docs.forEach((docSnap) => {
            batch.update(docSnap.ref, {
              userId: anonTag,
              userEmail: "[deleted-user]",
              userName: "[deleted-user]",
              anonymizedAt: Date.now(),
            });
            anonymizedSlipsCount += 1;
          });
          await batch.commit();
        }
      } catch (slipErr: any) {
        console.warn("[PDPA Delete] Slip anonymization warning:", slipErr?.message || slipErr);
      }

      // 1b. Anonymize any community reports submitted by this user
      try {
        const reportsSnap = await db.collection("karaoke_reports").where("reporterUid", "==", uid).get();
        if (!reportsSnap.empty) {
          const batch = db.batch();
          reportsSnap.docs.forEach((docSnap) => {
            batch.update(docSnap.ref, {
              reporterUid: anonTag,
              reporterEmail: "[deleted-user]",
            });
          });
          await batch.commit();
        }
      } catch (repErr: any) {
        console.warn("[PDPA Delete] Report anonymization warning:", repErr?.message || repErr);
      }

      // 1c. Delete user top-level documents
      const topDocs = [
        db.doc(`user_progress/${uid}`),
        db.doc(`user_subscriptions/${uid}`),
        db.doc(`user_byok_usage/${uid}`),
      ];
      await Promise.all(topDocs.map((ref) => ref.delete().catch(() => {})));

      // 1d. Recursively delete users/{uid} and all nested subcollections (chats, wordbook, BYOK secret, karaoke overrides, etc.)
      if (typeof (db as any).recursiveDelete === "function") {
        await (db as any).recursiveDelete(db.doc(`users/${uid}`));
      } else {
        // Safe manual fallback if recursiveDelete is unavailable
        const userRef = db.doc(`users/${uid}`);
        const subcols = await userRef.listCollections();
        for (const subcol of subcols) {
          const snap = await subcol.limit(500).get();
          if (!snap.empty) {
            const batch = db.batch();
            snap.docs.forEach((d) => batch.delete(d.ref));
            await batch.commit();
          }
        }
        await userRef.delete().catch(() => {});
      }

      console.log(`[PDPA Delete] Purged personal data for uid=${anonTag} (anonymizedSlips=${anonymizedSlipsCount})`);
      return res.json({
        ok: true,
        anonymizedSlipsCount,
        message: "ลบข้อมูลส่วนตัวออกจากฐานข้อมูลเรียบร้อยแล้ว",
      });
    } catch (err: any) {
      console.error("[API DELETE /api/account/me] Error:", err?.message || err);
      await recordSystemErrorLog(db, {
        source: "server",
        message: `Account deletion error: ${err?.message || err}`,
        route: "/api/account/me",
      });
      return res.status(500).json({
        error: "เกิดข้อผิดพลาดระหว่างลบข้อมูลส่วนตัว กรุณาลองใหม่อีกครั้งหรือติดต่อผู้ดูแลระบบ",
      });
    }
  });

  // -----------------------------------------------------------------------
  // 2. Digital Payment Receipts for Signed-In Owner (GET /api/billing/receipts)
  // -----------------------------------------------------------------------
  app.get("/api/billing/receipts", requireFirebaseAuth, async (req: Request, res: Response) => {
    try {
      const authUser = (req as any).authUser;
      if (!db) {
        return res.json({ receipts: [] });
      }

      const snap = await db
        .collection("verified_slips")
        .where("userId", "==", authUser.uid)
        .limit(50)
        .get();

      const receipts = snap.docs
        .map((d) => {
          const data = d.data() || {};
          const verifiedAt = typeof data.verifiedAt === "number" ? data.verifiedAt : 0;
          const amount = typeof data.amount === "number" ? data.amount : 0;
          const packageId = typeof data.packageId === "string" ? data.packageId : "";
          const creditsGranted = typeof data.creditsGranted === "number" ? data.creditsGranted : 0;
          const transRef = typeof data.transRef === "string" ? data.transRef : d.id;
          return {
            receiptNo: `PLG-${String(verifiedAt || Date.now()).slice(-8)}-${transRef.slice(0, 6).toUpperCase()}`,
            transRef,
            extractedRef: typeof data.extractedRef === "string" ? data.extractedRef : "",
            amount,
            packageId,
            packageLabel: formatPackageLabelTh(packageId, creditsGranted),
            creditsGranted,
            verifiedAt,
            userName: typeof data.userName === "string" ? data.userName : authUser.name || "",
            userEmail: typeof data.userEmail === "string" ? data.userEmail : authUser.email || "",
          };
        })
        .sort((a, b) => b.verifiedAt - a.verifiedAt);

      return res.json({ receipts });
    } catch (err: any) {
      console.error("[API GET /api/billing/receipts] Error:", err?.message || err);
      return res.status(500).json({ error: "ไม่สามารถโหลดประวัติใบเสร็จได้ในขณะนี้" });
    }
  });

  // -----------------------------------------------------------------------
  // 3. Karaoke Community Report / Takedown Submission (POST /api/karaoke/report)
  // -----------------------------------------------------------------------
  app.post("/api/karaoke/report", requireFirebaseAuth, authCheckLimiter, async (req: Request, res: Response) => {
    try {
      const authUser = (req as any).authUser;
      const { songKey, songTitle, artist, reason, details } = req.body || {};

      const cleanKey = typeof songKey === "string" ? songKey.trim() : "";
      if (!cleanKey || cleanKey.length > 128 || !/^[a-zA-Z0-9_\-]+$/.test(cleanKey)) {
        return res.status(400).json({ error: "รหัสเพลงไม่ถูกต้อง" });
      }

      const validReasons = new Set(["copyright", "inappropriate", "sync_error", "other"]);
      const cleanReason = typeof reason === "string" && validReasons.has(reason) ? reason : "other";
      const cleanTitle = sanitizeTelemetryText(songTitle || cleanKey, 200);
      const cleanArtist = sanitizeTelemetryText(artist || "", 160);
      const cleanDetails = sanitizeTelemetryText(details || "", 500);

      if (!db) {
        return res.status(503).json({ error: "ระบบฐานข้อมูลไม่พร้อมใช้งานชั่วคราว" });
      }

      // Prevent duplicate open report by same user for the same song
      const dupSnap = await db
        .collection("karaoke_reports")
        .where("songKey", "==", cleanKey)
        .where("reporterUid", "==", authUser.uid)
        .limit(5)
        .get();
      const hasOpenDup = dupSnap.docs.some((d) => d.data()?.status === "open");
      if (hasOpenDup) {
        return res.status(409).json({
          error: "คุณได้ส่งรายงานสำหรับเพลงนี้ไปแล้ว ระบบอยู่ระหว่างการตรวจสอบครับ",
        });
      }

      const reportId = `rep_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
      await db.doc(`karaoke_reports/${reportId}`).set({
        id: reportId,
        songKey: cleanKey,
        songTitle: cleanTitle,
        artist: cleanArtist,
        reason: cleanReason,
        details: cleanDetails,
        reporterUid: authUser.uid,
        reporterEmail: authUser.email || "",
        status: "open",
        createdAt: Date.now(),
      });

      return res.json({
        ok: true,
        reportId,
        message: "ได้รับคำร้องรายงานเพลงเรียบร้อยแล้ว ทีมงานจะตรวจสอบโดยเร็วที่สุดครับ",
      });
    } catch (err: any) {
      console.error("[API POST /api/karaoke/report] Error:", err?.message || err);
      await recordSystemErrorLog(db, {
        source: "karaoke",
        message: `Karaoke report submission failed: ${err?.message || err}`,
        route: "/api/karaoke/report",
      });
      return res.status(500).json({ error: "ไม่สามารถส่งรายงานได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง" });
    }
  });

  // -----------------------------------------------------------------------
  // 4. Lightweight Funnel Analytics Event Ingestion (POST /api/analytics/event)
  // -----------------------------------------------------------------------
  app.post("/api/analytics/event", apiGeneralLimiter, async (req: Request, res: Response) => {
    try {
      const { event, feature } = req.body || {};
      if (typeof event !== "string" || !ALLOWED_ANALYTICS_EVENTS.has(event)) {
        return res.status(400).json({ error: "Invalid event" });
      }

      const increments: Record<string, number> = {};
      if (event === "visit") increments.visits = 1;
      else if (event === "login") increments.signups_or_logins = 1;
      else if (event === "feature_use") {
        increments.feature_active = 1;
        if (typeof feature === "string" && ALLOWED_ANALYTICS_FEATURES.has(feature)) {
          increments[`feat_${feature}`] = 1;
        }
      } else if (event === "paywall_open") increments.paywall_opened = 1;
      else if (event === "payment_submit") increments.payment_submitted = 1;
      else if (event === "payment_success") increments.payment_succeeded = 1;
      else if (event === "tts_edge_ok") increments.tts_edge_success = 1;
      else if (event === "tts_fallback") increments.tts_fallback_used = 1;
      else if (event === "karaoke_ok") increments.karaoke_ok = 1;
      else if (event === "karaoke_error") increments.karaoke_error = 1;

      await recordDailyAnalyticsIncrement(db, increments);
      return res.json({ ok: true });
    } catch {
      return res.status(200).json({ ok: false });
    }
  });

  // -----------------------------------------------------------------------
  // 5. Client Error Telemetry Ingestion (POST /api/telemetry/client-error)
  // -----------------------------------------------------------------------
  app.post("/api/telemetry/client-error", authCheckLimiter, async (req: Request, res: Response) => {
    try {
      const { source, severity, message, route, stack } = req.body || {};
      if (typeof message !== "string" || !message.trim()) {
        return res.status(400).json({ error: "Missing message" });
      }

      const validSource: SystemErrorSource =
        source === "tts" || source === "karaoke" || source === "client" ? source : "client";

      await recordSystemErrorLog(db, {
        source: validSource,
        severity: severity === "warn" ? "warn" : "error",
        message,
        route: typeof route === "string" ? route : "",
        stack: typeof stack === "string" ? stack : "",
        userAgent: String(req.headers["user-agent"] || ""),
      });

      return res.json({ ok: true });
    } catch {
      return res.status(200).json({ ok: false });
    }
  });

  // -----------------------------------------------------------------------
  // 6. Admin Analytics Funnel & Service Health (GET /api/admin/analytics)
  // -----------------------------------------------------------------------
  app.get("/api/admin/analytics", requireFirebaseAuth, authCheckLimiter, async (req: Request, res: Response) => {
    try {
      const authUser = (req as any).authUser;
      if (!isServerAdmin(authUser)) {
        return res.status(403).json({ error: "ไม่มีสิทธิ์เข้าถึงข้อมูลสถิติผู้ดูแลระบบ" });
      }

      const rawDays = Number(req.query.days);
      const days = rawDays === 30 ? 30 : 7;

      const dateKeys: string[] = [];
      const now = Date.now();
      for (let i = days - 1; i >= 0; i--) {
        dateKeys.push(getThailandDateKey(now - i * 24 * 60 * 60 * 1000));
      }

      const dailySeries: Array<Record<string, any>> = [];
      const totals: Record<string, number> = {
        visits: 0,
        signups_or_logins: 0,
        feature_active: 0,
        paywall_opened: 0,
        payment_submitted: 0,
        payment_succeeded: 0,
        tts_edge_success: 0,
        tts_fallback_used: 0,
        karaoke_ok: 0,
        karaoke_error: 0,
      };
      const featureCounts: Record<string, number> = {};

      let docsByKey = new Map<string, Record<string, any>>();
      if (db) {
        const refs = dateKeys.map((dk) => db.doc(`daily_analytics/${dk}`));
        const snaps = await db.getAll(...refs);
        snaps.forEach((snap, idx) => {
          if (snap.exists) {
            docsByKey.set(dateKeys[idx], snap.data() || {});
          }
        });
      }

      for (const dk of dateKeys) {
        const data = docsByKey.get(dk) || memoryAnalyticsByDay.get(dk) || {};
        const dayRow: Record<string, any> = {
          dateKey: dk,
          label: dk.slice(5), // MM-DD
          visits: Number(data.visits || 0),
          signups_or_logins: Number(data.signups_or_logins || 0),
          feature_active: Number(data.feature_active || 0),
          paywall_opened: Number(data.paywall_opened || 0),
          payment_submitted: Number(data.payment_submitted || 0),
          payment_succeeded: Number(data.payment_succeeded || 0),
          tts_edge_success: Number(data.tts_edge_success || 0),
          tts_fallback_used: Number(data.tts_fallback_used || 0),
          karaoke_ok: Number(data.karaoke_ok || 0),
          karaoke_error: Number(data.karaoke_error || 0),
        };
        dailySeries.push(dayRow);

        for (const k of Object.keys(totals)) {
          totals[k] += Number(dayRow[k] || 0);
        }
        for (const feat of ALLOWED_ANALYTICS_FEATURES) {
          const val = Number(data[`feat_${feat}`] || 0);
          if (val > 0) {
            featureCounts[feat] = (featureCounts[feat] || 0) + val;
          }
        }
      }

      const ttsTotal = totals.tts_edge_success + totals.tts_fallback_used;
      const ttsPrimaryHealthPct =
        ttsTotal > 0 ? Math.round((totals.tts_edge_success / ttsTotal) * 1000) / 10 : 100;

      const karaokeTotal = totals.karaoke_ok + totals.karaoke_error;
      const karaokeHealthPct =
        karaokeTotal > 0 ? Math.round((totals.karaoke_ok / karaokeTotal) * 1000) / 10 : 100;

      return res.json({
        days,
        totals,
        dailySeries,
        featureCounts,
        serviceHealth: {
          ttsPrimaryHealthPct,
          ttsTotal,
          ttsFallbackUsed: totals.tts_fallback_used,
          karaokeHealthPct,
          karaokeTotal,
          karaokeErrors: totals.karaoke_error,
        },
      });
    } catch (err: any) {
      console.error("[API GET /api/admin/analytics] Error:", err?.message || err);
      return res.status(500).json({ error: "ไม่สามารถโหลดข้อมูล Analytics ได้ในขณะนี้" });
    }
  });

  // -----------------------------------------------------------------------
  // 7. Admin System Error Logs (GET /api/admin/errors + resolve)
  // -----------------------------------------------------------------------
  app.get("/api/admin/errors", requireFirebaseAuth, authCheckLimiter, async (req: Request, res: Response) => {
    try {
      const authUser = (req as any).authUser;
      if (!isServerAdmin(authUser)) {
        return res.status(403).json({ error: "ไม่มีสิทธิ์เข้าถึงบันทึกข้อผิดพลาดระบบ" });
      }

      let errors: any[] = [];
      if (db) {
        const snap = await db
          .collection("system_error_logs")
          .orderBy("lastSeenAt", "desc")
          .limit(60)
          .get();
        errors = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
      } else {
        errors = Array.from(memoryErrorLogs.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
      }

      const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
      const summary = {
        openErrors: errors.filter((e) => !e.resolved).length,
        errors24h: errors.filter((e) => Number(e.lastSeenAt || 0) >= dayAgo).length,
        ttsIssues: errors.filter((e) => !e.resolved && e.source === "tts").length,
        karaokeIssues: errors.filter((e) => !e.resolved && e.source === "karaoke").length,
      };

      return res.json({ errors, summary });
    } catch (err: any) {
      console.error("[API GET /api/admin/errors] Error:", err?.message || err);
      return res.status(500).json({ error: "ไม่สามารถโหลดบันทึก Error ได้ในขณะนี้" });
    }
  });

  app.post(
    "/api/admin/errors/:id/resolve",
    requireFirebaseAuth,
    authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        if (!isServerAdmin(authUser)) {
          return res.status(403).json({ error: "ไม่มีสิทธิ์จัดการรายการ Error" });
        }

        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_\-]{4,64}$/.test(id)) {
          return res.status(400).json({ error: "รหัสรายการไม่ถูกต้อง" });
        }

        const resolved = req.body?.resolved !== false;
        if (db) {
          await db.doc(`system_error_logs/${id}`).set(
            {
              resolved,
              resolvedAt: resolved ? Date.now() : null,
              resolvedBy: authUser.email || authUser.uid,
            },
            { merge: true }
          );
        }
        const mem = memoryErrorLogs.get(id);
        if (mem) mem.resolved = resolved;

        return res.json({ ok: true, id, resolved });
      } catch (err: any) {
        console.error("[API POST /api/admin/errors/:id/resolve] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถอัปเดตสถานะ Error ได้" });
      }
    }
  );

  // -----------------------------------------------------------------------
  // 8. Admin Karaoke Community Reports Moderation (GET & Resolve/Takedown)
  // -----------------------------------------------------------------------
  app.get(
    "/api/admin/karaoke-reports",
    requireFirebaseAuth,
    authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        if (!isServerAdmin(authUser)) {
          return res.status(403).json({ error: "ไม่มีสิทธิ์เข้าถึงคิวรายงานเพลงชุมชน" });
        }
        if (!db) {
          return res.json({ reports: [] });
        }

        const snap = await db
          .collection("karaoke_reports")
          .orderBy("createdAt", "desc")
          .limit(60)
          .get();
        const reports = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));
        return res.json({ reports });
      } catch (err: any) {
        console.error("[API GET /api/admin/karaoke-reports] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถโหลดรายการรายงานเพลงชุมชนได้" });
      }
    }
  );

  app.post(
    "/api/admin/karaoke-reports/:id/resolve",
    requireFirebaseAuth,
    authCheckLimiter,
    async (req: Request, res: Response) => {
      try {
        const authUser = (req as any).authUser;
        if (!isServerAdmin(authUser)) {
          return res.status(403).json({ error: "ไม่มีสิทธิ์จัดการรายงานเพลงชุมชน" });
        }
        if (!db) {
          return res.status(503).json({ error: "ฐานข้อมูลไม่พร้อมใช้งาน" });
        }

        const id = String(req.params.id || "").trim();
        if (!id || !/^[a-zA-Z0-9_\-]{4,80}$/.test(id)) {
          return res.status(400).json({ error: "รหัสคำร้องไม่ถูกต้อง" });
        }

        const action = req.body?.action === "remove_from_community" ? "remove_from_community" : "dismiss";
        const adminNote = sanitizeTelemetryText(req.body?.adminNote || "", 300);

        const reportRef = db.doc(`karaoke_reports/${id}`);
        const reportSnap = await reportRef.get();
        if (!reportSnap.exists) {
          return res.status(404).json({ error: "ไม่พบคำร้องรายงานนี้" });
        }

        const reportData = reportSnap.data() || {};
        const songKey = typeof reportData.songKey === "string" ? reportData.songKey : "";

        if (action === "remove_from_community" && songKey) {
          // Remove from public community catalog and unpublish cached song document
          await db.doc(`karaoke_community_index/${songKey}`).delete().catch(() => {});
          const songDocRef = db.doc(`karaoke_songs/${songKey}`);
          const songDocSnap = await songDocRef.get();
          if (songDocSnap.exists) {
            await songDocRef.update({
              isPublishedToCommunity: false,
              removedFromCommunityAt: Date.now(),
              removedByAdminEmail: authUser.email || authUser.uid,
            });
          }
        }

        const newStatus = action === "remove_from_community" ? "removed" : "dismissed";
        await reportRef.update({
          status: newStatus,
          adminNote,
          resolvedAt: Date.now(),
          resolvedBy: authUser.email || authUser.uid,
        });

        return res.json({
          ok: true,
          id,
          status: newStatus,
          message:
            action === "remove_from_community"
              ? "นำเพลงออกจากคลังชุมชนและปิดคำร้องเรียบร้อยแล้ว"
              : "ปิดคำร้องรายงานเรียบร้อยแล้ว",
        });
      } catch (err: any) {
        console.error("[API POST /api/admin/karaoke-reports/:id/resolve] Error:", err?.message || err);
        return res.status(500).json({ error: "ไม่สามารถดำเนินการจัดการคำร้องได้" });
      }
    }
  );
}
