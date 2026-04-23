import express from "express";
import cors from "cors";
import { createServer as createViteServer } from "vite";
import path from "path";
import multer from "multer";
import net from "net";
import crypto from "crypto";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";
import { v4 as uuidv4 } from "uuid";
import rateLimit from "express-rate-limit";

import { PDFParse } from "pdf-parse";
import * as xlsx from "xlsx";
import * as mammoth from "mammoth";

import { initFirebaseAdmin, getAdminEmails } from "./src/server/firebaseAdmin.js";
import { authMiddleware, requireAdmin, AuthenticatedRequest } from "./src/server/auth.js";
import { initPinecone, upsertChunks, queryChunks, deleteDocChunks, getIndexStats } from "./src/server/vectorStore.js";
import { chunkText } from "./src/lib/rag.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Config ---
const MAX_UPLOAD_SIZE_MB = Number(process.env.MAX_UPLOAD_SIZE_MB || "25");
const MAX_UPLOAD_BYTES = MAX_UPLOAD_SIZE_MB * 1024 * 1024;
const MAX_PROMPT_LENGTH = Number(process.env.MAX_PROMPT_LENGTH || "4000");
const RATE_LIMIT_PER_MINUTE = Number(process.env.RATE_LIMIT_PER_MINUTE || "60");
const UNANSWERABLE = "I don't have enough information in the uploaded documents to answer that question.";
const PINECONE_VECTOR_DIMENSION = Number(process.env.PINECONE_DIMENSION || "0");

async function parsePdf(buffer: Buffer): Promise<{ text: string; numpages: number }> {
  const parser = new PDFParse({ data: buffer });
  try {
    const textResult = await parser.getText();
    return {
      text: textResult.text || "",
      numpages: textResult.total || 1,
    };
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (sample.includes(0)) return true;

  let controlChars = 0;
  for (const byte of sample) {
    // allow: tab(9), lf(10), cr(13)
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) controlChars++;
  }
  return sample.length > 0 && controlChars / sample.length > 0.15;
}

async function extractTextFromImageWithGemini(buffer: Buffer, mimeType: string): Promise<string> {
  if (!ai) throw new Error("Gemini not initialized");
  const response = await ai.models.generateContent({
    model: "gemini-2.0-flash",
    contents: [
      {
        role: "user" as const,
        parts: [
          {
            text:
              "Extract all readable text from this image. If there is no text, describe the image briefly in one paragraph.",
          },
          {
            inlineData: {
              data: buffer.toString("base64"),
              mimeType,
            },
          },
        ],
      },
    ],
    config: {
      temperature: 0,
    },
  });

  const rawTextFn = (response as any).text;
  const text = typeof rawTextFn === "function" ? rawTextFn() : rawTextFn || "";
  return String(text || "");
}

async function extractTextForIndexing(params: {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
}): Promise<{ text: string; metadata: Record<string, any>; pages?: number }> {
  const { buffer, originalname, mimetype } = params;
  const lowerMime = (mimetype || "application/octet-stream").toLowerCase();

  const baseMetadata: Record<string, any> = {
    name: originalname,
    type: lowerMime,
    sizeBytes: buffer.length,
  };

  // PDFs
  if (lowerMime === "application/pdf") {
    const data = await parsePdf(buffer);
    return {
      text: data.text || "",
      metadata: { ...baseMetadata, pages: data.numpages },
      pages: data.numpages,
    };
  }

  // DOCX
  if (lowerMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: result?.value || "",
      metadata: { ...baseMetadata, pages: 1 },
      pages: 1,
    };
  }

  // Spreadsheets / CSV
  if (
    lowerMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    lowerMime === "application/vnd.ms-excel" ||
    lowerMime === "text/csv" ||
    lowerMime.includes("spreadsheet") ||
    lowerMime.includes("excel")
  ) {
    const workbook = xlsx.read(buffer, { type: "buffer" });
    const allText: string[] = [];
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      allText.push(`--- Sheet: ${sheetName} ---\n${xlsx.utils.sheet_to_txt(sheet)}`);
    }
    return {
      text: allText.join("\n\n"),
      metadata: { ...baseMetadata, sheets: workbook.SheetNames.length },
    };
  }

  // Images: Gemini OCR if available (Gemini only)
  if (lowerMime.startsWith("image/")) {
    if (!useOllama && ai) {
      const ocr = await extractTextFromImageWithGemini(buffer, lowerMime).catch(() => "");
      const text = (ocr || "").trim();
      if (text) {
        return {
          text,
          metadata: { ...baseMetadata, extractedVia: "gemini-vision" },
        };
      }
    }

    const hash = sha256Hex(buffer);
    return {
      text: `Image file: ${originalname}\nMIME: ${lowerMime}\nSHA256: ${hash}`,
      metadata: { ...baseMetadata, sha256: hash, extractedVia: "metadata" },
    };
  }

  // Text-like files
  const isTextLike =
    lowerMime.startsWith("text/") ||
    lowerMime === "application/json" ||
    lowerMime === "application/xml" ||
    lowerMime.endsWith("+xml");

  if (isTextLike && !looksBinary(buffer)) {
    const text = buffer.toString("utf-8");
    return { text, metadata: baseMetadata };
  }

  // Any other binary: index safe placeholder so it never hard-fails.
  const hash = sha256Hex(buffer);
  return {
    text: `Binary file (no direct text extraction): ${originalname}\nMIME: ${lowerMime}\nSize: ${buffer.length} bytes\nSHA256: ${hash}`,
    metadata: { ...baseMetadata, sha256: hash, extractedVia: "metadata" },
  };
}

