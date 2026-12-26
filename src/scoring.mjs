// Fit / effort / payout scoring + attack-plan drafting.
// Pure functions over (issue, memory matches) so they are unit-testable.

import { tokenize, round } from "./memory.mjs";

const clamp01 = (n) => Math.max(0, Math.min(1, n));

/** Parse a payout like "$85", "€120", "50 swag points", "200 points". */
export function parsePayout(raw) {
  if (raw == null) return { amount: null, currency: null, label: "unknown" };
  const s = String(raw);
  const num = s.match(/[\d][\d.,]*/);
  const amount = num ? parseFloat(num[0].replace(",", ".")) : null;
  if (/point|swag/i.test(s)) return { amount, currency: "points", label: s };
  if (s.includes("$")) return { amount, currency: "USD", label: s };
  if (s.includes("€")) return { amount, currency: "EUR", label: s };
  return { amount, currency: amount ? "USD" : null, label: s };
}

/** Rough effort estimate from issue text signals + similar past work. */
export function estimateEffortHours(issueText, matches) {
  const text = String(issueText || "").toLowerCase();
  let hours = 2.5;
  if (/test|coverage/.test(text)) hours -= 0.5;
  if (/docs|documentation|readme|locali[sz]ation|translation/.test(text)) hours -= 1;
  if (/refactor|migration|rewrite|architecture/.test(text)) hours += 4;
  if (/feature|implement|build|add support/.test(text)) hours += 1.5;
  if (/bug|crash|fix|broken|regression/.test(text)) hours += 0.5;
  if (text.length > 1200) hours += 1;
  const past = matches.filter((m) => m.effortHours).map((m) => m.effortHours);
  if (past.length) {
    const avg = past.reduce((a, b) => a + b, 0) / past.length;
    hours = hours * 0.5 + avg * 0.5; // blend heuristic with lived experience
  }
  return Math.max(0.5, round(hours, 1));
}

export function scoreIssue(issue, matches) {
  const top = matches[0]?.score ?? 0;
  const strong = matches.filter((m) => m.score >= 0.25).length;
  const wins = matches.filter((m) => m.outcome === "merged").length;
  const losses = matches.filter((m) => m.outcome && m.outcome !== "merged").length;

  // Fit: how much relevant, successful past work memory surfaced.
  const fit = clamp01(0.15 + top * 0.9 + strong * 0.08 + wins * 0.05 - losses * 0.12);

  const effortHours = estimateEffortHours(`${issue.title} ${issue.body}`, matches);
  const payout = parsePayout(issue.payout);
  // Normalize payout to a rough USD-equivalent for rate math (points ~ $0.6).
  const usdEquiv =
    payout.amount == null ? null : payout.currency === "points" ? payout.amount * 0.6 : payout.amount;
  const ratePerHour = usdEquiv == null ? null : round(usdEquiv / effortHours, 0);

  const payoutScore =
    ratePerHour == null ? 0.4 : clamp01(ratePerHour / 60); // $60/h = perfect
  const effortScore = clamp01(1 - (effortHours - 0.5) / 8);
  const overall = clamp01(fit * 0.5 + payoutScore * 0.3 + effortScore * 0.2);

  const verdict =
    overall >= 0.65 ? "ATTACK" : overall >= 0.45 ? "MAYBE" : "SKIP";
  const verdictReason =
    verdict === "ATTACK"
      ? "Strong memory match and a healthy rate — this is your kind of bounty."
      : verdict === "MAYBE"
        ? "Workable, but check competing PRs and claim it with the maintainer first."
        : "Weak fit or poor rate versus your past wins — let someone else burn the hours.";

  return {
    fit: round(fit, 2),
    effortHours,
    effortScore: round(effortScore, 2),
    payout,
    ratePerHour,
    payoutScore: round(payoutScore, 2),
    overall: round(overall, 2),
    verdict,
    verdictReason,
  };
}

const PLAN_BY_TAG = [
  [/csv|export|feature/, "Check for competing PRs and get a maintainer claim BEFORE coding — remember the lost CSV export."],
  [/unit-tests|tests|coverage/, "Write the failing/edge-case tests first — your test PRs keep surfacing real bugs, and maintainers reward that."],
  [/bugfix|crash|regression/, "Reproduce with a minimal failing test before touching the fix; attach the repro to the PR description."],
  [/cli|formatter|output/, "Probe empty/null/unicode input first — formatters crash there (see your table() win)."],
  [/pagination|api/, "Test the boundaries: empty page, single item, exact page size, cursor past the end."],
  [/flaky|timezone|dates/, "Reproduce under a non-UTC timezone (TZ=Europe/Rome) and pin the clock in tests."],
  [/i18n|locali/, "Mirror the existing locale file structure exactly and keep keys sorted to shrink the diff."],
  [/docs/, "Include runnable examples (curl + Node) — docs with examples merge same-day."],
  [/a11y|accessibility/, "Add keyboard-only tests (tab order, Escape) alongside the fix; maintainers merge a11y fast."],
];

/** Draft an attack plan reusing patterns/lessons from the best matches. */
export function draftPlan(issue, matches) {
  const steps = [];
  const haystack = `${issue.title} ${issue.body} ${matches.flatMap((m) => m.tags || []).join(" ")}`.toLowerCase();
  for (const [re, step] of PLAN_BY_TAG) {
    if (re.test(haystack) && !steps.includes(step)) steps.push(step);
    if (steps.length >= 4) break;
  }
  steps.push("Run the full test suite + typecheck locally; only submit when everything is green.");
  steps.push("Open the PR with a tight description: what, why, test evidence, and the bounty/issue link.");
  const lessons = matches
    .filter((m) => m.lesson)
    .slice(0, 3)
    .map((m) => ({ from: m.title, lesson: m.lesson }));
  const sharedTags = [...new Set(matches.flatMap((m) => m.tags || []))].filter((t) =>
    tokenize(`${issue.title} ${issue.body}`).includes(t.split("-")[0])
  );
  return { steps, lessons, sharedTags: sharedTags.slice(0, 6) };
}
