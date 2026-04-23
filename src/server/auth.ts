import { Request, Response, NextFunction } from "express";
import { verifyIdToken, getAdminEmails, isFirebaseAdminConfigured } from "./firebaseAdmin.js";

export interface AuthenticatedRequest extends Request {
  uid?: string;
  email?: string;
  isAdmin?: boolean;
}

/**
 * Middleware: extract and verify Firebase ID token from Authorization header.
 * Attaches uid, email, isAdmin to the request object.
 */
export function authMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  // Skip auth for non-API routes
  if (!req.path.startsWith("/api/")) {
    return next();
  }

  // Skip auth for health check
  if (req.path === "/api/health") {
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Missing or invalid Authorization header" });
  }

  const idToken = authHeader.slice(7);

  const tryDevDecode = () => {
    if (process.env.NODE_ENV === "production") return null;
    if (isFirebaseAdminConfigured()) return null;

    try {
      const parts = idToken.split(".");
      if (parts.length < 2) return null;
      const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
      const payload = JSON.parse(payloadJson);
      const email = String(payload.email || "");
      const uid = String(payload.user_id || payload.sub || "");
      if (!email && !uid) return null;
      return { uid, email };
    } catch {
      return null;
    }
  };

  verifyIdToken(idToken)
    .then((decoded) => {
      if (!decoded) {
        const devDecoded = tryDevDecode();
        if (!devDecoded) {
          return res.status(401).json({ error: "Invalid or expired token" });
        }

        req.uid = devDecoded.uid;
        req.email = devDecoded.email;
        req.isAdmin = getAdminEmails().includes((devDecoded.email || "").toLowerCase());
        console.warn("[Auth] Firebase Admin not configured; using DEV-ONLY token decode.");
        return next();
      }

      req.uid = decoded.uid;
      req.email = decoded.email || "";
      req.isAdmin = getAdminEmails().includes((decoded.email || "").toLowerCase());
      next();
    })
    .catch(() => {
      return res.status(401).json({ error: "Authentication failed" });
    });
}

/**
 * Middleware: require admin role.
 */
export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.isAdmin) {
    return res.status(403).json({ error: "Admin access required" });
  }
  next();
}