async function findAvailablePort(startPort: number, host: string, maxTries: number = 25): Promise<number> {
  for (let port = startPort; port < startPort + maxTries; port++) {
    const available = await new Promise<boolean>((resolve) => {
      const tester = net
        .createServer()
        .once("error", (err: any) => {
          if (err?.code === "EADDRINUSE" || err?.code === "EACCES") resolve(false);
          else resolve(false);
        })
        .once("listening", () => {
          tester.close(() => resolve(true));
        })
        .listen(port, host);
    });

    if (available) return port;
  }

  throw new Error(`No available port found starting at ${startPort} (tried ${maxTries} ports)`);
}

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "text/csv",
  "application/json",
  "text/plain",
  "text/markdown",
  "text/html",
  "text/xml",
  "application/xml",
]);

function normalizeUploadedFileType(originalName: string, mimetype: string | undefined) {
  const extension = path.extname(originalName || "").toLowerCase();
  const incoming = (mimetype || "").toLowerCase();

  const byExt: Record<string, string> = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".xls": "application/vnd.ms-excel",
    ".csv": "text/csv",
    ".json": "application/json",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".log": "text/plain",
    ".html": "text/html",
    ".htm": "text/html",
    ".xml": "text/xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
  };

  const inferred = byExt[extension];
  const isGeneric =
    !incoming ||
    incoming === "application/octet-stream" ||
    incoming === "binary/octet-stream" ||
    incoming === "application/zip";

  if (inferred && (isGeneric || !ALLOWED_MIME_TYPES.has(incoming))) {
    return { mimetype: inferred, extension };
  }
  return { mimetype: incoming || inferred || "application/octet-stream", extension };
}

function toZeroVector(dimension: number): number[] {
  if (!Number.isFinite(dimension) || dimension <= 0) return [];
  return Array.from({ length: dimension }, () => 0);
}

function normalizeEmbedding(embedding: any, dimension: number): number[] {
  if (!Array.isArray(embedding)) return [];
  const cleaned = embedding
    .map((v) => (typeof v === "number" && Number.isFinite(v) ? v : 0))
    .filter((v) => typeof v === "number");

  if (cleaned.length === 0) return [];
  if (!Number.isFinite(dimension) || dimension <= 0) return cleaned;

  if (cleaned.length === dimension) return cleaned;
  if (cleaned.length > dimension) return cleaned.slice(0, dimension);
  // pad with zeros
  return cleaned.concat(Array.from({ length: dimension - cleaned.length }, () => 0));
}

// --- Embedding helpers (dual provider) ---
const useOllama = process.env.USE_OLLAMA === "true";
const ollamaBaseUrl = process.env.OLLAMA_BASE_URL || "http://localhost:11434";
const ollamaChatModel = process.env.OLLAMA_CHAT_MODEL || "llama3.1";
const ollamaEmbedModel = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text";

let ai: GoogleGenAI | null = null;

