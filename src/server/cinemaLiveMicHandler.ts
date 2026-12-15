import { GoogleGenAI, LiveServerMessage, Modality, Type } from "@google/genai";
import type { WebSocket } from "ws";
import type { IncomingMessage } from "http";
import type { ServerByokLivePolicy } from "./billingService";
import { hasServerFullPageAccess } from "./billingService";
import { getKaraokeLanguageMeta, normalizeKaraokeLanguage } from "../utils/karaokeUtils";

export interface CinemaLiveMicDeps {
  db: any;
  verifyFirebaseIdToken: (
    idToken: string
  ) => Promise<{ uid: string; email?: string; emailVerified: boolean; name?: string } | null>;
  createLiveClientFromKey: (apiKey: string, apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getServerLiveGeminiClient: (apiVersion?: "v1beta" | "v1alpha") => GoogleGenAI;
  getServerGeminiClient: (apiVersion?: "v1beta" | "v1") => GoogleGenAI;
  getOrInitializeUserSubscription: (db: any, user: any) => Promise<any>;
  getServerByokLiveRates: (
    tier: any,
    isRegularAdmin?: boolean,
    lifetimeByokUnlimited?: boolean
  ) => ServerByokLivePolicy;
  deductServerCreditsAtomic: (db: any, user: any, cost: number) => Promise<any>;
  refundServerCreditsAtomic: (
    db: any,
    uid: string,
    fromDaily: number,
    fromPurchased: number
  ) => Promise<any>;
  isInvalidKeyError: (err: any) => boolean;
  isQuotaOrRateLimitError: (err: any) => boolean;
  isModelNotFoundOrUnsupportedError: (err: any) => boolean;
  livePrimaryModel: string;
}

const LIVE_TRANSCRIBE_MODEL = "gemini-3.5-transcribe-live";
const SILENCE_AUTO_STOP_MS = 60_000;

function sendJson(ws: WebSocket, payload: Record<string, any>) {
  if (ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {}
  }
}

export async function handleCinemaLiveMicConnection(
  clientWs: WebSocket,
  _req: IncomingMessage,
  deps: CinemaLiveMicDeps
) {
  let liveSession: any = null;
  let billingTimer: NodeJS.Timeout | null = null;
  let silenceTimer: NodeJS.Timeout | null = null;
  let closed = false;
  let lastSpeechAt = Date.now();
  let utteranceBuffer = "";
  let lineCounter = 0;

  let activeUser: { uid: string; email?: string; emailVerified?: boolean } | null = null;
  let activeLang = "en";
  let activeByokKey: string | null = null;
  let isUnlimited = false;
  let billingIntervalSec = 30;
  let creditCostPerInterval = 1;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (billingTimer) {
      clearInterval(billingTimer);
      billingTimer = null;
    }
    if (silenceTimer) {
      clearInterval(silenceTimer);
      silenceTimer = null;
    }
    if (liveSession) {
      try {
        liveSession.close?.();
      } catch {}
      liveSession = null;
    }
  };

