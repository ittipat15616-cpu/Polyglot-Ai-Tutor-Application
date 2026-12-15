import { createHash } from "crypto";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

/**
 * Smart, non-redundant model profiles tuned for reliability and RPM preservation:
 * - All BYOK profiles start with high-RPD Flash Lite models (3.5-flash-lite -> 3.1-flash-lite, 500 RPD each)
 *   before falling back to 3.8-flash / 3.6-flash / 4-hydrogen so Free-Tier users get sub-second latency
 *   and avoid hitting 20-RPD Hydrogen caps or 10s+ Flash thinking queues.
 *
 * Strictly NEVER calls 0/0/0 Pro/Paid models or dead 404 aliases on customer BYOK keys.
 */
export type ByokModelProfile = "hydrogen" | "flash38" | "flash36" | "flash_lite";

export const BYOK_MODEL_CHAINS: Record<ByokModelProfile, readonly string[]> = {
  hydrogen: [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-4-hydrogen",
  ],
  flash38: [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-4-hydrogen",
  ],
  flash36: [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-4-hydrogen",
  ],
  flash_lite: [
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-4-hydrogen",
  ],
};

/** Default validation chain: starts with high-RPD Flash Lite models so validating never wastes Flash buckets */
export const BYOK_FLASH_MODEL_CHAIN = BYOK_MODEL_CHAINS.flash_lite;

export const SERVER_FLASH_MODEL_CHAIN = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
] as const;

export const AI_HEALTH_CHECK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-4-hydrogen",
] as const;

export const LIVE_PRIMARY_MODEL = "gemini-4-live";
export const LIVE_TPM_FALLBACK_MODELS = [
  "gemini-3.8-live",
  "gemini-3.8-live-extended-thinking",
  "gemini-3-flash-live",
  "gemini-2.5-flash-native-audio-preview-12-2025",
  "gemini-2.5-flash-native-audio-preview-09-2025",
] as const;

// Short-lived per-model congestion tracker so consecutive calls/chunks skip recently-503 models first
const MODEL_503_COOLDOWN_MS = 60_000;
// Per-BYOK-key + model 429 cooldown (5 min) using SHA-256 hash so raw keys are never stored in memory
const MODEL_429_COOLDOWN_MS = 5 * 60_000;
const MAX_429_COOLDOWN_ENTRIES = 500;
const SINGLE_CALL_TIMEOUT_MS = 35_000;
const modelCongestionUntil = new Map<string, number>();
const byokModelQuotaUntil = new Map<string, number>();

export type ModelAttemptCategory =
  | "ok"
  | "503"
  | "429"
  | "404"
  | "400"
  | "timeout"
  | "invalid_key"
  | "empty"
  | "other";

export interface ModelAttemptLog {
  model: string;
  apiVersion: "v1beta" | "v1";
  category: ModelAttemptCategory;
  statusCode?: number;
  durationMs: number;
  shortReason: string;
}

export interface AiHealthProbeResult {
  model: string;
  ok: boolean;
  category: ModelAttemptCategory;
  statusCode: number;
  latencyMs: number;
  summary: string;
  detail?: string;
}

function hashByokKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex").slice(0, 16);
}

function make429CooldownKey(keyHash: string, model: string): string {
  return `${keyHash}:${model}`;
}

function markByokModelRateLimited(keyHash: string | undefined, model: string): void {
  if (!keyHash) return;
  const now = Date.now();
  if (byokModelQuotaUntil.size >= MAX_429_COOLDOWN_ENTRIES) {
    for (const [k, until] of byokModelQuotaUntil.entries()) {
      if (until <= now) byokModelQuotaUntil.delete(k);
    }
    if (byokModelQuotaUntil.size >= MAX_429_COOLDOWN_ENTRIES) {
      const oldestKey = byokModelQuotaUntil.keys().next().value;
      if (oldestKey) byokModelQuotaUntil.delete(oldestKey);
    }
  }
  byokModelQuotaUntil.set(make429CooldownKey(keyHash, model), now + MODEL_429_COOLDOWN_MS);
}

function clearByokModelRateLimited(keyHash: string | undefined, model: string): void {
  if (!keyHash) return;
  byokModelQuotaUntil.delete(make429CooldownKey(keyHash, model));
}

function isByokModelRateLimited(keyHash: string | undefined, model: string, now = Date.now()): boolean {
  if (!keyHash) return false;
  const key = make429CooldownKey(keyHash, model);
  const until = byokModelQuotaUntil.get(key);
  if (!until) return false;
  if (until <= now) {
    byokModelQuotaUntil.delete(key);
    return false;
  }
  return true;
}

function markModelCongested(model: string): void {
  modelCongestionUntil.set(model, Date.now() + MODEL_503_COOLDOWN_MS);
}

function clearModelCongested(model: string): void {
  modelCongestionUntil.delete(model);
}

function isModelCongested(model: string, now = Date.now()): boolean {
  const until = modelCongestionUntil.get(model);
  if (!until) return false;
  if (until <= now) {
    modelCongestionUntil.delete(model);
    return false;
  }
  return true;
}

/**
 * Reorders a model chain so currently healthy models are tried BEFORE 503-congested models,
 * and models that recently returned 429 for this BYOK key are pushed to the very end (never permanently removed).
 */
function prioritizeHealthyModels(models: readonly string[], byokKeyHash?: string): string[] {
  const now = Date.now();
  const unique = Array.from(new Set(models));
  const healthy: string[] = [];
  const congested503: string[] = [];
  const rateLimited429: string[] = [];
  for (const m of unique) {
    if (isByokModelRateLimited(byokKeyHash, m, now)) {
      rateLimited429.push(m);
    } else if (isModelCongested(m, now)) {
      congested503.push(m);
    } else {
      healthy.push(m);
    }
  }
  return [...healthy, ...congested503, ...rateLimited429];
}

