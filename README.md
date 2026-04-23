# NexusRAG v2.0 — Enterprise AI Knowledge Assistant

Production-ready RAG chatbot with **Pinecone vector search**, **citation-grounded answers**, **confidence scoring**, **document comparison**, and **audit trail export**.

## Features

### Core RAG Pipeline
- **Smart Chunking** — Paragraph/sentence-aware text splitting with configurable overlap
- **Pinecone Vector Store** — Persistent, scalable vector storage (replaces in-memory Firestore chunks)
- **Conversation-Aware Search** — Query reformulation using chat history for better retrieval
- **Citation Highlighting** — Every answer shows source documents, pages, and match scores
- **Confidence Scoring** — Visual confidence badge (High/Medium/Low) on every response

### Document Management
- **Multi-format Upload** — PDF, DOCX, XLSX, CSV, JSON, TXT, Markdown
- **Batch Indexing** — Upload and index multiple files with progress tracking
- **Document Deletion** — Remove documents from vector store by ID
- **All sheets parsed** — XLSX files index all sheets, not just the first

### Document Comparison
- Upload two versions of any document and get AI-generated diff analysis
- Shows what was added, removed, modified with impact assessment

### Audit & Compliance
- Full Q&A audit trail with timestamps, user info, sources, confidence
- CSV export for compliance reporting
- Feedback tracking (thumbs up/down per answer)

### Security
- **Server-side auth** — Firebase Admin SDK verifies ID tokens (no client-side trust)
- **Server-side role management** — Admin emails configured via env var, not hardcoded in client
- **No API keys exposed** — Gemini key stays server-side, removed from Vite client bundle
- **CORS lockdown** — Configurable allowed origins
- **Rate limiting** — Per-minute request throttling
- **Input validation** — File size limits, prompt length limits, MIME type whitelist

### Architecture
- **Dual LLM support** — Gemini (cloud) or Ollama (local) — switch via env var
- **React Error Boundaries** — Component crashes don't take down the app
- **Graceful shutdown** — SIGTERM/SIGINT handling
- **Health check endpoint** — `/api/health` reports service status

---

## Quick Start

### Prerequisites
- Node.js 18+
- A [Pinecone](https://www.pinecone.io/) account (free tier works)
- A [Google AI Studio](https://aistudio.google.com/) API key (for Gemini)
- A Firebase project with Authentication and Firestore enabled

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment
```bash
cp .env.example .env
```

Edit `.env` with your keys:
```
GEMINI_API_KEY=your_key
PINECONE_API_KEY=your_key
PINECONE_INDEX_NAME=nexusrag
ADMIN_EMAILS=your_email@gmail.com
```

### 3. Create Pinecone index
Go to [Pinecone Console](https://app.pinecone.io/) and create an index:
- **Name**: `nexusrag` (or whatever you set in env)
- **Dimensions**: `3072` (for Gemini embeddings) or `768` (for Ollama/nomic)
- **Metric**: `cosine`

### 4. Firebase setup
- Enable Google sign-in in Firebase Console → Authentication
- Deploy Firestore rules: `firebase deploy --only firestore:rules`
- (Optional) Download service account JSON for server-side auth verification

### 5. Run
```bash
npm run dev
```

Open `http://localhost:3000`

---

## API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/api/health` | No | Service status + vector stats |
| GET | `/api/me` | Yes | Current user info + admin status |
| POST | `/api/parse` | Yes | Parse a file, return text |
| POST | `/api/index` | Admin | Parse + chunk + embed + upsert to Pinecone |
| DELETE | `/api/documents/:docId` | Admin | Delete doc vectors from Pinecone |
| GET | `/api/stats` | Admin | Pinecone index statistics |
| POST | `/api/chat` | Yes | RAG query with citations + confidence |
| POST | `/api/compare` | Yes | Compare two uploaded documents |
| GET | `/api/audit` | Admin | Fetch audit log entries |
| GET | `/api/audit/export` | Admin | Download audit log as CSV |
| POST | `/api/feedback` | Yes | Submit thumbs up/down on an answer |

---

## Project Structure

```
├── server.ts                    # Express server — all API routes
├── src/
│   ├── App.tsx                  # Root component with auth + routing
│   ├── main.tsx                 # React entry point
│   ├── index.css                # Tailwind + custom styles
│   ├── firebase.ts              # Firebase client config
│   ├── components/
│   │   ├── ChatInterface.tsx    # Chat UI with citations + confidence
│   │   ├── AdminPanel.tsx       # Upload, compare, audit tabs
│   │   ├── Scene3D.tsx          # 3D background animation
│   │   └── ErrorBoundary.tsx    # React error boundary
│   ├── lib/
│   │   ├── api.ts               # Authenticated fetch wrapper
│   │   └── rag.ts               # Chunking + cosine similarity
│   └── server/
│       ├── auth.ts              # Auth middleware
│       ├── firebaseAdmin.ts     # Firebase Admin SDK init
│       └── vectorStore.ts       # Pinecone operations
├── .env.example                 # All config vars documented
├── package.json
├── vite.config.ts
├── tsconfig.json
├── firestore.rules
└── index.html
```

---

## Using Ollama (Local LLM)

To use Ollama instead of Gemini:

```env
USE_OLLAMA=true
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_CHAT_MODEL=llama3.1
OLLAMA_EMBED_MODEL=nomic-embed-text
PINECONE_DIMENSION=768
```

Make sure your Pinecone index dimensions match the embedding model (768 for nomic-embed-text).

---

## Production Deployment

```bash
npm run build
NODE_ENV=production node --loader tsx server.ts
```

Set `ALLOWED_ORIGINS` to your production domain for CORS security.

---

## What Changed from v1.0

| Area | v1.0 | v2.0 |
|------|------|------|
| Vector Store | Firestore (all chunks in memory) | Pinecone (scalable, persistent) |
| Auth | Client-side role check, hardcoded email | Server-side Firebase Admin verification |
| API Key | Exposed in Vite client bundle | Server-side only |
| Chunking | Basic character split | Paragraph/sentence-aware with overlap |
| Search | Fetch all chunks, cosine in browser | Pinecone ANN search server-side |
| Citations | Basic filename | Doc name, page, score, expandable preview |
| Confidence | None | Score badge with low-confidence warnings |
| Query | Direct embedding | Conversation-aware query reformulation |
| Comparison | None | Side-by-side document diff analysis |
| Audit | None | Full trail with CSV export |
| Error Handling | None | Error boundaries, graceful shutdown |
| CORS | Open to all | Configurable allowed origins |
