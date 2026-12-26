// Local vector memory: deterministic hashing embeddings + cosine search.
// This is the always-on fallback when the Pinecone Sprites connector is not
// reachable (e.g. running on a laptop). On a Sprite, Pinecone hosted
// embeddings + index query + rerank take over (see pinecone.mjs).

export const DIM = 256;

const STOP = new Set(
  "the a an and or of to in for on with is are be this that it as at by from add fix".split(" ")
);

export function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9+#. ]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic bag-of-words + bigram hashing embedding, L2-normalized. */
export function embed(text) {
  const vec = new Float64Array(DIM);
  const toks = tokenize(text);
  const add = (key, weight) => {
    const h = hash(key);
    vec[h % DIM] += weight * ((h >> 8) % 2 === 0 ? 1 : -1);
  };
  toks.forEach((t, i) => {
    add(t, 1);
    if (i + 1 < toks.length) add(t + "~" + toks[i + 1], 0.6);
  });
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return Array.from(vec, (v) => v / norm);
}

export function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i];
  return s;
}

export class MemoryStore {
  constructor(seed = []) {
    this.items = [];
    for (const item of seed) this.add(item);
  }

  add(item) {
    const record = {
      id: item.id || `mem-${this.items.length + 1}`,
      title: item.title || "Untitled",
      repo: item.repo || "",
      kind: item.kind || "pr",
      outcome: item.outcome || "merged",
      payout: item.payout ?? null,
      effortHours: item.effortHours ?? null,
      date: item.date || "",
      tags: item.tags || [],
      text: item.text || item.title || "",
      lesson: item.lesson || "",
    };
    record.vector = embed(`${record.title} ${record.repo} ${record.tags.join(" ")} ${record.text} ${record.lesson}`);
    this.items.push(record);
    return record;
  }

  /** Semantic search over local memory. Returns matches sorted by score desc. */
  search(query, topK = 5) {
    const qv = embed(query);
    return this.items
      .map((item) => ({ item, score: cosine(qv, item.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map(({ item, score }) => ({ ...publicItem(item), score: round(score) }));
  }

  timeline() {
    return [...this.items]
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .map(publicItem);
  }
}

export function publicItem(item) {
  const { vector, ...rest } = item;
  return rest;
}

export function round(n, places = 3) {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

// --- Seed: realistic past bounty wins so the 60-second demo lands. ---------
export const SEED = [
  {
    id: "win-market-tests",
    title: "Add unit tests for market helpers + fix monogram whitespace bug",
    repo: "furlpay-extension",
    kind: "pr",
    outcome: "merged",
    payout: "50 swag points",
    effortHours: 2.5,
    date: "2026-12-26",
    tags: ["typescript", "vitest", "unit-tests", "bugfix", "string-utils"],
    text: "Expanded market.ts test coverage from 11 to 32 tests. While writing edge-case tests for the monogram helper, found it kept leading/trailing whitespace, so initials rendered with a stray space. Fixed the trim and locked it in with regression tests. Full suite 259 green, typecheck clean.",
    lesson: "Writing edge-case tests first surfaces real bugs maintainers love; a test PR that also fixes a bug earns bugfix-tier rewards.",
  },
  {
    id: "win-output-tests",
    title: "Test CLI output helpers (table/csv/sparkline) + fix table() crash",
    repo: "furlpay-cli",
    kind: "pr",
    outcome: "merged",
    payout: "50 swag points",
    effortHours: 2,
    date: "2026-12-26",
    tags: ["javascript", "node", "cli", "unit-tests", "bugfix"],
    text: "New test/output.test.js with 22 tests for table, csv and sparkline formatters, wired into npm test. Tests exposed a crash in table(): referenced undefined variable val when a cell was empty. Fixed and covered with a regression test.",
    lesson: "CLI formatters are under-tested and crash on empty/null cells — always probe empty input first.",
  },
  {
    id: "win-i18n",
    title: "Italian localisation for settings screen",
    repo: "furlpay-extension",
    kind: "pr",
    outcome: "merged",
    payout: "10 swag points",
    effortHours: 1,
    date: "2026-12-20",
    tags: ["i18n", "localisation", "translation", "ui"],
    text: "Translated the settings screen strings to Italian, matching existing locale file structure and placeholder conventions. Kept keys sorted to minimise diff noise.",
    lesson: "Docs/i18n PRs are fast but low points; batch them only when already in the repo.",
  },
  {
    id: "win-pagination",
    title: "Fix off-by-one in API pagination cursor",
    repo: "acme-api",
    kind: "pr",
    outcome: "merged",
    payout: "$85",
    effortHours: 3,
    date: "2026-12-12",
    tags: ["typescript", "api", "pagination", "bugfix", "algora"],
    text: "Cursor pagination skipped the first record of every page after the first because the cursor encoded the last seen id but the query used >= instead of >. Reproduced with a failing integration test, fixed comparison, added boundary tests for empty and single-item pages.",
    lesson: "Boundary conditions (empty, one item, exact page size) are where pagination bugs hide; escrow bounties paid within a week.",
  },
  {
    id: "win-flaky",
    title: "De-flake CI: timezone-dependent date test",
    repo: "acme-web",
    kind: "pr",
    outcome: "merged",
    payout: "$60",
    effortHours: 1.5,
    date: "2026-12-05",
    tags: ["javascript", "ci", "flaky-test", "dates", "timezone"],
    text: "A date-formatting test passed in UTC but failed in Europe/Rome because it built expected strings with local time. Pinned the test clock and timezone, made assertions timezone-explicit. CI green on three consecutive runs.",
    lesson: "Flaky-test bounties are underpriced gems: reproduce under a non-UTC TZ and the fix is usually small.",
  },
  {
    id: "loss-race",
    title: "Add CSV export to reports page",
    repo: "bigoss-dashboard",
    kind: "pr",
    outcome: "closed-duplicate",
    payout: "$120 (lost)",
    effortHours: 6,
    date: "2026-11-28",
    tags: ["react", "feature", "csv", "export"],
    text: "Built CSV export for the reports page, but four other PRs landed the same week and a maintainer's own branch won. No escrow, no claim comment before starting.",
    lesson: "Saturated feature bounties without escrow or a maintainer claim are a lottery — check competing PRs before writing code.",
  },
  {
    id: "win-docs",
    title: "Document webhook retry semantics with examples",
    repo: "acme-api",
    kind: "pr",
    outcome: "merged",
    payout: "$40",
    effortHours: 1,
    date: "2026-11-20",
    tags: ["docs", "webhooks", "markdown"],
    text: "Wrote the missing webhook retry documentation: backoff schedule, idempotency keys, signature verification example in Node and curl. Maintainer merged same day.",
    lesson: "Docs bounties in repos you already know are the fastest dollars per hour.",
  },
  {
    id: "win-a11y",
    title: "Keyboard navigation + focus trap for modal component",
    repo: "ui-kit",
    kind: "pr",
    outcome: "merged",
    payout: "$75",
    effortHours: 4,
    date: "2026-11-10",
    tags: ["react", "accessibility", "a11y", "components", "tests"],
    text: "Modal trapped no focus and ignored Escape. Added focus trap, Escape to close, aria-modal labelling, and Testing Library tests simulating tab order.",
    lesson: "Accessibility issues are plentiful, well-scoped, and maintainers merge them fast.",
  },
];