function sleepWithJitter(baseMs: number, jitterMs: number): Promise<void> {
  const delay = baseMs + Math.floor(Math.random() * Math.max(0, jitterMs));
  return new Promise((resolve) => setTimeout(resolve, delay));
}

function scrubKeyTokens(raw: string): string {
  return String(raw || "")
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, "[REDACTED_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts a concise, human-readable explanation from Google GenAI JSON/string errors
 * (including QuotaFailure quotaId/limit and RetryInfo retryDelay) without truncating mid-JSON.
 */
function extractReadableGoogleErrorDetail(rawErr: any): string {
  const rawStr = scrubKeyTokens(
    typeof rawErr === "string" ? rawErr : String(rawErr?.message || rawErr || "Unknown error")
  );
  if (!rawStr) return "Unknown error";

  let message = rawStr;
  const extras: string[] = [];

  const firstBrace = rawStr.indexOf("{");
  const lastBrace = rawStr.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(rawStr.slice(firstBrace, lastBrace + 1));
      const errObj = parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed;
      if (typeof errObj?.message === "string" && errObj.message.trim()) {
        message = errObj.message.trim();
      }
      if (Array.isArray(errObj?.details)) {
        for (const d of errObj.details) {
          if (Array.isArray(d?.violations)) {
            for (const v of d.violations) {
              const parts: string[] = [];
              if (v?.quotaId) parts.push(String(v.quotaId));
              else if (v?.quotaMetric) parts.push(String(v.quotaMetric));
              if (v?.quotaValue !== undefined) parts.push(`limit: ${v.quotaValue}`);
              if (parts.length > 0) extras.push(parts.join(" · "));
            }
          }
          if (typeof d?.retryDelay === "string" && d.retryDelay.trim()) {
            extras.push(`retry in ${d.retryDelay.trim()}`);
          }
        }
      }
    } catch {
      // Fall back to cleaned raw string
    }
  }

  // Strip verbose Google help URLs so the actual quota metric / limit stays visible
  let cleaned = message
    .replace(/For more information on this error,\s*head to:\s*https?:\/\/\S+\.?/gi, "")
    .replace(/To monitor your current usage,\s*head to:\s*https?:\/\/\S+\.?/gi, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\*\s*Quota exceeded for metric:\s*/gi, "Metric: ")
    .replace(/\s+/g, " ")
    .trim();

  if (extras.length > 0) {
    const uniqueExtras = Array.from(new Set(extras)).slice(0, 3);
    const missingExtras = uniqueExtras.filter((e) => !cleaned.includes(e));
    if (missingExtras.length > 0) {
      cleaned = cleaned ? `${cleaned} [${missingExtras.join(" | ")}]` : missingExtras.join(" | ");
    }
  }

  return scrubKeyTokens(cleaned).slice(0, 280);
}

function formatAttemptsDiagnostic(tag: string, attempts: ModelAttemptLog[]): string {
  if (!attempts.length) return `[${tag}] no-attempts`;
  const parts = attempts.map((a) => {
    const code = a.statusCode ? `${a.category}/${a.statusCode}` : a.category;
    return `${a.model}:${code}(${a.durationMs}ms)`;
  });
  return scrubKeyTokens(`[${tag}] ${parts.join(" | ")}`).slice(0, 360);
}

export class ByokQuotaExhaustedError extends Error {
  public readonly status = 429;
  public readonly byokQuotaExhausted = true;
  public readonly diagnosticSummary?: string;
  public readonly attempts?: ModelAttemptLog[];

  constructor(
    message = "Google API Key ส่วนตัวของคุณใช้งานครบโควตาชั่วคราวแล้ว (429)",
    diagnosticSummary?: string,
    attempts?: ModelAttemptLog[]
  ) {
    super(message);
    this.name = "ByokQuotaExhaustedError";
    this.diagnosticSummary = diagnosticSummary;
    this.attempts = attempts;
  }
}

export class ByokInvalidKeyError extends Error {
  public readonly status = 400;
  public readonly byokInvalidKey = true;
  public readonly diagnosticSummary?: string;

  constructor(
    message = "API Key ส่วนตัว (BYOK) ไม่ถูกต้อง หมดอายุ หรือถูกยกเลิกแล้ว กรุณาตรวจสอบคีย์ในหน้าตั้งค่า BYOK หรือสลับใช้เครดิตในแอป",
    diagnosticSummary?: string
  ) {
    super(message);
    this.name = "ByokInvalidKeyError";
    this.diagnosticSummary = diagnosticSummary;
  }
}

export class AiServiceUnavailableError extends Error {
  public readonly status = 503;
  public readonly serviceUnavailable = true;
  public readonly retryable = true;
  public readonly diagnosticSummary?: string;
  public readonly attempts?: ModelAttemptLog[];

  constructor(
    message = "ขณะนี้เซิร์ฟเวอร์ AI มีผู้ใช้งานหนาแน่นชั่วคราว (503) ระบบได้ลองสลับโมเดลสำรองแล้วแต่ยังเชื่อมต่อไม่ได้ ไม่มีการหักเครดิตหรือโควตาของคุณ กรุณารอสักครู่แล้วกดลองใหม่ หรือสลับใช้เครดิตในแอปครับ",
    diagnosticSummary?: string,
    attempts?: ModelAttemptLog[]
  ) {
    super(message);
    this.name = "AiServiceUnavailableError";
    this.diagnosticSummary = diagnosticSummary;
    this.attempts = attempts;
  }
}

