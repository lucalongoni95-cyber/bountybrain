// BountyBrain server — zero dependencies, Node built-in http.
// Runs identically on a laptop (local memory fallback) and on a Fly.io
// Sprite (Pinecone via Sprites connector gateway, zero keys on the box).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { MemoryStore, SEED, round } from "./memory.mjs";
import { discoverConnectors, PineconeConnector, PINECONE_INDEX, EMBED_MODEL, RERANK_MODEL } from "./pinecone.mjs";
import { scoreIssue, draftPlan } from "./scoring.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const store = new MemoryStore(SEED);

// Connector discovery is cached and refreshed periodically, so attaching
// the Pinecone connector in the dashboard is picked up without a restart.
let discovery = null;
let discoveryAt = 0;
async function getDiscovery(force = false) {
  if (process.env.BB_OFFLINE === "1") return null;
  if (!force && Date.now() - discoveryAt < 60_000) return discovery;
  discoveryAt = Date.now();
  discovery = await discoverConnectors().catch(() => null);
  return discovery;
}
function pineconeClient() {
  if (!discovery?.pinecone) return null;
  return new PineconeConnector(discovery.base, discovery.pinecone.connectionId);
}

async function status() {
  await getDiscovery();
  const live = Boolean(discovery?.pinecone);
  return {
    app: "BountyBrain",
    mode: live ? "pinecone-connector" : "local-fallback",
    pinecone: {
      live,
      index: PINECONE_INDEX,
      embedModel: EMBED_MODEL,
      rerankModel: RERANK_MODEL,
      gateway: discovery?.base || null,
      connectionId: discovery?.pinecone?.connectionId || null,
    },
    connectors: discovery?.connectors || [],
    memories: store.items.length,
    note: live
      ? "Pinecone connector live via Sprites gateway — zero API keys on this machine."
      : "No Sprites gateway reachable (local dev): using in-memory vector fallback. On a Sprite with the Pinecone connector attached, this flips to live automatically.",
  };
}

/**
 * The core agent loop for a new issue:
 *  1. embed the issue (Pinecone hosted model when live)
 *  2. semantic search over memory (Pinecone index query, else local cosine)
 *  3. rerank candidates (Pinecone bge-reranker-v2-m3, else local order)
 *  4. score fit/effort/payout and draft an attack plan from past wins
 */
async function analyze(issue) {
  await getDiscovery();
  const pc = pineconeClient();
  const queryText = `${issue.title}\n${issue.body || ""}`;
  const trace = [];
  let matches = null;
  let engine = "local";

  if (pc) {
    const vectors = await pc.embed([queryText], "query");
    trace.push({ step: "embed", engine: vectors ? `pinecone:${EMBED_MODEL}` : "failed→local" });
    if (vectors) {
      const found = await pc.query(vectors[0], 8);
      trace.push({ step: "index-query", engine: found ? `pinecone:${PINECONE_INDEX}` : "failed→local", hits: found?.length ?? 0 });
      if (found && found.length) {
        matches = found.map((m) => ({ ...m, score: round(m.score ?? 0) }));
        engine = "pinecone";
      }
    }
  }

  if (!matches) {
    matches = store.search(queryText, 8);
    trace.push({ step: "semantic-search", engine: "local-hashing-embeddings", hits: matches.length });
  }

  // Rerank the candidate set — Pinecone hosted reranker when live.
  let rerankedBy = "local-order";
  if (pc && matches.length > 1) {
    const docs = matches.map((m) => `${m.title}. ${m.text || ""} ${m.lesson || ""}`);
    const ranked = await pc.rerank(queryText, docs, Math.min(5, docs.length));
    if (ranked?.length) {
      matches = ranked.map((r) => ({ ...matches[r.index], rerankScore: round(r.score) }));
      rerankedBy = `pinecone:${RERANK_MODEL}`;
    }
  }
  matches = matches.slice(0, 5);
  trace.push({ step: "rerank", engine: rerankedBy, kept: matches.length });

  const score = scoreIssue(issue, matches);
  const plan = draftPlan(issue, matches);
  return { issue, engine, rerankedBy, matches, score, plan, trace };
}

async function remember(record) {
  const saved = store.add(record);
  await getDiscovery();
  const pc = pineconeClient();
  let pineconeUpsert = false;
  if (pc) {
    const vectors = await pc.embed([`${saved.title} ${saved.text} ${saved.lesson}`], "passage");
    if (vectors) pineconeUpsert = await pc.upsert(saved, vectors[0]);
  }
  const { vector, ...pub } = saved;
  return { saved: pub, pineconeUpsert, mode: pc ? "pinecone-connector" : "local-fallback" };
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function createApp() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = await readFile(join(here, "..", "public", "index.html"), "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(html);
      }
      if (req.method === "GET" && url.pathname === "/api/status") return sendJson(res, 200, await status());
      if (req.method === "GET" && url.pathname === "/api/memories") {
        return sendJson(res, 200, { memories: store.timeline() });
      }
      if (req.method === "GET" && url.pathname === "/api/search") {
        const q = url.searchParams.get("q") || "";
        return sendJson(res, 200, { query: q, matches: store.search(q, 5) });
      }
      if (req.method === "POST" && url.pathname === "/api/analyze") {
        const body = await readBody(req);
        if (!body.title) return sendJson(res, 400, { error: "title is required" });
        return sendJson(res, 200, await analyze(body));
      }
      if (req.method === "POST" && url.pathname === "/api/remember") {
        const body = await readBody(req);
        if (!body.title) return sendJson(res, 400, { error: "title is required" });
        return sendJson(res, 201, await remember(body));
      }
      return sendJson(res, 404, { error: "not found" });
    } catch (err) {
      return sendJson(res, 500, { error: String(err?.message || err) });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  createApp().listen(port, () => {
    console.log(`🧠 BountyBrain listening on http://localhost:${port}`);
    getDiscovery(true).then((d) =>
      console.log(d?.pinecone ? "🌲 Pinecone connector: LIVE via Sprites gateway" : "💾 Pinecone connector: not reachable — local fallback")
    );
  });
}