  async function translateFinalUtterance(text: string, lineId: string) {
    const clean = text.trim();
    if (!clean) return;
    try {
      const ai = activeByokKey
        ? new GoogleGenAI({ apiKey: activeByokKey })
        : deps.getServerGeminiClient("v1beta");
      const langMeta = getKaraokeLanguageMeta(activeLang);
      const res = await ai.models.generateContent({
        model: "gemini-3.5-flash-lite",
        contents: `Translate this spoken movie/video line (${langMeta.labelEn}) into natural Thai and give its reading/pronunciation (${langMeta.readingInstructionEn}). Return strict JSON.
Line: "${clean}"`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              rd: { type: Type.STRING },
              th: { type: Type.STRING },
            },
            required: ["rd", "th"],
          },
        },
      });
      const parsed = JSON.parse(String(res.text || "{}").replace(/^```json|```$/g, "").trim());
      sendJson(clientWs, {
        type: "translation",
        lineId,
        reading: String(parsed.rd || ""),
        thaiTranslation: String(parsed.th || ""),
      });
    } catch {
      // Keep original live caption even if quick translation fails
    }
  }

  clientWs.on("close", cleanup);
  clientWs.on("error", cleanup);

  clientWs.on("message", async (rawData) => {
    if (closed) return;
    try {
      const msg = JSON.parse(String(rawData));

      if (msg.type === "start") {
        const idToken = typeof msg.idToken === "string" ? msg.idToken.trim() : "";
        const verified = await deps.verifyFirebaseIdToken(idToken);
        if (!verified) {
          sendJson(clientWs, {
            type: "error",
            code: "auth_required",
            message: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนเริ่มโหมดฟังเสียงสดผ่านไมค์ครับ",
          });
          clientWs.close();
          return;
        }

        const subCtx = await deps.getOrInitializeUserSubscription(deps.db, verified);
        const sub = subCtx.subscription;
        if (!hasServerFullPageAccess(sub, verified)) {
          sendJson(clientWs, {
            type: "error",
            code: "feature_locked",
            message: "โหมดฟังเสียงสดโรงหนังภาษาเปิดให้เฉพาะสมาชิกแพ็กเกจเริ่มต้นขึ้นไปครับ",
          });
          clientWs.close();
          return;
        }

        activeUser = verified;
        activeLang = normalizeKaraokeLanguage(String(msg.language || "en"), "en");
        const suppliedByok = typeof msg.byokKey === "string" ? msg.byokKey.trim() : "";
        activeByokKey = suppliedByok.length > 15 ? suppliedByok : null;

        if (activeByokKey) {
          const isRegularAdmin = Boolean(subCtx.role?.isAdmin && !subCtx.role?.isSuperAdmin);
          const rates = deps.getServerByokLiveRates(
            sub.tier,
            isRegularAdmin,
            Boolean(sub.lifetimeByokUnlimited)
          );
          if (rates.isUnlimited || rates.callIntervalSec === 0) {
            isUnlimited = true;
            billingIntervalSec = 0;
            creditCostPerInterval = 0;
          } else {
            isUnlimited = false;
            billingIntervalSec = Math.max(30, rates.callIntervalSec);
            creditCostPerInterval = 1;
          }
        } else {
          isUnlimited = false;
          billingIntervalSec = 30;
          creditCostPerInterval = 1;
        }

        // Initial atomic credit deduction if not unlimited
        if (!isUnlimited && creditCostPerInterval > 0) {
          const deduct = await deps.deductServerCreditsAtomic(
            deps.db,
            verified,
            creditCostPerInterval
          );
          if (!deduct?.ok) {
            sendJson(clientWs, {
              type: "error",
              code: "insufficient_credits",
              message: "เครดิตไม่เพียงพอสำหรับโหมดฟังเสียงสดผ่านไมค์ (1 เครดิต/30 วินาที หรือเชื่อม BYOK) ครับ",
            });
            clientWs.close();
            return;
          }
          sendJson(clientWs, {
            type: "billing",
            subscription: deduct.subscription,
            rateLabel: activeByokKey
              ? `BYOK (${Math.round(billingIntervalSec / 60)} นาที / 1 เครดิต)`
              : "1 เครดิต / 30 วินาที",
          });
        } else {
          sendJson(clientWs, {
            type: "billing",
            isUnlimited: true,
            rateLabel: "BYOK ฟรีไม่อั้น",
          });
        }

        // Connect to Gemini Live Transcribe API (v1beta)
        const liveAi = activeByokKey
          ? deps.createLiveClientFromKey(activeByokKey, "v1beta")
          : deps.getServerLiveGeminiClient("v1beta");

        const modelsToTry = [LIVE_TRANSCRIBE_MODEL, deps.livePrimaryModel];
        let connectedModel = "";
        let lastErr: any = null;

        for (const modelName of modelsToTry) {
          try {
            liveSession = await liveAi.live.connect({
              model: modelName,
              config: {
                responseModalities: [Modality.TEXT],
                inputAudioTranscription: {},
                systemInstruction: {
                  parts: [
                    {
                      text: `You are a silent real-time speech transcription listener for ${getKaraokeLanguageMeta(activeLang).labelEn}. Never chat or answer questions; only listen so inputAudioTranscription captures the exact spoken words cleanly.`,
                    },
                  ],
                },
              },
              callbacks: {
                onopen: () => {
                  sendJson(clientWs, {
                    type: "ready",
                    model: modelName,
                    isUnlimited,
                    billingIntervalSec,
                  });
                },
                onmessage: (liveMsg: LiveServerMessage) => {
                  const sc = liveMsg?.serverContent as any;
                  const inputTrans = sc?.inputTranscription?.text;
                  if (typeof inputTrans === "string" && inputTrans.trim()) {
                    lastSpeechAt = Date.now();
                    utteranceBuffer = `${utteranceBuffer} ${inputTrans}`.replace(/\s+/g, " ").trim();
                    sendJson(clientWs, {
                      type: "interim",
                      text: utteranceBuffer,
                    });

                    // Flush finalized sentence when punctuation or length threshold reached
                    if (/[.!?。！？]$/.test(utteranceBuffer) || utteranceBuffer.length >= 95) {
                      const finalized = utteranceBuffer;
                      utteranceBuffer = "";
                      const lineId = `live_${++lineCounter}_${Date.now()}`;
                      sendJson(clientWs, {
                        type: "final",
                        lineId,
                        text: finalized,
                        timestampMs: Date.now(),
                      });
                      void translateFinalUtterance(finalized, lineId);
                    }
                  }

                  if (sc?.turnComplete && utteranceBuffer.trim()) {
                    const finalized = utteranceBuffer.trim();
                    utteranceBuffer = "";
                    const lineId = `live_${++lineCounter}_${Date.now()}`;
                    sendJson(clientWs, {
                      type: "final",
                      lineId,
                      text: finalized,
                      timestampMs: Date.now(),
                    });
                    void translateFinalUtterance(finalized, lineId);
                  }
                },
                onerror: (err: any) => {
                  console.error("[Cinema Live Mic] Gemini WS error:", err);
                  sendJson(clientWs, {
                    type: "error",
                    message: "การเชื่อมต่อระบบถอดเสียงสดขัดข้องชั่วคราว กรุณาลองเริ่มใหม่อีกครั้งครับ",
                  });
                  cleanup();
                },
                onclose: () => {
                  if (!closed) {
                    sendJson(clientWs, { type: "stopped", reason: "upstream_closed" });
                    cleanup();
                  }
                },
              },
            });
            connectedModel = modelName;
            break;
          } catch (err: any) {
            lastErr = err;
            if (deps.isInvalidKeyError(err) || !deps.isModelNotFoundOrUnsupportedError(err)) {
              break;
            }
          }
        }

        if (!liveSession || !connectedModel) {
          sendJson(clientWs, {
            type: "error",
            message: deps.isInvalidKeyError(lastErr)
              ? "API Key (BYOK) ไม่ถูกต้อง กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK ครับ"
              : "ไม่สามารถเชื่อมต่อโมเดลถอดเสียงสดได้ในขณะนี้ กรุณาลองใหม่อีกครั้งครับ",
          });
          cleanup();
          clientWs.close();
          return;
        }

        lastSpeechAt = Date.now();

        // Silence auto-stop watchdog (60s) to protect user credits
        silenceTimer = setInterval(() => {
          if (closed) return;
          if (Date.now() - lastSpeechAt >= SILENCE_AUTO_STOP_MS) {
            if (utteranceBuffer.trim()) {
              const finalized = utteranceBuffer.trim();
              utteranceBuffer = "";
              const lineId = `live_${++lineCounter}_${Date.now()}`;
              sendJson(clientWs, { type: "final", lineId, text: finalized, timestampMs: Date.now() });
              void translateFinalUtterance(finalized, lineId);
            }
            sendJson(clientWs, {
              type: "stopped",
              reason: "silence_timeout",
              message: "หยุดฟังเสียงอัตโนมัติเนื่องจากไม่มีเสียงพูดเกิน 60 วินาที (ช่วยประหยัดเครดิตครับ)",
            });
            cleanup();
            clientWs.close();
          }
        }, 5000);

        // Periodic billing interval if metered
        if (!isUnlimited && billingIntervalSec > 0 && creditCostPerInterval > 0) {
          billingTimer = setInterval(async () => {
            if (closed || !activeUser) return;
            const deduct = await deps.deductServerCreditsAtomic(
              deps.db,
              activeUser,
              creditCostPerInterval
            );
            if (!deduct?.ok) {
              sendJson(clientWs, {
                type: "stopped",
                reason: "insufficient_credits",
                message: "เครดิตหมดแล้ว ระบบหยุดฟังเสียงสดอัตโนมัติครับ",
              });
              cleanup();
              clientWs.close();
              return;
            }
            sendJson(clientWs, {
              type: "billing",
              subscription: deduct.subscription,
            });
          }, billingIntervalSec * 1000);
        }
        return;
      }

      if (msg.type === "audio" && liveSession && typeof msg.data === "string") {
        // Optional speech energy hint resets silence timer when browser detects voice activity
        if (msg.hasVoice) {
          lastSpeechAt = Date.now();
        }
        liveSession.sendRealtimeInput({
          audio: {
            data: msg.data,
            mimeType: "audio/pcm;rate=16000",
          },
        });
        return;
      }

      if (msg.type === "stop") {
        if (utteranceBuffer.trim()) {
          const finalized = utteranceBuffer.trim();
          utteranceBuffer = "";
          const lineId = `live_${++lineCounter}_${Date.now()}`;
          sendJson(clientWs, { type: "final", lineId, text: finalized, timestampMs: Date.now() });
          await translateFinalUtterance(finalized, lineId);
        }
        sendJson(clientWs, { type: "stopped", reason: "user_stopped" });
        cleanup();
        clientWs.close();
      }
    } catch (err) {
      console.error("[Cinema Live Mic] Message error:", err);
    }
  });
}