export class AiTimeoutError extends Error {
  public readonly status = 504;
  public readonly serviceUnavailable = true;
  public readonly timedOut = true;
  public readonly retryable = true;
  public readonly diagnosticSummary?: string;
  public readonly attempts?: ModelAttemptLog[];

  constructor(
    message = "ระบบ AI ใช้เวลาประมวลผลนานเกินกำหนด (Timeout) ไม่มีการหักเครดิตหรือโควตาของคุณ กรุณาลองใหม่อีกครั้ง หรือสลับใช้เครดิตในแอปครับ",
    diagnosticSummary?: string,
    attempts?: ModelAttemptLog[]
  ) {
    super(message);
    this.name = "AiTimeoutError";
    this.diagnosticSummary = diagnosticSummary;
    this.attempts = attempts;
  }
}

export function isQuotaOrRateLimitError(err: any): boolean {
  if (err instanceof ByokQuotaExhaustedError || err?.byokQuotaExhausted === true) {
    return true;
  }
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.status || err?.statusCode || err?.code;
  return (
    status === 429 ||
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("tokens per minute") ||
    msg.includes("tpm")
  );
}

export function isTimeoutError(err: any): boolean {
  if (err instanceof AiTimeoutError || err?.timedOut === true) {
    return true;
  }
  const name = String(err?.name || "").toLowerCase();
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.status || err?.statusCode || err?.code;
  return (
    status === 504 ||
    status === 408 ||
    name === "aborterror" ||
    name === "timeouterror" ||
    msg.includes("deadline_exceeded") ||
    msg.includes("timed out") ||
    msg.includes("etimedout") ||
    msg.includes("gateway timeout") ||
    msg.includes("aborted")
  );
}

export function isTransientUnavailableError(err: any): boolean {
  if (err instanceof AiServiceUnavailableError || err?.serviceUnavailable === true) {
    return true;
  }
  if (isTimeoutError(err)) {
    return false;
  }
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.status || err?.statusCode || err?.code;
  return (
    status === 503 ||
    status === 502 ||
    status === 500 ||
    msg.includes("503") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("service unavailable") ||
    msg.includes("bad gateway") ||
    msg.includes("econnreset") ||
    msg.includes("fetch failed") ||
    msg.includes("socket hang up") ||
    msg.includes("internal error") ||
    msg.includes('"status":"internal"')
  );
}

export function isModelNotFoundOrUnsupportedError(err: any): boolean {
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.status || err?.statusCode;
  if (status === 400) return false;
  return (
    status === 404 ||
    msg.includes("404") ||
    msg.includes("not found") ||
    msg.includes("is not found") ||
    msg.includes("is not supported") ||
    msg.includes("does not support") ||
    msg.includes("unsupported model") ||
    msg.includes("model not available")
  );
}

export function isSchemaOrBadRequestError(err: any): boolean {
  if (isInvalidKeyError(err)) return false;
  const msg = String(err?.message || err || "").toLowerCase();
  const status = err?.status || err?.statusCode;
  return (
    status === 400 ||
    msg.includes("invalid_argument") ||
    msg.includes("response_schema") ||
    msg.includes("responseschema") ||
    msg.includes("response_mime_type") ||
    msg.includes("responsemimetype") ||
    msg.includes("thinking") ||
    msg.includes("unknown name") ||
    msg.includes("schema")
  );
}

/**
 * Returns true ONLY when Google explicitly reports that the API key itself is invalid/expired/suspended.
 * Model-level 404 or model-specific access restrictions MUST NOT trigger this, so the fallback chain can proceed.
 */
export function isInvalidKeyError(err: any): boolean {
  const msg = String(err?.message || err || "");
  const lower = msg.toLowerCase();
  const status = err?.status || err?.statusCode;

  if (
    msg.includes("API_KEY_INVALID") ||
    lower.includes("api key not valid") ||
    lower.includes("invalid api key") ||
    lower.includes("api key expired") ||
    lower.includes("api key has been disabled") ||
    lower.includes("consumer_suspended") ||
    status === 401
  ) {
    return true;
  }

  // Only treat 403 as invalid key when it is NOT a model-specific access error
  if (
    (status === 403 || lower.includes("permission_denied")) &&
    !lower.includes("model") &&
    !lower.includes("not found")
  ) {
    return true;
  }

  return false;
}

export function classifyGeminiAttemptError(err: any): {
  category: ModelAttemptCategory;
  statusCode?: number;
  shortReason: string;
} {
  const rawStatus = Number(err?.status || err?.statusCode || err?.code || 0) || undefined;
  const shortReason = scrubKeyTokens(String(err?.message || err || "Unknown error")).slice(0, 140);

  if (isInvalidKeyError(err)) {
    return { category: "invalid_key", statusCode: rawStatus || 401, shortReason };
  }
  if (isQuotaOrRateLimitError(err)) {
    return { category: "429", statusCode: rawStatus || 429, shortReason };
  }
  if (isTimeoutError(err)) {
    return { category: "timeout", statusCode: rawStatus || 504, shortReason };
  }
  if (isTransientUnavailableError(err)) {
    return { category: "503", statusCode: rawStatus || 503, shortReason };
  }
  // Check explicit HTTP 400 Bad Request BEFORE 404 keyword matching so messages like
  // "thinkingLevel MINIMAL is not supported" are never misclassified as 404 Not Found.
  if (rawStatus === 400) {
    return { category: "400", statusCode: 400, shortReason };
  }
  if (isModelNotFoundOrUnsupportedError(err)) {
    return { category: "404", statusCode: rawStatus || 404, shortReason };
  }
  if (isSchemaOrBadRequestError(err)) {
    return { category: "400", statusCode: rawStatus || 400, shortReason };
  }
  if (shortReason.toLowerCase().includes("empty response")) {
    return { category: "empty", statusCode: rawStatus, shortReason };
  }
  return { category: "other", statusCode: rawStatus, shortReason };
}

