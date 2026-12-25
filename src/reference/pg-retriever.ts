/**
 * Milestone 10 (reference): hybrid search in Postgres, one tenant at a time.
 * The WHERE clause and row-level security each hold on their own.
 */
import type { RetrieveQuery, RetrievedChunk, Retriever } from '../stable-interfaces.ts';
import type { Db } from '../kit/db.ts';
import type { Embedder } from '../kit/embed.ts';

/** Reciprocal rank fusion. 60 is the usual constant: it softens the top ranks. */
const HYBRID_SQL = `
WITH keyword AS (
  SELECT chunk_id,
         row_number() OVER (ORDER BY
           to_tsvector('simple', regexp_replace(split_part(source_uri, '/', -1), '[.][^.]+$', '')) @@ q DESC,
           ts_rank(search_ts, q) DESC, chunk_id) AS place
  FROM sahayak_chunk, to_tsquery('simple', $2) AS q
  WHERE tenant_id = $1 AND search_ts @@ q
  ORDER BY place LIMIT 20
), nearest AS (
  SELECT chunk_id,
         row_number() OVER (ORDER BY embedding <=> $3::vector, chunk_id) AS place
  FROM sahayak_chunk
  WHERE tenant_id = $1
  ORDER BY place LIMIT 20
)
SELECT c.chunk_id, c.body, c.source_uri, c.tenant_id,
       coalesce(1.0 / (60 + k.place), 0) + coalesce(1.0 / (60 + n.place), 0) AS score
FROM sahayak_chunk c
LEFT JOIN keyword k USING (chunk_id)
LEFT JOIN nearest n USING (chunk_id)
WHERE c.tenant_id = $1 AND (k.chunk_id IS NOT NULL OR n.chunk_id IS NOT NULL)
ORDER BY score DESC, c.chunk_id
LIMIT $4`;

export class PgRetriever implements Retriever {
  private db: Db;
  private embed: Embedder;
  constructor(db: Db, embed: Embedder) {
    this.db = db;
    this.embed = embed;
  }

  async retrieve(query: RetrieveQuery): Promise<RetrievedChunk[]> {
    const tenantId = query.tenantId?.trim();
    if (!tenantId) throw new Error('REFUSE_RETRIEVE: tenantId is required');

    // Any matching word counts. Letters and digits only, so to_tsquery always parses.
    const words = query.text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const anyWord = [...new Set(words)].join(' | ');

    const rows = await this.db.tx(async (sql) => {
      // `true` keeps the setting inside this transaction, so the next customer on
      // this pooled connection does not inherit it.
      await sql(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      return sql(HYBRID_SQL, [
        tenantId,
        anyWord,
        JSON.stringify(this.embed(query.text)),
        query.topK,
      ]);
    });

    return rows.map((r) => ({
      id: String(r.chunk_id),
      text: String(r.body),
      source: String(r.source_uri),
      score: Number(r.score),
      metadata: { tenantId: r.tenant_id },
    }));
  }
}
