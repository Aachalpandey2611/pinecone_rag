/**
 * Smart recursive text chunker with overlap.
 * Splits on paragraph > sentence > word boundaries for cleaner chunks.
 */
export function chunkText(
  text: string,
  chunkSize: number = 800,
  overlap: number = 150
): string[] {
  if (!text || !text.trim()) return [];

  const chunks: string[] = [];
  const cleanText = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // Split into paragraphs first
  const paragraphs = cleanText.split(/\n\s*\n/).filter((p) => p.trim().length > 0);

  let currentChunk = "";

  for (const para of paragraphs) {
    const trimmed = para.trim();

    // If adding this paragraph exceeds chunk size, save current and start new
    if (currentChunk.length + trimmed.length > chunkSize && currentChunk.length > 0) {
      chunks.push(currentChunk.trim());

      // Keep overlap from end of current chunk
      const overlapText = currentChunk.slice(-overlap);
      const overlapBreak = overlapText.indexOf(" ");
      currentChunk = overlapBreak > 0 ? overlapText.slice(overlapBreak + 1) : overlapText;
    }

    // If a single paragraph is larger than chunk size, split by sentences
    if (trimmed.length > chunkSize) {
      const sentences = trimmed.match(/[^.!?]+[.!?]+\s*/g) || [trimmed];

      for (const sentence of sentences) {
        if (currentChunk.length + sentence.length > chunkSize && currentChunk.length > 0) {
          chunks.push(currentChunk.trim());
          const overlapText = currentChunk.slice(-overlap);
          const overlapBreak = overlapText.indexOf(" ");
          currentChunk = overlapBreak > 0 ? overlapText.slice(overlapBreak + 1) : overlapText;
        }
        currentChunk += sentence;
      }
    } else {
      currentChunk += (currentChunk ? "\n\n" : "") + trimmed;
    }
  }

  // Push remaining
  if (currentChunk.trim().length > 0) {
    chunks.push(currentChunk.trim());
  }

  // Filter out very small chunks (noise)
  return chunks.filter((c) => c.length > 30);
}

/**
 * Cosine similarity between two vectors.
 */
export function cosineSimilarity(v1: number[], v2: number[]): number {
  let dot = 0;
  let mag1 = 0;
  let mag2 = 0;
  for (let i = 0; i < v1.length; i++) {
    dot += v1[i] * v2[i];
    mag1 += v1[i] * v1[i];
    mag2 += v2[i] * v2[i];
  }
  const denom = Math.sqrt(mag1) * Math.sqrt(mag2);
  return denom === 0 ? 0 : dot / denom;
}
