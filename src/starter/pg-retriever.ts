/**
 * Milestone 10: hybrid search in Postgres, one tenant at a time.
 * Your SQL rules go in db/starter-rules.sql.
 *
 * TODO:
 * - Refuse an empty tenantId, as in milestone 2.
 * - Inside db.tx: set_config('app.tenant_id', tenantId, true), then query. With
 *   `false` the tenant stays on the pooled connection for the next customer.
 * - Filter by tenant_id in the SQL too. Two locks, in case one is left open.
 * - Two rankings: words (search_ts @@ to_tsquery('simple', 'emi | bounce')) and
 *   vectors (embedding <=> $1::vector, passed as JSON.stringify(this.embed(text))).
 *   Join them with reciprocal rank fusion: 1/(60 + place) from each, added up.
 * - Pass every value as a parameter. to_tsquery fails on stray punctuation, so
 *   keep letters and digits only.
 */
import type { RetrieveQuery, RetrievedChunk, Retriever } from '../stable-interfaces.ts';
import type { Db } from '../kit/db.ts';
import type { Embedder } from '../kit/embed.ts';

export class PgRetriever implements Retriever {
  private db: Db;
  private embed: Embedder;
  constructor(db: Db, embed: Embedder) {
    this.db = db;
    this.embed = embed;
  }

  async retrieve(query: RetrieveQuery): Promise<RetrievedChunk[]> {
    // BUG: no tenant, no ranking.
    void this.embed;
    const rows = await this.db.tx((sql) =>
      sql('SELECT chunk_id, body, source_uri, tenant_id FROM sahayak_chunk LIMIT $1', [query.topK])
    );
    return rows.map((r) => ({
      id: String(r.chunk_id),
      text: String(r.body),
      source: String(r.source_uri),
      score: 0,
      metadata: { tenantId: r.tenant_id },
    }));
  }
}
