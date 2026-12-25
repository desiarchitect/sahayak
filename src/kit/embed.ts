/**
 * A stand-in embedder: no key, no download, same vector every time.
 *
 * It hashes three-letter pieces of each word, so "refnd" lands near "refund". It
 * knows spelling and no meaning: "money back" is not close to "refund". Swap in a
 * real embedding model behind this type, and re-embed the table when you do.
 */
export type Embedder = (text: string) => number[];

export const EMBEDDING_SIZE = 256;

export const hashingEmbedder: Embedder = (text) => {
  const vector = new Array<number>(EMBEDDING_SIZE).fill(0);
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    const padded = ` ${word} `;
    for (let i = 0; i + 3 <= padded.length; i += 1) {
      let hash = 2166136261; // FNV-1a
      for (const ch of padded.slice(i, i + 3)) {
        hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0;
      }
      vector[hash % EMBEDDING_SIZE] += 1;
    }
  }
  const length = Math.hypot(...vector);
  // Text with no letters has no direction. A tiny constant keeps cosine defined.
  return length === 0 ? vector.fill(1e-6) : vector.map((v) => v / length);
};
