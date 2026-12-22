import crypto from "crypto";

/**
 * Cryptographic HMAC-SHA256 provenance proof for AI-generated translations.
 * Guarantees that ONLY translations actually produced by our server-side Gemini AI
 * endpoints can be merged into Community clips/songs — manually typed text,
 * timing edits, or tampered client payloads can never forge a valid proof.
 */

const FALLBACK_DEV_SECRET = crypto.randomBytes(32).toString("hex");

function getAiProofSecret(): string {
  const envSecret =
    process.env.AI_TRANSLATION_PROOF_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.GEMINI_API_KEY ||
    process.env.FIREBASE_ADMIN_PRIVATE_KEY ||
    "";
  if (envSecret.trim().length >= 12) {
    return crypto.createHash("sha256").update(`polyglot_ai_proof_v1:${envSecret}`).digest("hex");
  }
  return FALLBACK_DEV_SECRET;
}

export function normalizeProofLineText(text: string): string {
  return String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}]+/gu, "")
    .trim();
}

export interface AiProofPayload {
  scope: "cinema" | "karaoke";
  itemKey: string;
  originalText: string;
  thaiTranslation: string;
  reading?: string;
  pinyin?: string;
  slangNote?: string;
}

function buildCanonicalPayload(p: AiProofPayload): string {
  return [
    "v1",
    p.scope,
    String(p.itemKey || "").trim(),
    normalizeProofLineText(p.originalText),
    String(p.thaiTranslation || "").trim(),
    String(p.reading || "").trim(),
    String(p.pinyin || "").trim(),
    String(p.slangNote || "").trim(),
  ].join("\u001f");
}

export function signAiTranslationProof(payload: AiProofPayload): string {
  const thai = String(payload.thaiTranslation || "").trim();
  if (!thai || /^[-–—.…\s]+$/.test(thai)) return "";
  const canonical = buildCanonicalPayload(payload);
  return crypto
    .createHmac("sha256", getAiProofSecret())
    .update(canonical, "utf8")
    .digest("base64url");
}

export function verifyAiTranslationProof(
  payload: AiProofPayload,
  proof: unknown
): boolean {
  if (typeof proof !== "string" || proof.length < 20 || proof.length > 120) {
    return false;
  }
  const expected = signAiTranslationProof(payload);
  if (!expected) return false;
  try {
    const a = Buffer.from(proof, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
