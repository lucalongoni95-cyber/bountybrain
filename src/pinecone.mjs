// Sprites connector gateway discovery + Pinecone calls.
//
// On a Fly.io Sprite there are NO API keys on the box. Connectors are reached
// through the Sprites gateway, which authenticates the Sprite's identity and
// attaches the stored credential:
//   Sprites 2: http://sprite.internal/v1/gateway/<provider>/<connection_id>/<path>
//   Sprites 1: https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>
// We discover what's attached via GET <gateway>/list and never send an
// Authorization header. Every call is defensive: any failure returns null
// and the caller falls back to local memory, so the demo never breaks.

export const GATEWAY_BASES = [
  "http://sprite.internal/v1/gateway",
  "https://api.sprites.dev/v1/gateway",
];

export const PINECONE_INDEX = process.env.PINECONE_INDEX || "bountybrain";
export const EMBED_MODEL = "multilingual-e5-large"; // 1024-dim hosted embeddings
export const RERANK_MODEL = "bge-reranker-v2-m3";

const TIMEOUT_MS = 8000;

async function fetchJson(url, options = {}, fetchImpl = fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      ...options,
      signal: ctrl.signal,
      headers: { "content-type": "application/json", ...(options.headers || {}) },
    });
    if (!res.ok) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Normalize the many shapes a gateway /list response can take. */
export function parseConnectorList(data) {
  if (!data) return [];
  const raw = Array.isArray(data)
    ? data
    : data.connectors || data.connections || data.data || data.items || [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c) => {
      if (!c || typeof c !== "object") return null;
      const provider = c.provider || c.provider_id || c.type || c.name || "";
      const id = c.connection_id || c.id || c.connectionId || "";
      if (!provider || !id) return null;
      return { provider: String(provider).toLowerCase(), connectionId: String(id) };
    })
    .filter(Boolean);
}

/**
 * Discover connectors attached to this Sprite. Returns
 * { base, connectors, pinecone: {provider, connectionId} | null } or null
 * when no gateway answers (local dev).
 */
export async function discoverConnectors(fetchImpl = fetch, bases = GATEWAY_BASES) {
  for (const base of bases) {
    const data = await fetchJson(`${base}/list`, { method: "GET" }, fetchImpl);
    const connectors = parseConnectorList(data);
    if (connectors.length) {
      return {
        base,
        connectors,
        pinecone: connectors.find((c) => c.provider.includes("pinecone")) || null,
      };
    }
  }
  return null;
}

export class PineconeConnector {
  constructor(base, connectionId, fetchImpl = fetch) {
    this.root = `${base}/pinecone/${connectionId}`;
    this.fetchImpl = fetchImpl;
  }

  post(path, body) {
    return fetchJson(`${this.root}${path}`, { method: "POST", body: JSON.stringify(body) }, this.fetchImpl);
  }

  /** Hosted embeddings via Pinecone Inference. Returns number[][] or null. */
  async embed(texts, inputType = "query") {
    const data = await this.post("/embed", {
      model: EMBED_MODEL,
      inputs: texts.map((text) => ({ text })),
      parameters: { input_type: inputType, truncate: "END" },
    });
    const rows = data?.data;
    if (!Array.isArray(rows) || !rows.length) return null;
    const vectors = rows.map((r) => r.values || r.embedding || null);
    return vectors.every(Array.isArray) ? vectors : null;
  }

  /** Vector search in the named index. Returns matches or null. */
  async query(vector, topK = 8) {
    const data = await this.post(`/indexes/${PINECONE_INDEX}/query`, {
      vector,
      topK,
      includeMetadata: true,
    });
    const matches = data?.matches;
    if (!Array.isArray(matches)) return null;
    return matches.map((m) => ({
      id: m.id,
      score: m.score,
      ...(m.metadata || {}),
      tags: safeParseTags(m.metadata?.tags),
    }));
  }

  /** Upsert one memory record (with its hosted embedding) into the index. */
  async upsert(record, vector) {
    const data = await this.post(`/indexes/${PINECONE_INDEX}/vectors/upsert`, {
      vectors: [
        {
          id: record.id,
          values: vector,
          metadata: {
            title: record.title,
            repo: record.repo,
            kind: record.kind,
            outcome: record.outcome,
            payout: String(record.payout ?? ""),
            date: record.date,
            tags: JSON.stringify(record.tags || []),
            text: record.text,
            lesson: record.lesson,
          },
        },
      ],
    });
    return data !== null;
  }

  /**
   * Rerank candidate documents against the query with Pinecone's hosted
   * bge-reranker-v2-m3. Returns [{index, score}] desc, or null.
   */
  async rerank(query, documents, topN = 5) {
    if (!documents.length) return null;
    const data = await this.post("/rerank", {
      model: RERANK_MODEL,
      query,
      documents: documents.map((text) => ({ text })),
      rank_fields: ["text"],
      top_n: topN,
      return_documents: false,
      parameters: { truncate: "END" },
    });
    const rows = data?.data;
    if (!Array.isArray(rows) || !rows.length) return null;
    return rows
      .map((r) => ({ index: r.index, score: r.score }))
      .filter((r) => Number.isInteger(r.index) && typeof r.score === "number")
      .sort((a, b) => b.score - a.score);
  }
}

function safeParseTags(tags) {
  if (Array.isArray(tags)) return tags;
  try {
    const parsed = JSON.parse(tags || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
