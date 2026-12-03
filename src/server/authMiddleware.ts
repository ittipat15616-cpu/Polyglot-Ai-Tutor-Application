import type { Request, Response, NextFunction } from "express";
import { initializeApp, getApps, type App } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { getFirebaseAppletConfig } from "./firebaseAdmin";

const AUTH_APP_NAME = "polyglot-auth-verifier";

function getAuthVerifierApp(): App {
  const existing = getApps().find((a) => a.name === AUTH_APP_NAME);
  if (existing) return existing;
  const { projectId } = getFirebaseAppletConfig();
  return initializeApp({ projectId: projectId || "polyglot-ai-tuto" }, AUTH_APP_NAME);
}

export interface VerifiedAuthUser {
  uid: string;
  email?: string;
  name?: string;
  emailVerified: boolean;
}

/**
 * Verifies a Firebase Auth ID token using Firebase Admin (public Google x509 certs, no private credentials needed).
 */
export async function verifyFirebaseIdToken(
  rawToken: string | null | undefined
): Promise<VerifiedAuthUser | null> {
  if (!rawToken || typeof rawToken !== "string") return null;
  const token = rawToken.replace(/^Bearer\s+/i, "").trim();
  if (token.length < 20) return null;

  try {
    const decoded: DecodedIdToken = await getAuth(getAuthVerifierApp()).verifyIdToken(token);
    if (!decoded?.uid) return null;
    return {
      uid: decoded.uid,
      email: decoded.email,
      name: decoded.name,
      emailVerified: Boolean(decoded.email_verified),
    };
  } catch (err: any) {
    console.warn("[AuthMiddleware] Token verification failed:", err?.code || err?.message || err);
    return null;
  }
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return null;
}

/**
 * Express middleware that requires a valid Firebase Google sign-in token
 * before any endpoint using a Gemini API Key (BYOK or Server key) can execute.
 */
export async function requireFirebaseAuth(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if ((req as any).authUser?.uid) {
    return next();
  }
  const token = extractBearerToken(req);
  const user = await verifyFirebaseIdToken(token);
  if (!user) {
    return res.status(401).json({
      authRequired: true,
      error: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้งานฟีเจอร์ AI และ API Key (BYOK)",
      message: "กรุณาเข้าสู่ระบบด้วยบัญชี Google ก่อนใช้งานฟีเจอร์ AI และ API Key (BYOK)",
    });
  }
  (req as any).authUser = user;
  next();
}