function initGemini() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!useOllama && apiKey) {
    ai = new GoogleGenAI({ apiKey });
    console.log("[Gemini] Initialized.");
  } else if (!useOllama) {
    console.warn("[Gemini] GEMINI_API_KEY not set. LLM endpoints will fail.");
  }
}

async function getEmbedding(text: string): Promise<number[]> {
  if (useOllama) {
    const resp = await fetch(`${ollamaBaseUrl}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: ollamaEmbedModel, prompt: text }),
    });
    if (!resp.ok) throw new Error(`Ollama embed failed: ${resp.status}`);
    const data = await resp.json();
    return data.embedding;
  }

  if (!ai) throw new Error("Gemini not initialized");
  const result = await ai.models.embedContent({
    model: "gemini-embedding-2-preview",
    contents: [text],
  });
  const emb = result.embeddings?.[0]?.values;
  if (!emb) throw new Error("Empty embedding from Gemini");
  return emb;
}

async function getEmbeddingsBatch(texts: string[]): Promise<number[][]> {
  if (useOllama) {
    const results: number[][] = [];
    for (const t of texts) {
      results.push(await getEmbedding(t));
    }
    return results;
  }

  if (!ai) throw new Error("Gemini not initialized");
  const result = await ai.models.embedContent({
    model: "gemini-embedding-2-preview",
    contents: texts,
  });
  return (result.embeddings || []).map((e: any) => e.values as number[]);
}

async function chatWithLLM(
  systemInstruction: string,
  history: { role: string; content: string }[],
  userMessage: string
): Promise<string> {
  if (useOllama) {
    const messages = [
      { role: "system", content: systemInstruction },
      ...history.map((h) => ({
        role: h.role === "assistant" ? "assistant" : "user",
        content: h.content,
      })),
      { role: "user", content: userMessage },
    ];

    const resp = await fetch(`${ollamaBaseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ollamaChatModel,
        messages,
        stream: false,
        options: { temperature: 0.3 },
      }),
    });

    if (!resp.ok) throw new Error(`Ollama chat failed: ${resp.status}`);
    const data = await resp.json();
    return data.message?.content || "";
  }

  if (!ai) throw new Error("Gemini not initialized");

  const response = await ai.models.generateContent({
    model: "gemini-2.0-flash",
    contents: [
      ...history.map((h) => ({
        role: h.role === "assistant" ? ("model" as const) : ("user" as const),
        parts: [{ text: h.content }],
      })),
      { role: "user" as const, parts: [{ text: userMessage }] },
    ],
    config: {
      systemInstruction,
      temperature: 0.3,
    },
  });

  const rawTextFn = (response as any).text;
  return typeof rawTextFn === "function" ? rawTextFn() : rawTextFn || "";
}

// --- In-memory audit log (persists per server lifetime, use DB in production) ---
interface AuditEntry {
  id: string;
  userId: string;
  userEmail: string;
  question: string;
  answer: string;
  sources: { docName: string; page: string; score: number }[];
  confidenceScore: number;
  timestamp: string;
  feedback?: "like" | "dislike";
}

const auditLog: AuditEntry[] = [];