/**
 * Extracts sanitized per-model diagnostic summary from any thrown AI helper error for Admin Error Monitor logs.
 */
export function getErrorDiagnosticSummary(err: any): string {
  if (typeof err?.diagnosticSummary === "string" && err.diagnosticSummary.trim()) {
    return scrubKeyTokens(err.diagnosticSummary).slice(0, 360);
  }
  return scrubKeyTokens(String(err?.message || err || "Unknown AI error")).slice(0, 260);
}

/**
 * Formats any Gemini / AI route error into a clean, user-friendly Thai HTTP response payload.
 * Guarantees raw Google JSON error blobs (like {"error":{"code":503,...}}) never leak to the UI.
 */
export function formatAiRouteError(
  err: any,
  defaultThaiMessage: string,
  opts?: { wasByokRequest?: boolean; byokQuotaMessage?: string }
): {
  status: number;
  payload: {
    error: string;
    byokInvalidKey?: boolean;
    byokQuotaExhausted?: boolean;
    serviceUnavailable?: boolean;
    timedOut?: boolean;
    retryable?: boolean;
  };
} {
  if (err instanceof ByokInvalidKeyError) {
    return {
      status: 400,
      payload: { error: err.message, byokInvalidKey: true },
    };
  }
  if (
    err instanceof ByokQuotaExhaustedError ||
    (opts?.wasByokRequest && isQuotaOrRateLimitError(err))
  ) {
    return {
      status: 429,
      payload: {
        error:
          opts?.byokQuotaMessage ||
          err?.message ||
          "Google API Key ส่วนตัวติดขีดจำกัดชั่วคราว (429) กรุณารอสักครู่หรือสลับใช้เครดิตในแอปครับ",
        byokQuotaExhausted: true,
      },
    };
  }
  if (isQuotaOrRateLimitError(err)) {
    return {
      status: 429,
      payload: {
        error: "โควตา AI เต็มชั่วคราว กรุณารอสักครู่แล้วลองใหม่อีกครั้งครับ",
        retryable: true,
      },
    };
  }
  if (err instanceof AiTimeoutError || isTimeoutError(err)) {
    return {
      status: 504,
      payload: {
        error:
          err instanceof AiTimeoutError
            ? err.message
            : new AiTimeoutError().message,
        serviceUnavailable: true,
        timedOut: true,
        retryable: true,
      },
    };
  }
  if (err instanceof AiServiceUnavailableError || isTransientUnavailableError(err)) {
    return {
      status: 503,
      payload: {
        error:
          err instanceof AiServiceUnavailableError
            ? err.message
            : new AiServiceUnavailableError().message,
        serviceUnavailable: true,
        retryable: true,
      },
    };
  }

  const rawMsg = typeof err?.message === "string" ? err.message.trim() : "";
  const looksLikeRawJsonOrSdkDump =
    !rawMsg ||
    rawMsg.startsWith("{") ||
    rawMsg.startsWith("[") ||
    rawMsg.includes('"error"') ||
    rawMsg.includes('"code":') ||
    rawMsg.includes("ApiError") ||
    rawMsg.includes("GoogleGenAI");

  return {
    status: 500,
    payload: {
      error: looksLikeRawJsonOrSdkDump ? defaultThaiMessage : rawMsg,
    },
  };
}

/**
 * Clean GoogleGenAI client for customer BYOK keys.
 * Explicitly sets apiVersion (defaults to 'v1beta') because @google/genai 3.x defaults to 'v1',
 * which rejects preview/latest models or strict structured-output fields on some accounts.
 */
export function createClientFromKey(
  apiKey: string,
  apiVersion: "v1beta" | "v1" = "v1beta"
): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      apiVersion,
    },
  });
}

/**
 * Gemini Live API (BidiGenerateContent) client for customer BYOK keys.
 * Explicitly sets apiVersion (defaults to 'v1beta') because @google/genai 3.x defaults to 'v1',
 * which does not expose the BidiGenerateContent Live WebSocket endpoint (404).
 */
export function createLiveClientFromKey(
  apiKey: string,
  apiVersion: "v1beta" | "v1alpha" = "v1beta"
): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      apiVersion,
    },
  });
}

/**
 * Resilient JSON parser for Gemini text responses.
 * Safely strips markdown code fences, extracts the outermost JSON object or array,
 * and repairs common LLM formatting issues (stray LaTeX backslashes, trailing commas, control chars).
 */
