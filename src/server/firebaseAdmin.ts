import fs from "fs";
import path from "path";
import { initializeApp, applicationDefault, getApps, getApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";

export interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

let cachedConfig: FirebaseAppletConfig | null = null;
let cachedDb: Firestore | null | undefined = undefined;

const REMIX_PROJECT_PLACEHOLDER = "remixed-project-id";
const REMIX_DB_PLACEHOLDER = "remixed-firestore-database-id";

/**
 * Reads projectId and firestoreDatabaseId from firebase-applet-config.json (single source of truth).
 */
export function getFirebaseAppletConfig(): FirebaseAppletConfig {
  if (cachedConfig) return cachedConfig;

  let projectId = "";
  let firestoreDatabaseId = "";

  try {
    const configPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
      if (parsed?.projectId && typeof parsed.projectId === "string") {
        projectId = parsed.projectId.trim();
      }
      if (parsed?.firestoreDatabaseId && typeof parsed.firestoreDatabaseId === "string") {
        firestoreDatabaseId = parsed.firestoreDatabaseId.trim();
      }
    }
  } catch (err) {
    console.warn("[FirebaseAdmin] Could not read firebase-applet-config.json:", err);
  }

  if (!projectId && process.env.FIREBASE_PROJECT_ID?.trim()) {
    projectId = process.env.FIREBASE_PROJECT_ID.trim();
  }
  if (!firestoreDatabaseId && process.env.FIRESTORE_DATABASE_ID?.trim()) {
    firestoreDatabaseId = process.env.FIRESTORE_DATABASE_ID.trim();
  }

  cachedConfig = {
    projectId,
    firestoreDatabaseId,
  };
  return cachedConfig;
}

/**
 * Returns the default Firebase Admin App (guarded singleton with Application Default Credentials).
 */
export function getAdminApp(): App | null {
  const { projectId } = getFirebaseAppletConfig();
  if (!projectId || projectId === REMIX_PROJECT_PLACEHOLDER) {
    console.warn("[FirebaseAdmin] Skipping Admin SDK init: valid projectId not configured.");
    return null;
  }

  try {
    const defaultExisting = getApps().find((a) => a.name === "[DEFAULT]");
    if (defaultExisting) {
      return getApp();
    }
    return initializeApp({
      credential: applicationDefault(),
      projectId,
    });
  } catch (err: any) {
    console.warn("[FirebaseAdmin] Admin App initialization failed:", err?.message || err);
    return null;
  }
}

/**
 * Returns the Firebase Admin Firestore client connected explicitly to the app's Named Database.
 */
export function getAdminFirestore(): Firestore | null {
  if (cachedDb !== undefined) return cachedDb;

  const { projectId, firestoreDatabaseId } = getFirebaseAppletConfig();
  if (
    !projectId ||
    projectId === REMIX_PROJECT_PLACEHOLDER ||
    firestoreDatabaseId === REMIX_DB_PLACEHOLDER
  ) {
    console.warn("[FirebaseAdmin] Firestore Admin not initialized due to missing/placeholder config.");
    cachedDb = null;
    return null;
  }

  const adminApp = getAdminApp();
  if (!adminApp) {
    cachedDb = null;
    return null;
  }

  try {
    const dbInstance =
      firestoreDatabaseId && firestoreDatabaseId !== "(default)"
        ? getFirestore(adminApp, firestoreDatabaseId)
        : getFirestore(adminApp);

    // Ignore undefined properties safely when writing partial objects
    try {
      dbInstance.settings({ ignoreUndefinedProperties: true });
    } catch {
      // settings() may only be called once before first use; safe to ignore if already set
    }

    cachedDb = dbInstance;
    console.log(
      `[FirebaseAdmin] Connected to Firestore project="${projectId}" database="${firestoreDatabaseId || "(default)"}".`
    );
    return cachedDb;
  } catch (err: any) {
    console.warn("[FirebaseAdmin] getFirestore failed:", err?.message || err);
    cachedDb = null;
    return null;
  }
}

/**
 * Non-blocking startup connectivity probe so missing IAM roles (roles/datastore.user) are visible immediately in server logs.
 */
export async function verifyAdminFirestoreConnectivity(): Promise<boolean> {
  const db = getAdminFirestore();
  if (!db) return false;
  try {
    await db.doc("test/connection").get();
    console.log("[FirebaseAdmin] Named Firestore database connectivity verified.");
    return true;
  } catch (err: any) {
    const msg = String(err?.message || err || "");
    if (msg.includes("PERMISSION_DENIED") || err?.code === 7) {
      console.warn(
        "[FirebaseAdmin] PERMISSION_DENIED on Named Firestore DB. Ensure the runtime service account has IAM role 'roles/datastore.user' on project '" +
          getFirebaseAppletConfig().projectId +
          "'."
      );
    } else {
      console.warn("[FirebaseAdmin] Firestore startup connectivity check warning:", msg);
    }
    return false;
  }
}
