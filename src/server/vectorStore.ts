import { Pinecone, Index } from "@pinecone-database/pinecone";
import { v4 as uuidv4 } from "uuid";

export interface ChunkRecord {
  id: string;
  docId: string;
  content: string;
  metadata: {
    docName: string;
    page: number | string;
    chunkIndex: number;
  };
}

export interface QueryResult {
  id: string;
  score: number;
  content: string;
  metadata: {
    docId: string;
    docName: string;
    page: number | string;
    chunkIndex: number;
  };
}

let pinecone: Pinecone | null = null;
let index: Index | null = null;

export function initPinecone() {
  const apiKey = process.env.PINECONE_API_KEY;
  if (!apiKey) {
    console.warn("[Pinecone] PINECONE_API_KEY not set — vector store disabled.");
    return;
  }

  pinecone = new Pinecone({ apiKey });
  const indexName = process.env.PINECONE_INDEX_NAME || "nexusrag";
  index = pinecone.index(indexName);
  console.log(`[Pinecone] Connected to index: ${indexName}`);

  // Try to fetch dimension from index stats if not set
  if (!process.env.PINECONE_DIMENSION) {
    try {
      const stats = await index.describeIndexStats();
      if (stats && typeof stats.dimension === "number" && stats.dimension > 0) {
        process.env.PINECONE_DIMENSION = String(stats.dimension);
        console.log(`[Pinecone] Auto-detected dimension: ${stats.dimension}`);
      }
    } catch (e) {
      console.warn("[Pinecone] Could not auto-detect dimension:", e);
    }
  }}

export function getPineconeIndex(): Index | null {
  return index;
}

/**
 * Upsert chunks with their embeddings into Pinecone.
 */
export async function upsertChunks(
  chunks: { content: string; embedding: number[]; docId: string; docName: string; page: number | string; chunkIndex: number }[]
) {
  if (!index) throw new Error("Pinecone not initialized");

  // Ensure we have a valid dimension; if not, reject early to avoid silent failures.
  const expectedDim = Number(process.env.PINECONE_DIMENSION || "0");
  if (!expectedDim || expectedDim <= 0) {
    throw new Error("PINECONE_DIMENSION is not configured or invalid; cannot upsert vectors.");
  }

  // Filter out any chunks whose embeddings are missing or have the wrong size.
  const validChunks = chunks.filter((c) => {
    if (!Array.isArray(c.embedding) || c.embedding.length !== expectedDim) {
      console.warn(
        `[Pinecone] Skipping chunk ${c.chunkIndex} of doc ${c.docName} due to invalid embedding size.`
      );
      return false;
    }
    return true;
  });

  if (validChunks.length === 0) {
    console.warn("[Pinecone] No valid chunks to upsert after filtering.");
    return [];
  }

  const vectors = validChunks.map((chunk) => ({
    id: uuidv4(),
    values: chunk.embedding,
    metadata: {
      docId: chunk.docId,
      docName: chunk.docName,
      content: chunk.content.slice(0, 35000), // Pinecone metadata limit ~40KB
      page: String(chunk.page),
      chunkIndex: chunk.chunkIndex,
    },
  }));

  // Pinecone upsert in batches of 100 with error handling.
  const batchSize = 100;
  for (let i = 0; i < vectors.length; i += batchSize) {
    const batch = vectors.slice(i, i + batchSize);
    try {
      await index.upsert({ records: batch });
    } catch (e) {
      console.error(`[Pinecone] Upsert batch failed at offset ${i}:`, e);
      // Continue with remaining batches to avoid total failure.
    }
  }

  return vectors.map((v) => v.id);
}

/**
 * Query Pinecone for similar chunks.
 */
export async function queryChunks(
  embedding: number[],
  topK: number = 5,
  filter?: Record<string, any>
): Promise<QueryResult[]> {
  if (!index) throw new Error("Pinecone not initialized");

  const result = await index.query({
    vector: embedding,
    topK,
    includeMetadata: true,
    filter,
  });

  return (result.matches || []).map((match) => ({
    id: match.id,
    score: match.score ?? 0,
    content: (match.metadata?.content as string) || "",
    metadata: {
      docId: (match.metadata?.docId as string) || "",
      docName: (match.metadata?.docName as string) || "",
      page: (match.metadata?.page as string) || "N/A",
      chunkIndex: Number(match.metadata?.chunkIndex ?? 0),
    },
  }));
}

/**
 * Delete all chunks belonging to a specific document.
 */
export async function deleteDocChunks(docId: string) {
  if (!index) throw new Error("Pinecone not initialized");

  // Use metadata filter to delete by docId
  await index.deleteMany({
    filter: {
      docId: { $eq: docId },
    },
  });
}

/**
 * Get stats about the index.
 */
export async function getIndexStats() {
  if (!index) return null;
  return await index.describeIndexStats();
}
