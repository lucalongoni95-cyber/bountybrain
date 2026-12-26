import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore, SEED, embed, cosine } from "../src/memory.mjs";
import { parseConnectorList, PineconeConnector, discoverConnectors } from "../src/pinecone.mjs";
import { parsePayout, scoreIssue, draftPlan, estimateEffortHours } from "../src/scoring.mjs";
import { createApp } from "../src/server.mjs";

test("embeddings are normalized and semantic neighbours rank first", () => {
  const v = embed("unit tests for table formatter crash on empty cells");
  assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-6);
  const store = new MemoryStore(SEED);
  const matches = store.search("add tests for cli table csv formatters, crash on empty cell", 3);
  assert.equal(matches[0].id, "win-output-tests");
  assert.ok(matches[0].score > matches[2].score);
});

test("timeline is newest-first and hides vectors", () => {
  const store = new MemoryStore(SEED);
  const tl = store.timeline();
  assert.equal(tl[0].date, "2026-12-26");
  assert.ok(!("vector" in tl[0]));
});

test("parsePayout handles cash, points and junk", () => {
  assert.deepEqual(parsePayout("$85").currency, "USD");
  assert.equal(parsePayout("50 swag points").currency, "points");
  assert.equal(parsePayout("€120").amount, 120);
  assert.equal(parsePayout("").amount, null);
});

test("scoring: strong-fit escrow bounty is ATTACK, saturated feature is not", () => {
  const store = new MemoryStore(SEED);
  const good = { title: "Add tests for table/csv formatters, fix empty-cell crash", body: "unit tests cli formatters crash empty", payout: "$90" };
  const goodScore = scoreIssue(good, store.search(good.title + good.body, 5));
  assert.equal(goodScore.verdict, "ATTACK");
  assert.ok(goodScore.ratePerHour > 20);

  const bad = { title: "Rewrite the whole dashboard architecture", body: "migration refactor feature", payout: "$30" };
  const badScore = scoreIssue(bad, store.search(bad.title + bad.body, 5));
  assert.notEqual(badScore.verdict, "ATTACK");
  assert.ok(estimateEffortHours(bad.title + bad.body, []) > 6);
});

test("attack plan reuses lessons and always ends green-tests-first", () => {
  const store = new MemoryStore(SEED);
  const issue = { title: "CSV export feature", body: "add csv export to reports" };
  const plan = draftPlan(issue, store.search(issue.title + issue.body, 5));
  assert.ok(plan.steps.some((s) => /competing PRs/.test(s)));
  assert.ok(plan.steps.some((s) => /full test suite/.test(s)));
  assert.ok(plan.lessons.length >= 1);
});

test("parseConnectorList tolerates gateway response shapes", () => {
  assert.deepEqual(parseConnectorList(null), []);
  assert.deepEqual(
    parseConnectorList({ connectors: [{ provider: "Pinecone", connection_id: "conn_1" }] }),
    [{ provider: "pinecone", connectionId: "conn_1" }]
  );
  assert.deepEqual(
    parseConnectorList([{ type: "github", id: "g1" }, { nope: true }]),
    [{ provider: "github", connectionId: "g1" }]
  );
});

test("discovery finds Pinecone via gateway list, no auth header sent", async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, headers: opts.headers });
    if (url.includes("sprite.internal")) throw new Error("not a sprite");
    return { ok: true, json: async () => ({ connectors: [{ provider: "pinecone", connection_id: "conn_pc" }] }) };
  };
  const d = await discoverConnectors(fakeFetch);
  assert.equal(d.pinecone.connectionId, "conn_pc");
  assert.ok(seen.every((s) => !("authorization" in s.headers)));
});

test("Pinecone connector: embed/query/rerank request shapes", async () => {
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    if (url.endsWith("/embed")) return { ok: true, json: async () => ({ data: [{ values: [0.1, 0.2] }] }) };
    if (url.endsWith("/query")) return { ok: true, json: async () => ({ matches: [{ id: "m1", score: 0.9, metadata: { title: "T", tags: '["cli"]' } }] }) };
    if (url.endsWith("/rerank")) return { ok: true, json: async () => ({ data: [{ index: 1, score: 0.95 }, { index: 0, score: 0.4 }] }) };
    return { ok: false, json: async () => ({}) };
  };
  const pc = new PineconeConnector("http://sprite.internal/v1/gateway", "conn_pc", fakeFetch);
  assert.deepEqual(await pc.embed(["hello"]), [[0.1, 0.2]]);
  const matches = await pc.query([0.1, 0.2], 5);
  assert.equal(matches[0].title, "T");
  assert.deepEqual(matches[0].tags, ["cli"]);
  assert.ok(calls[1].url.includes("/indexes/bountybrain/query"));
  const ranked = await pc.rerank("q", ["a", "b"]);
  assert.equal(ranked[0].index, 1);
  assert.equal(calls[2].body.model, "bge-reranker-v2-m3");
});

test("Pinecone failures degrade to null (fallback), never throw", async () => {
  const pc = new PineconeConnector("http://x", "c", async () => { throw new Error("down"); });
  assert.equal(await pc.embed(["x"]), null);
  assert.equal(await pc.rerank("q", ["a"]), null);
});

test("HTTP API: status, memories, analyze, remember", async (t) => {
  process.env.BB_OFFLINE = "1";
  const server = createApp();
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  const status = await (await fetch(`${base}/api/status`)).json();
  assert.equal(status.app, "BountyBrain");
  assert.ok(["pinecone-connector", "local-fallback"].includes(status.mode));
  assert.ok(status.memories >= 8);

  const { memories } = await (await fetch(`${base}/api/memories`)).json();
  assert.ok(memories.length >= 8);

  const analysis = await (await fetch(`${base}/api/analyze`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      title: "Add tests for CSV/table export formatters — crash on empty cells",
      body: "cli formatters table csv sparkline unit tests crash empty null",
      payout: "$90",
    }),
  })).json();
  assert.equal(analysis.score.verdict, "ATTACK");
  assert.equal(analysis.matches[0].id, "win-output-tests");
  assert.ok(analysis.plan.steps.length >= 3);
  assert.ok(analysis.trace.length >= 2);

  const remembered = await (await fetch(`${base}/api/remember`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "New win: docs for retries", tags: ["docs"], text: "webhook docs", date: "2026-12-27" }),
  })).json();
  assert.equal(remembered.saved.title, "New win: docs for retries");

  const html = await (await fetch(`${base}/`)).text();
  assert.ok(html.includes("BountyBrain"));
  assert.equal((await fetch(`${base}/nope`)).status, 404);
});