export function safeParseGeminiJson<T = any>(rawText: string, fallback?: T): T {
  const cleaned = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .replace(/```json\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  if (!cleaned) {
    if (fallback !== undefined) return fallback;
    throw new Error("Empty JSON response from AI");
  }

  const tryParseWithRepair = (text: string): { ok: boolean; value?: T } => {
    try {
      return { ok: true, value: JSON.parse(text) as T };
    } catch {
      try {
        const repaired = text
          .replace(/\\(?!["\\/bfnrtu])/g, "\\\\")
          .replace(/,\s*([}\]])/g, "$1")
          .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, " ");
        return { ok: true, value: JSON.parse(repaired) as T };
      } catch {
        return { ok: false };
      }
    }
  };

  const direct = tryParseWithRepair(cleaned);
  if (direct.ok) return direct.value as T;

  const firstObj = cleaned.indexOf("{");
  const lastObj = cleaned.lastIndexOf("}");
  const firstArr = cleaned.indexOf("[");
  const lastArr = cleaned.lastIndexOf("]");

  const candidates: string[] = [];
  if (firstArr !== -1 && lastArr > firstArr) {
    if (firstObj === -1 || firstArr < firstObj) {
      candidates.push(cleaned.slice(firstArr, lastArr + 1));
    }
  }
  if (firstObj !== -1 && lastObj > firstObj) {
    candidates.push(cleaned.slice(firstObj, lastObj + 1));
  }
  if (firstArr !== -1 && lastArr > firstArr && firstObj !== -1 && firstArr > firstObj) {
    candidates.push(cleaned.slice(firstArr, lastArr + 1));
  }

  for (const candidate of candidates) {
    const attempt = tryParseWithRepair(candidate);
    if (attempt.ok) return attempt.value as T;
  }

  if (fallback !== undefined) return fallback;
  throw new Error("AI ส่งข้อมูลรูปแบบ JSON ไม่สมบูรณ์ กรุณาลองใหม่อีกครั้ง");
}

export interface GenerateWithFallbackOptions {
  contents: any;
  config?: Record<string, any>;
  useByokQuota?: boolean;
  byokKey?: string | null;
  byokProfile?: ByokModelProfile;
  /** Optional explicit thinking level for BYOK Gemini 4 calls (defaults to ThinkingLevel.LOW) */
  byokThinkingLevel?: ThinkingLevel;
  /**
   * When true, strictly forbids touching the owner's server API key even if byokKey is missing or fails.
   * Note: Whenever useByokQuota === true, server fallback is ALSO strictly forbidden automatically.
   */
  strictByokOnly?: boolean;
  serverDefaultModel?: string;
  serverFallbackModels?: readonly string[];
  serverThinkingLevel?: ThinkingLevel;
  getServerClient?: (apiVersion?: "v1beta" | "v1") => GoogleGenAI;
  /** Optional per-model call timeout in ms (defaults to 35s) */
  callTimeoutMs?: number;
}

function buildSanitizedModelConfig(params: {
  baseConfig?: Record<string, any>;
  model: string;
  apiVersion: "v1beta" | "v1";
  stripSchema: boolean;
  stripThinking: boolean;
  isByokMode: boolean;
  primaryModel?: string;
  byokThinkingLevel?: ThinkingLevel;
  serverThinkingLevel?: ThinkingLevel;
}): Record<string, any> | undefined {
  const cfg: Record<string, any> = { ...(params.baseConfig || {}) };

  if (params.stripSchema || params.apiVersion === "v1") {
    delete cfg.responseSchema;
  }
  if (params.apiVersion === "v1") {
    delete cfg.responseMimeType;
    delete cfg.thinkingConfig;
  }
  if (params.stripThinking) {
    delete cfg.thinkingConfig;
  }
  // Gemini 4 models reject deprecated sampling parameters (temperature, topP, topK, candidateCount)
  // AND strictly reject ThinkingLevel.MINIMAL (must be LOW or higher).
  const isGemini4 = params.model.startsWith("gemini-4-");
  const isFlashLite = params.model.includes("flash-lite");

  if (isGemini4) {
    delete cfg.temperature;
    delete cfg.topP;
    delete cfg.topK;
    delete cfg.candidateCount;
  }

  const clampThinkingForModel = (level?: ThinkingLevel): ThinkingLevel | undefined => {
    if (!level) return undefined;
    if (isGemini4 && level === ThinkingLevel.MINIMAL) {
      return ThinkingLevel.LOW;
    }
    return level;
  };

  if (params.apiVersion === "v1beta" && !params.stripThinking) {
    if (isFlashLite) {
      // Flash Lite models default to minimal/no thinking; omitting thinkingConfig prevents 400 rejections across Lite variants.
      delete cfg.thinkingConfig;
    } else if (params.isByokMode) {
      // On BYOK Free Tier, keep thinking LOW on both Gemini 4 and Gemini 3.x Flash models so they don't stall > 10-35s in default thinking.
      const clamped = clampThinkingForModel(
        cfg.thinkingConfig?.thinkingLevel || params.byokThinkingLevel || ThinkingLevel.LOW
      );
      cfg.thinkingConfig = { thinkingLevel: clamped || ThinkingLevel.LOW };
    } else {
      if (isGemini4) {
        const clamped = clampThinkingForModel(
          cfg.thinkingConfig?.thinkingLevel || params.serverThinkingLevel || ThinkingLevel.LOW
        );
        if (clamped) {
          cfg.thinkingConfig = { thinkingLevel: clamped };
        }
      } else if (params.model === params.primaryModel && params.serverThinkingLevel && !cfg.thinkingConfig) {
        cfg.thinkingConfig = { thinkingLevel: params.serverThinkingLevel };
      } else if (params.model !== params.primaryModel) {
        delete cfg.thinkingConfig;
      }
    }
  }

  return Object.keys(cfg).length > 0 ? cfg : undefined;
}

/**
 * Smart Budgeted Gemini Execution Engine (max 3–5 upstream calls per click):
 * - Uses real AbortController (`abortSignal`) so stalled upstream calls are genuinely cancelled on timeout.
 * - Never retries models that returned 404 or 429 within the same request (prevents BYOK RPM storms).
 * - Strips BOTH responseSchema and thinkingConfig on a single inline 400 retry.
 * - Limits 503 backoff to 1 short jittered retry across at most 2 genuinely-503 models.
 * - Records full per-model AttemptLogs and accurately attributes 429 vs 503 vs Timeout without error masking.
 */
async function executeResilientChain(params: {
  tag: string;
  isByokMode: boolean;
  byokKeyHash?: string;
  primaryModel?: string;
  chain: readonly string[];
  contents: any;
  config?: Record<string, any>;
  byokThinkingLevel?: ThinkingLevel;
  serverThinkingLevel?: ThinkingLevel;
  callTimeoutMs: number;
  getClient: (apiVersion: "v1beta" | "v1") => GoogleGenAI;
}): Promise<{ text: string; usedByok: boolean; modelUsed: string }> {
  const hasResponseSchema = Boolean(
    params.config && "responseSchema" in params.config && params.config.responseSchema
  );

  const attemptLogs: ModelAttemptLog[] = [];
  const finalCategoryByModel = new Map<string, ModelAttemptCategory>();
  const nonRetryableModels = new Set<string>(); // models that returned 404 or 429 in Pass 1
  const retryable503OrTimeoutModels: string[] = [];
  let lastError: any = null;

  const trySingleModel = async (
    apiVersion: "v1beta" | "v1",
    model: string,
    stripSchema: boolean,
    stripThinking: boolean
  ): Promise<{ ok: true; text: string } | { ok: false; err: any; durationMs: number }> => {
    const ai = params.getClient(apiVersion);
    const baseCfg = buildSanitizedModelConfig({
      baseConfig: params.config,
      model,
      apiVersion,
      stripSchema,
      stripThinking,
      isByokMode: params.isByokMode,
      primaryModel: params.primaryModel,
      byokThinkingLevel: params.byokThinkingLevel,
      serverThinkingLevel: params.serverThinkingLevel,
    });

    const controller = new AbortController();
    const t0 = Date.now();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort(
          new Error(`DEADLINE_EXCEEDED: ${model}(${apiVersion}) timed out after ${Math.round(params.callTimeoutMs / 1000)}s`)
        );
      } catch {
        controller.abort();
      }
    }, params.callTimeoutMs);

    try {
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: {
          ...(baseCfg || {}),
          abortSignal: controller.signal,
        } as any,
      });
      const durationMs = Date.now() - t0;
      const text = (response.text || "").trim();
      if (!text) {
        return {
          ok: false,
          err: new Error(`Model ${model} (${apiVersion}) returned empty response`),
          durationMs,
        };
      }
      clearModelCongested(model);
      clearByokModelRateLimited(params.byokKeyHash, model);
      attemptLogs.push({
        model,
        apiVersion,
        category: "ok",
        statusCode: 200,
        durationMs,
        shortReason: "OK",
      });
      return { ok: true, text };
    } catch (err: any) {
      const durationMs = Date.now() - t0;
      if (timedOut) {
        return {
          ok: false,
          err: new Error(
            `DEADLINE_EXCEEDED: ${model}(${apiVersion}) timed out after ${Math.round(params.callTimeoutMs / 1000)}s`
          ),
          durationMs,
        };
      }
      return { ok: false, err, durationMs };
    } finally {
      clearTimeout(timer);
    }
  };

  // PASS 1: Single clean sweep across distinct models on v1beta (healthy models first, 429-cooled models last).
  // Cap at 4 non-404 models so fast 50ms 404 misses never exhaust the sweep budget before reaching healthy models.
  const orderedPass1 = prioritizeHealthyModels(params.chain, params.byokKeyHash);
  let non404Pass1Count = 0;
  for (const model of orderedPass1) {
    if (non404Pass1Count >= 4) break;
    let attempt = await trySingleModel("v1beta", model, false, false);

    // If strict responseSchema or thinkingConfig caused a 400 on v1beta, immediately retry this model once without both
    if (attempt.ok === false && isSchemaOrBadRequestError(attempt.err)) {
      const firstClass = classifyGeminiAttemptError(attempt.err);
      attemptLogs.push({
        model,
        apiVersion: "v1beta",
        category: firstClass.category,
        statusCode: firstClass.statusCode,
        durationMs: attempt.durationMs,
        shortReason: `400-retry: ${firstClass.shortReason}`,
      });
      const isNonLite = !model.includes("flash-lite");
      if (hasResponseSchema || isNonLite) {
        console.warn(
          `[${params.tag}] Pass1 ${model} returned 400, retrying once without schema/thinking...`
        );
        attempt = await trySingleModel("v1beta", model, true, true);
      }
    }

    if (attempt.ok === true) {
      return {
        text: attempt.text,
        usedByok: params.isByokMode,
        modelUsed: model,
      };
    }

    const err = attempt.err;
    lastError = err;
    const classified = classifyGeminiAttemptError(err);
    attemptLogs.push({
      model,
      apiVersion: "v1beta",
      category: classified.category,
      statusCode: classified.statusCode,
      durationMs: attempt.durationMs,
      shortReason: classified.shortReason,
    });
    finalCategoryByModel.set(model, classified.category);

    if (classified.category !== "404") {
      non404Pass1Count += 1;
    }

    if (params.isByokMode && classified.category === "invalid_key") {
      const diag = formatAttemptsDiagnostic(params.tag, attemptLogs);
      console.warn(`[${params.tag}] Invalid API key detected: ${diag}`);
      throw new ByokInvalidKeyError(undefined, diag);
    }

    if (classified.category === "429" || classified.category === "404") {
      nonRetryableModels.add(model);
      if (classified.category === "429" && params.isByokMode) {
        markByokModelRateLimited(params.byokKeyHash, model);
      }
      console.warn(
        `[${params.tag}] Pass1 ${model} hit ${classified.category} (${attempt.durationMs}ms), skipping retries for this model.`
      );
      continue;
    }

    if (classified.category === "503" || classified.category === "timeout") {
      markModelCongested(model);
      retryable503OrTimeoutModels.push(model);
      console.warn(
        `[${params.tag}] Pass1 ${model} hit ${classified.category} (${attempt.durationMs}ms), switching model...`
      );
      continue;
    }

    console.warn(
      `[${params.tag}] Pass1 ${model} failed (${classified.category}, ${attempt.durationMs}ms): ${classified.shortReason}`
    );
  }

  // PASS 2: At most 1 short jittered backoff pass ONLY for up to 2 models that returned 503/timeout (NEVER retry 404 or 429!)
  const litePriority = (m: string) =>
    m === "gemini-3.5-flash-lite" ? 0 : m === "gemini-3.1-flash-lite" ? 1 : 2;
  const pass2Targets = Array.from(new Set(retryable503OrTimeoutModels))
    .filter((m) => !nonRetryableModels.has(m))
    .sort((a, b) => litePriority(a) - litePriority(b))
    .slice(0, 2);

  if (pass2Targets.length > 0) {
    await sleepWithJitter(1400, 600);
    for (const model of pass2Targets) {
      const attempt = await trySingleModel("v1beta", model, true, true);
      if (attempt.ok === true) {
        return {
          text: attempt.text,
          usedByok: params.isByokMode,
          modelUsed: model,
        };
      }

      const err = attempt.err;
      lastError = err;
      const classified = classifyGeminiAttemptError(err);
      attemptLogs.push({
        model,
        apiVersion: "v1beta",
        category: classified.category,
        statusCode: classified.statusCode,
        durationMs: attempt.durationMs,
        shortReason: classified.shortReason,
      });
      finalCategoryByModel.set(model, classified.category);

      if (params.isByokMode && classified.category === "invalid_key") {
        const diag = formatAttemptsDiagnostic(params.tag, attemptLogs);
        throw new ByokInvalidKeyError(undefined, diag);
      }
      if (classified.category === "503" || classified.category === "timeout") {
        markModelCongested(model);
      } else if (classified.category === "429" && params.isByokMode) {
        markByokModelRateLimited(params.byokKeyHash, model);
      }
      console.warn(
        `[${params.tag}] Pass2-Backoff ${model} failed (${classified.category}, ${attempt.durationMs}ms).`
      );
    }
  }

  // Accurate Per-Model Attribution (no more sawTransient503 masking 429 / 404 / Timeout!)
  const diagnosticSummary = formatAttemptsDiagnostic(params.tag, attemptLogs);
  console.error(`[${params.tag}] All models failed -> ${diagnosticSummary}`);

  let quotaCount = 0;
  let unavailableCount = 0;
  let timeoutCount = 0;
  for (const cat of finalCategoryByModel.values()) {
    if (cat === "429") quotaCount += 1;
    else if (cat === "503") unavailableCount += 1;
    else if (cat === "timeout") timeoutCount += 1;
  }

  // If 429 quota exhaustion was dominant (or tied with 503), surface 429 truthfully instead of masking as 503
  if (quotaCount > 0 && quotaCount >= unavailableCount) {
    if (params.isByokMode) {
      throw new ByokQuotaExhaustedError(undefined, diagnosticSummary, attemptLogs);
    }
    const serverQuotaErr: any = new Error("โควตา AI ของเซิร์ฟเวอร์เต็มชั่วคราว (429) กรุณารอสักครู่แล้วลองใหม่อีกครั้งครับ");
    serverQuotaErr.status = 429;
    serverQuotaErr.diagnosticSummary = diagnosticSummary;
    serverQuotaErr.attempts = attemptLogs;
    throw serverQuotaErr;
  }

  if (unavailableCount > 0) {
    throw new AiServiceUnavailableError(undefined, diagnosticSummary, attemptLogs);
  }

  if (timeoutCount > 0) {
    throw new AiTimeoutError(undefined, diagnosticSummary, attemptLogs);
  }

  const finalErr: any =
    lastError ||
    new Error(
      params.isByokMode
        ? "ไม่สามารถเชื่อมต่อ Gemini API ด้วยคีย์ส่วนตัว (BYOK) ได้ชั่วคราว"
        : "ระบบ AI ของเซิร์ฟเวอร์ไม่พร้อมใช้งานชั่วคราว"
    );
  if (finalErr && typeof finalErr === "object") {
    finalErr.diagnosticSummary = diagnosticSummary;
    finalErr.attempts = attemptLogs;
  }
  throw finalErr;
}

/**
 * Executes a Gemini generateContent call with strict cost isolation and smart budgeted fallback:
 * - When useByokQuota === true OR strictByokOnly === true:
 *   STRICTLY uses ONLY the customer's BYOK key on the chosen Free-Tier model profile.
 *   NEVER falls back to the owner's paid server API key under any circumstance (0 Baht owner cost guaranteed).
 * - Otherwise (only for credit-paid requests):
 *   Uses the owner's server API key with serverDefaultModel + SERVER_FLASH_MODEL_CHAIN.
 */
export async function generateContentWithByokFallback(
  opts: GenerateWithFallbackOptions
): Promise<{ text: string; usedByok: boolean; modelUsed: string }> {
  const mustUseByokOnly = Boolean(opts.useByokQuota || opts.strictByokOnly);
  const cleanByok =
    typeof opts.byokKey === "string" && opts.byokKey.trim().length > 15
      ? opts.byokKey.trim()
      : null;
  const callTimeoutMs = opts.callTimeoutMs || SINGLE_CALL_TIMEOUT_MS;

  if (mustUseByokOnly) {
    if (!cleanByok) {
      throw new ByokInvalidKeyError(
        "ไม่พบ Gemini API Key ส่วนตัว (BYOK) กรุณาตั้งค่าคีย์ฟรีในหน้า BYOK ก่อนใช้งาน"
      );
    }

    const profile: ByokModelProfile = opts.byokProfile || "flash_lite";
    return executeResilientChain({
      tag: `BYOK:${profile}`,
      isByokMode: true,
      byokKeyHash: hashByokKey(cleanByok),
      chain: BYOK_MODEL_CHAINS[profile],
      contents: opts.contents,
      config: opts.config,
      byokThinkingLevel: opts.byokThinkingLevel,
      callTimeoutMs,
      getClient: (apiVersion) => createClientFromKey(cleanByok, apiVersion),
    });
  }

  // Server-paid path (ONLY reached when credit-paid or explicitly authorized server operation)
  if (!opts.getServerClient) {
    throw new Error("Server AI client is not permitted for this endpoint");
  }

  const primaryModel = opts.serverDefaultModel || "gemini-3.1-flash-lite";
  const serverChain = Array.from(
    new Set(
      opts.serverFallbackModels && opts.serverFallbackModels.length > 0
        ? [primaryModel, ...opts.serverFallbackModels, ...SERVER_FLASH_MODEL_CHAIN]
        : [primaryModel, ...SERVER_FLASH_MODEL_CHAIN]
    )
  ).slice(0, 3);

  return executeResilientChain({
    tag: "ServerAI",
    isByokMode: false,
    primaryModel,
    chain: serverChain,
    contents: opts.contents,
    config: opts.config,
    serverThinkingLevel: opts.serverThinkingLevel,
    callTimeoutMs,
    getClient: (apiVersion) => opts.getServerClient!(apiVersion),
  });
}

/**
 * Lightweight parallel per-model probe for Admin AI Health Check (20s abort timeout per model, tiny prompt).
 * Omits maxOutputTokens (so thinking tokens on Flash/Gemini-4 models never starve the visible output)
 * and uses ThinkingLevel.LOW on non-Lite models. Never returns or logs API keys.
 */
export async function probeAiModelsHealth(params: {
  getClient: (apiVersion: "v1beta" | "v1") => GoogleGenAI;
  models?: readonly string[];
  timeoutMs?: number;
}): Promise<AiHealthProbeResult[]> {
  const models = params.models && params.models.length > 0 ? params.models : AI_HEALTH_CHECK_MODELS;
  const timeoutMs = params.timeoutMs || 20_000;

  const probeSingleModel = async (model: string): Promise<AiHealthProbeResult> => {
    const ai = params.getClient("v1beta");
    const controller = new AbortController();
    const t0 = Date.now();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort(new Error(`DEADLINE_EXCEEDED: health probe timed out after ${Math.round(timeoutMs / 1000)}s`));
      } catch {
        controller.abort();
      }
    }, timeoutMs);

    const runProbeCall = async (includeThinkingLow: boolean) => {
      const cfg: Record<string, any> = {
        abortSignal: controller.signal,
      };
      if (includeThinkingLow && !model.includes("flash-lite")) {
        cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }
      return ai.models.generateContent({
        model,
        contents: "Reply with OK",
        config: cfg as any,
      });
    };

    try {
      let res;
      try {
        res = await runProbeCall(true);
      } catch (firstErr: any) {
        if (!timedOut && !model.includes("flash-lite") && isSchemaOrBadRequestError(firstErr)) {
          res = await runProbeCall(false);
        } else {
          throw firstErr;
        }
      }

      const latencyMs = Date.now() - t0;
      const text = (res.text || "").trim();
      if (text) {
        clearModelCongested(model);
        return {
          model,
          ok: true,
          category: "ok",
          statusCode: 200,
          latencyMs,
          summary: "พร้อมใช้งานปกติ",
        };
      }
      const finishReason = (res as any)?.candidates?.[0]?.finishReason;
      return {
        model,
        ok: false,
        category: "empty",
        statusCode: 500,
        latencyMs,
        summary: "ตอบกลับว่างเปล่า",
        detail: finishReason ? `finishReason: ${String(finishReason)}` : undefined,
      };
    } catch (err: any) {
      const latencyMs = Date.now() - t0;
      const effectiveErr = timedOut
        ? new Error(`DEADLINE_EXCEEDED: timed out after ${Math.round(timeoutMs / 1000)}s`)
        : err;
      const classified = classifyGeminiAttemptError(effectiveErr);
      const readableDetail = extractReadableGoogleErrorDetail(effectiveErr);

      let summary = readableDetail;
      if (classified.category === "503") summary = "คิวหนาแน่นชั่วคราว (503 High Demand)";
      else if (classified.category === "429") summary = "ติดลิมิตโควตาชั่วคราว (429 Rate Limit)";
      else if (classified.category === "404") summary = "ไม่พบโมเดลหรือถูกถอดออก (404 Not Found)";
      else if (classified.category === "timeout") summary = `หมดเวลารอตอบกลับ (> ${Math.round(timeoutMs / 1000)} วิ)`;
      else if (classified.category === "invalid_key") summary = "API Key ไม่ถูกต้องหรือหมดอายุ";
      else if (classified.category === "400") summary = `คำขอไม่รองรับ (400): ${readableDetail.slice(0, 60)}`;

      return {
        model,
        ok: false,
        category: classified.category,
        statusCode: classified.statusCode || 500,
        latencyMs,
        summary,
        detail: readableDetail,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  return Promise.all(models.map((model) => probeSingleModel(model)));
}
