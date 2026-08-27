import assert from "node:assert/strict";
import test from "node:test";
import { callSummarySchema, renderSummary, Summarizer } from "../src/summary.js";

const valid = {
  actiepunten: [{ action: "Terugbellen", owner: "Nand", deadline: null }],
  belangrijksteFeiten: ["De klant heeft informatie gevraagd."],
  besluitenEnToezeggingen: [],
  bezwarenOfRisicos: [],
  followUpAt: null,
  language: "MIXED",
  nextAction: "De klant terugbellen",
  nextActionOwner: "MEDEWERKER",
  outcome: "FOLLOW_UP_NEEDED",
  samenvatting: "Een kort gesprek.",
  volgendeStap: "Terugbellen na intern overleg.",
  voorgesteldeCrmWijzigingen: [],
} as const;

test("validates exact structured GPT output and renders Dutch headings", () => {
  const parsed = callSummarySchema.parse(valid);
  assert.match(renderSummary(parsed), /## Samenvatting/);
  assert.match(renderSummary(parsed), /## Voorgestelde CRM-wijzigingen/);
});

test("rejects unknown structured fields and invalid enum values", () => {
  assert.equal(callSummarySchema.safeParse({ ...valid, secret: "no" }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, outcome: "DEMO_BOOKED" }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, samenvatting: "x".repeat(8_001) }).success, false);
});

test("requires explicit next-action ownership", () => {
  const parsed = callSummarySchema.parse(valid);
  assert.equal(parsed.nextActionOwner, "MEDEWERKER");

  const { nextActionOwner: _owner, ...ownerless } = valid;
  assert.equal(callSummarySchema.safeParse(ownerless).success, false);
});

test("bounds CLIProxy output and sends a stable advisory request key", async () => {
  let body: Record<string, unknown> | undefined;
  let idempotencyKey = "";
  const summarizer = new Summarizer({
    baseUrl: "http://cliproxy.railway.internal:8317/v1",
    fetchImpl: async (_url, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      idempotencyKey = new Headers(init?.headers).get("idempotency-key") ?? "";
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(valid) } }] }), { status: 200 });
    },
  });
  await summarizer.summarize("neutral transcript", "2026-08-27T10:00:00.000Z", "opaque:summary:v1");
  assert.equal(body?.max_completion_tokens, 4_000);
  assert.equal(idempotencyKey, "opaque:summary:v1");
});