// ============================
// SERVER
// ============================
async function startServer() {
  const app = express();
  const requestedPort = Number(process.env.PORT || "3000");
  const PORT = await findAvailablePort(requestedPort, "0.0.0.0");
  const requestedHmrPort = Number(process.env.VITE_HMR_PORT || process.env.HMR_PORT || "24678");
  const HMR_PORT = await findAvailablePort(requestedHmrPort, "0.0.0.0");

  // --- Initialize services ---
  initFirebaseAdmin();
  initGemini();
  initPinecone();

  // --- Middleware ---
  const allowedOrigins = (process.env.ALLOWED_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
  app.use(
    cors({
      origin: allowedOrigins.length > 0 ? allowedOrigins : true,
      credentials: true,
    })
  );

  app.use(express.json({ limit: "50mb" }));

  app.get("/favicon.ico", (_req, res) => res.redirect(302, "/favicon.svg"));

  // Auth middleware for API routes
  // (Placed before rate-limit so we can key on uid when available.)
  app.use(authMiddleware as any);

  // Rate limiting
  // Apply strict limits only to expensive endpoints (chat/compare).
  // Admin indexing and stats should not be blocked during bulk uploads.
  const keyGenerator = (req: any) => (req.uid ? `uid:${req.uid}` : req.ip);

  const chatLimiter = rateLimit({
    windowMs: 60_000,
    max: RATE_LIMIT_PER_MINUTE,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    message: { error: "Too many requests. Please try again later." },
  });

  const adminLimiter = rateLimit({
    windowMs: 60_000,
    max: Number(process.env.ADMIN_RATE_LIMIT_PER_MINUTE || "300"),
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator,
    message: { error: "Too many requests. Please try again later." },
  });

  app.use("/api/chat", chatLimiter);
  app.use("/api/compare", chatLimiter);
  app.use("/api/index", adminLimiter);
  app.use("/api/documents", adminLimiter);

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  });

  // ============================
  // HEALTH CHECK
  // ============================
  app.get("/api/health", async (_req, res) => {
    const stats = await getIndexStats().catch(() => null);
    res.json({
      status: "ok",
      timestamp: new Date().toISOString(),
      services: {
        llm: useOllama ? "ollama" : ai ? "gemini" : "unconfigured",
        vectorStore: stats ? "pinecone" : "unavailable",
      },
      vectorStats: stats || null,
    });
  });

  // ============================
  // PARSE DOCUMENT
  // ============================
  app.post("/api/parse", upload.single("file"), async (req: any, res: any) => {
    try {
      if (!req.file) return res.status(400).json({ error: "No file uploaded" });

      const { buffer, originalname, mimetype: rawMimetype } = req.file;
      const { mimetype } = normalizeUploadedFileType(originalname, rawMimetype);

      const extracted = await extractTextForIndexing({ buffer, originalname, mimetype });
      const text = extracted.text || "";
      const metadata: any = extracted.metadata || { name: originalname, type: mimetype };

      if (!text.trim()) {
        return res.status(400).json({ error: "No extractable text found in the uploaded file." });
      }

      res.json({ text, metadata });
    } catch (error: any) {
      if (error?.name === "MulterError" && error?.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({ error: `File too large. Maximum size: ${MAX_UPLOAD_SIZE_MB}MB.` });
      }
      console.error("/api/parse error:", error);
      res.status(500).json({ error: "Failed to parse document." });
    }
  });

  // ============================
  // INDEX DOCUMENT (chunking + embedding + Pinecone upsert)
  // ============================
  app.post("/api/index", upload.single("file"), async (req: AuthenticatedRequest & any, res: any) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "Admin access required" });
      if (!req.file) return res.status(400).json({ error: "No file uploaded" });

      const { buffer, originalname, mimetype: rawMimetype } = req.file;
      const { mimetype } = normalizeUploadedFileType(originalname, rawMimetype);

      // 1. Parse
      const extracted = await extractTextForIndexing({ buffer, originalname, mimetype });
      const text = extracted.text || "";
      const pageCount = extracted.pages || 1;

      if (!text.trim()) {
        return res.status(400).json({ error: "No extractable text." });
      }

      // 2. Chunk
      const chunks = chunkText(text, 800, 150);
      if (chunks.length === 0) {
        return res.status(400).json({ error: "Document produced no indexable chunks." });
      }

      const docId = uuidv4();

      // 3. Embed in batches
      const batchSize = 20;
      const allChunkData: {
        content: string; embedding: number[];
        docId: string; docName: string; page: number | string; chunkIndex: number;
      }[] = [];

      for (let i = 0; i < chunks.length; i += batchSize) {
        const batch = chunks.slice(i, i + batchSize);
        let embeddings: any[] = [];
        try {
          embeddings = await getEmbeddingsBatch(batch);
        } catch (e) {
          // Fallback to per-chunk embedding if batch embed fails
          embeddings = [];
        }

        if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
          // Ensure we have an array aligned to the batch
          const fixed: any[] = new Array(batch.length).fill(undefined);
          if (Array.isArray(embeddings)) {
            for (let k = 0; k < Math.min(embeddings.length, batch.length); k++) fixed[k] = embeddings[k];
          }
          embeddings = fixed;
        }

        for (let j = 0; j < batch.length; j++) {
          const globalIndex = i + j;
          const estimatedPage = pageCount > 1
            ? Math.min(Math.floor((globalIndex / chunks.length) * pageCount) + 1, pageCount)
            : 1;

          // Ensure Pinecone always receives a valid vector.
          let embedding = normalizeEmbedding(embeddings[j], PINECONE_VECTOR_DIMENSION);
          if (embedding.length === 0) {
            try {
              embedding = normalizeEmbedding(await getEmbedding(batch[j]), PINECONE_VECTOR_DIMENSION);
            } catch {
              embedding = toZeroVector(PINECONE_VECTOR_DIMENSION);
            }
          }

          if (embedding.length === 0) {
            // If dimension is unknown and embedding failed, skip this chunk instead of crashing the whole document.
            continue;
          }

          allChunkData.push({
            content: batch[j],
            embedding,
            docId,
            docName: originalname,
            page: estimatedPage,
            chunkIndex: globalIndex,
          });
        }
      }

      if (allChunkData.length === 0) {
        return res.status(500).json({ error: "Failed to index document: embeddings could not be generated." });
      }

      // 4. Upsert to Pinecone
      const vectorIds = await upsertChunks(allChunkData);

      res.json({
        success: true,
        docId,
        docName: originalname,
        chunksIndexed: allChunkData.length,
        vectorIds: vectorIds.length,
      });
    } catch (error: any) {
      if (error?.name === "MulterError" && error?.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({ error: `File too large. Maximum size: ${MAX_UPLOAD_SIZE_MB}MB.` });
      }
      console.error("/api/index error:", error);
      res.status(500).json({ error: "Failed to index document: " + (error?.message || "Unknown error") });
    }
  });

  // ============================
  // DELETE DOCUMENT from vector store
  // ============================
  app.delete("/api/documents/:docId", async (req: AuthenticatedRequest, res: any) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "Admin access required" });

      const { docId } = req.params;
      await deleteDocChunks(docId);
      res.json({ success: true, deleted: docId });
    } catch (error: any) {
      console.error("/api/documents/:docId delete error:", error);
      res.status(500).json({ error: "Failed to delete document." });
    }
  });

  // ============================
  // VECTOR STORE STATS
  // ============================
  app.get("/api/stats", async (req: AuthenticatedRequest, res: any) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "Admin access required" });
      const stats = await getIndexStats();
      res.json({ stats });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to fetch stats." });
    }
  });

  // ============================
  // CHAT (RAG pipeline)
  // ============================
  app.post("/api/chat", async (req: AuthenticatedRequest, res: any) => {
    try {
      const { prompt, history, mode } = req.body as {
        prompt?: string;
        history?: { role: string; content: string }[];
        mode?: "auto" | "beginner" | "developer" | "interview";
      };

      if (!prompt || typeof prompt !== "string") {
        return res.status(400).json({ error: "Missing 'prompt'" });
      }
      if (prompt.length > MAX_PROMPT_LENGTH) {
        return res.status(400).json({ error: "Prompt too long." });
      }

      const safeHistory = Array.isArray(history) ? history.slice(-10) : [];
      const safeMode = mode || "auto";

      // --- Query reformulation: use conversation context to improve search ---
      let searchQuery = prompt;
      if (safeHistory.length > 0) {
        try {
          const reformulated = await chatWithLLM(
            "You are a search query optimizer. Given a conversation history and a new question, rewrite the question as a standalone search query that captures the full intent. Return ONLY the rewritten query, nothing else.",
            [],
            `Conversation:\n${safeHistory.slice(-4).map((h) => `${h.role}: ${h.content}`).join("\n")}\n\nNew question: ${prompt}\n\nRewritten search query:`
          );
          if (reformulated && reformulated.trim().length > 5) {
            searchQuery = reformulated.trim();
          }
        } catch {
          // Fall back to original prompt
        }
      }

      // --- Retrieve from Pinecone ---
      let queryEmbedding: number[];
      try {
        queryEmbedding = await getEmbedding(searchQuery);
      } catch (err) {
        return res.status(500).json({ error: "Failed to compute query embedding." });
      }

      const results = await queryChunks(queryEmbedding, 8);

      // --- Confidence scoring ---
      const CONFIDENCE_THRESHOLD = 0.5;
      const relevantResults = results.filter((r) => r.score >= CONFIDENCE_THRESHOLD);
      const avgScore = relevantResults.length > 0
        ? relevantResults.reduce((sum, r) => sum + r.score, 0) / relevantResults.length
        : 0;

      const confidenceScore = Math.round(avgScore * 100);

      if (relevantResults.length === 0) {
        const entry: AuditEntry = {
          id: uuidv4(),
          userId: req.uid || "unknown",
          userEmail: req.email || "unknown",
          question: prompt,
          answer: UNANSWERABLE,
          sources: [],
          confidenceScore: 0,
          timestamp: new Date().toISOString(),
        };
        auditLog.push(entry);

        return res.json({
          text: UNANSWERABLE,
          sources: [],
          confidenceScore: 0,
          retrievedChunks: 0,
        });
      }

      // --- Build context with citation markers ---
      const context = relevantResults
        .map((r, i) => `[Source ${i + 1}: ${r.metadata.docName}, Page ${r.metadata.page}]\n${r.content}`)
        .join("\n\n---\n\n");

      const sources = relevantResults.map((r) => ({
        docName: r.metadata.docName,
        page: r.metadata.page,
        score: Math.round(r.score * 100),
        chunkPreview: r.content.slice(0, 200) + (r.content.length > 200 ? "..." : ""),
      }));

      // --- Mode-specific instructions ---
      let modeInstruction = "";
      switch (safeMode) {
        case "beginner":
          modeInstruction = "Explain in very simple, everyday language. Use analogies. Avoid technical jargon.";
          break;
        case "developer":
          modeInstruction = "Give a detailed technical explanation. Include component names, data flows, and edge cases.";
          break;
        case "interview":
          modeInstruction = "Give a crisp, structured answer suitable for a technical interview. Include definition, key points, and flow.";
          break;
        default:
          modeInstruction = "Give a balanced, clear answer suitable for a professional audience.";
      }

      const systemInstruction = `You are NexusRAG, an Enterprise AI Knowledge Assistant that answers STRICTLY from the provided document context.

RULES:
1. Answer ONLY from the context below. If the answer isn't in the context, say so clearly.
2. Never invent information not present in the sources.
3. CITE your sources using [Source N] markers that correspond to the labeled context sections.
4. Format your response in clear Markdown with headings and bullet points where appropriate.
5. ${modeInstruction}

CONTEXT (YOUR ONLY SOURCE OF TRUTH):
${context}`;

      const answer = await chatWithLLM(systemInstruction, safeHistory, prompt);

      // --- Audit log ---
      const entry: AuditEntry = {
        id: uuidv4(),
        userId: req.uid || "unknown",
        userEmail: req.email || "unknown",
        question: prompt,
        answer,
        sources: sources.map((s) => ({ docName: s.docName, page: String(s.page), score: s.score })),
        confidenceScore,
        timestamp: new Date().toISOString(),
      };
      auditLog.push(entry);

      res.json({
        text: answer,
        sources,
        confidenceScore,
        retrievedChunks: relevantResults.length,
      });
    } catch (error: any) {
      console.error("/api/chat error:", error);
      res.status(500).json({ error: "Failed to generate response." });
    }
  });

  // ============================
  // DOCUMENT COMPARISON
  // ============================
  app.post("/api/compare", upload.array("files", 2), async (req: AuthenticatedRequest & any, res: any) => {
    try {
      if (!req.files || req.files.length !== 2) {
        return res.status(400).json({ error: "Please upload exactly 2 files to compare." });
      }

      const texts: string[] = [];
      const names: string[] = [];

      for (const file of req.files) {
        const { buffer, originalname, mimetype: rawMimetype } = file;
        const { mimetype } = normalizeUploadedFileType(originalname, rawMimetype);
        let text = "";

        if (mimetype === "application/pdf") {
          const data = await parsePdf(buffer);
          text = data.text || "";
        } else if (mimetype === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
          const result = await mammoth.extractRawText({ buffer });
          text = result?.value || "";
        } else {
          text = buffer.toString("utf-8");
        }

        texts.push(text);
        names.push(originalname);
      }

      if (!texts[0].trim() || !texts[1].trim()) {
        return res.status(400).json({ error: "One or both files have no extractable text." });
      }

      // Truncate to avoid token limits
      const maxLen = 15000;
      const doc1 = texts[0].slice(0, maxLen);
      const doc2 = texts[1].slice(0, maxLen);

      const systemPrompt = `You are a document comparison expert. Compare the two documents below and provide:

1. **Summary of Changes**: What key content was added, removed, or modified.
2. **Detailed Differences**: Section-by-section comparison.
3. **Impact Assessment**: What the changes mean in practice.

Format in clear Markdown. Be specific about what changed.

DOCUMENT A: "${names[0]}"
${doc1}

---

DOCUMENT B: "${names[1]}"
${doc2}`;

      const comparison = await chatWithLLM(systemPrompt, [], "Compare these two documents and highlight all differences.");

      res.json({ comparison, documents: names });
    } catch (error: any) {
      console.error("/api/compare error:", error);
      res.status(500).json({ error: "Failed to compare documents." });
    }
  });

  // ============================
  // AUDIT LOG
  // ============================
  app.get("/api/audit", async (req: AuthenticatedRequest, res: any) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "Admin access required" });

      const { limit: limitStr, offset: offsetStr } = req.query as any;
      const limitN = Math.min(Number(limitStr) || 50, 200);
      const offset = Number(offsetStr) || 0;

      const sorted = [...auditLog].reverse();
      const page = sorted.slice(offset, offset + limitN);

      res.json({
        entries: page,
        total: auditLog.length,
        limit: limitN,
        offset,
      });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to fetch audit log." });
    }
  });

  // ============================
  // AUDIT EXPORT (CSV)
  // ============================
  app.get("/api/audit/export", async (req: AuthenticatedRequest, res: any) => {
    try {
      if (!req.isAdmin) return res.status(403).json({ error: "Admin access required" });

      const headers = ["ID", "Timestamp", "User Email", "Question", "Answer", "Sources", "Confidence", "Feedback"];
      const rows = auditLog.map((e) => [
        e.id,
        e.timestamp,
        e.userEmail,
        `"${e.question.replace(/"/g, '""')}"`,
        `"${e.answer.replace(/"/g, '""').slice(0, 500)}"`,
        `"${e.sources.map((s) => `${s.docName} p.${s.page}`).join("; ")}"`,
        `${e.confidenceScore}%`,
        e.feedback || "",
      ]);

      const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");

      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename=nexusrag-audit-${Date.now()}.csv`);
      res.send(csv);
    } catch (error: any) {
      res.status(500).json({ error: "Failed to export audit log." });
    }
  });

  // ============================
  // FEEDBACK
  // ============================
  app.post("/api/feedback", async (req: AuthenticatedRequest, res: any) => {
    try {
      const { auditId, type } = req.body as { auditId?: string; type?: "like" | "dislike" };
      if (!auditId || !type) return res.status(400).json({ error: "Missing auditId or type" });

      const entry = auditLog.find((e) => e.id === auditId);
      if (entry) {
        entry.feedback = type;
      }

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to save feedback." });
    }
  });

  // ============================
  // ROLE CHECK
  // ============================
  app.get("/api/me", async (req: AuthenticatedRequest, res: any) => {
    res.json({
      uid: req.uid,
      email: req.email,
      isAdmin: req.isAdmin,
    });
  });

  // ============================
  // Error handler
  // ============================
  app.use((err: any, _req: any, res: any, _next: any) => {
    console.error("Unhandled error:", err);
    res.status(500).json({ error: "Internal server error." });
  });

  // ============================
  // Vite / static serving
  // ============================
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { port: HMR_PORT },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // ============================
  // Start & graceful shutdown
  // ============================
  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`\n🚀 NexusRAG v2.0 running on http://localhost:${PORT}`);
    console.log(`   LLM: ${useOllama ? "Ollama" : "Gemini"}`);
    console.log(`   Vector Store: Pinecone\n`);
    if (process.env.NODE_ENV !== "production") {
      console.log(`   Vite HMR WS: ws://localhost:${HMR_PORT}`);
    }
  });

  const shutdown = (signal: string) => {
    console.log(`\n${signal} received. Shutting down gracefully...`);
    server.close(() => {
      console.log("Server closed.");
      process.exit(0);
    });
    // Force exit after 10s
    setTimeout(() => process.exit(1), 10000);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  server.on("error", (err: any) => {
    if (err.code === "EADDRINUSE") {
      console.error(`Port ${PORT} already in use.`);
    } else {
      console.error("Server error:", err);
    }
  });
}

startServer();
