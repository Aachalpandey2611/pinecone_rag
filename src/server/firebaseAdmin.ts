import admin from "firebase-admin";
import fs from "fs";
import path from "path";

let initialized = false;
let credentialConfigured = false;

export function initFirebaseAdmin() {
  if (initialized) return;

  const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  if (serviceAccountPath && fs.existsSync(path.resolve(serviceAccountPath))) {
    const serviceAccount = JSON.parse(fs.readFileSync(path.resolve(serviceAccountPath), "utf-8"));
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
    credentialConfigured = true;
    console.log("[Firebase Admin] Initialized with service account file.");
  } else if (projectId && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
      }),
    });
    credentialConfigured = true;
    console.log("[Firebase Admin] Initialized with env credentials.");
  } else {
    console.warn(
      "[Firebase Admin] No credentials configured. Server-side auth verification will be skipped. Set FIREBASE_SERVICE_ACCOUNT_PATH or individual env vars."
    );
    // Initialize without credentials for local dev
    if (!admin.apps.length) {
      admin.initializeApp();
    }
    credentialConfigured = false;
  }

  initialized = true;
}

export function isFirebaseAdminConfigured(): boolean {
  return credentialConfigured;
}

/**
 * Verify a Firebase ID token and return decoded claims.
 * Returns null if verification fails or no admin SDK is configured.
 */
export async function verifyIdToken(idToken: string): Promise<admin.auth.DecodedIdToken | null> {
  try {
    const decoded = await admin.auth().verifyIdToken(idToken);
    return decoded;
  } catch (err) {
    return null;
  }
}

export function getAdminEmails(): string[] {
  const raw = process.env.ADMIN_EMAILS || "";
  return raw
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
