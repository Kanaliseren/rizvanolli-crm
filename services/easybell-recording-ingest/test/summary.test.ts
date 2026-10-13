import assert from "node:assert/strict";
import test from "node:test";
import {
  callSummarySchema,
  persistedCallSummarySchema,
  renderNextAction,
  renderSummary,
  Summarizer,
} from "../src/summary.js";

const valid = {
  actiepunten: [{ action: "Terugbellen", kind: "CALL", owner: "MEDEWERKER", deadline: null, preparation: null }],
  belangrijksteFeiten: ["De klant heeft informatie gevraagd."],
  dispositionReason: "NO_PAIN",
  followUpAt: null,
  language: "DUTCH",
  nextAction: "De klant terugbellen",
  nextActionOwner: "MEDEWERKER",
  objection: null,
  otherTaxationSoftware: [],
  outcome: "FOLLOW_UP_NEEDED",
  samenvatting: "Een kort gesprek.",
  taxationMarkets: ["RESIDENTIAL", "RENTAL_STATE"],
  taxationSoftware: ["FLUX"],
  title: "Prijs en implementatieplanning",
  voorgesteldeCrmWijzigingen: [{
    confidence: "HIGH",
    evidence: "De klant noemt Flux als gebruikte software.",
    field: "taxationSoftware",
    proposedValue: "Flux",
    target: "COMPANY",
  }],
} as const;

test("validates exact structured GPT output and renders Dutch headings", () => {
  const parsed = callSummarySchema.parse(valid);
  assert.match(renderSummary(parsed), /## Samenvatting/);
  assert.match(renderSummary(parsed), /Taxatiesoftware: Flux/);
  assert.match(renderSummary(parsed), /Woningtaxaties, Woningen in verhuurde staat/);
  assert.match(renderSummary(parsed), /## Voorgestelde CRM-wijzigingen/);
  assert.match(renderSummary(parsed), /- Bellen: Terugbellen — eigenaar: MEDEWERKER; deadline: niet afgesproken/);
});

test("rejects unknown structured fields and invalid enum values", () => {
  assert.equal(callSummarySchema.safeParse({ ...valid, secret: "no" }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, outcome: "DEMO_BOOKED" }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, samenvatting: "x".repeat(2_001) }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, title: "x".repeat(121) }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, taxationMarkets: ["UNKNOWN", "RESIDENTIAL"] }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, taxationMarkets: ["RESIDENTIAL", "RESIDENTIAL"] }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, taxationSoftware: ["FLUX", "FLUX"] }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, taxationSoftware: ["OTHER"] }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, actiepunten: [{ action: "Terugbellen", owner: "Nand", deadline: null }] }).success, false);
  assert.equal(callSummarySchema.safeParse({ ...valid, actiepunten: [{ ...valid.actiepunten[0], kind: "FAX" }] }).success, false);
});

test("accepts action items persisted before kind and preparation existed", () => {
  const parsed = callSummarySchema.parse({
    ...valid,
    actiepunten: [{ action: "Terugbellen", owner: "MEDEWERKER", deadline: null }],
  });
  assert.deepEqual(parsed.actiepunten[0], { action: "Terugbellen", deadline: null, kind: "OTHER", owner: "MEDEWERKER", preparation: null });
});

test("lists every employee-owned action item in the next action, earliest deadline first", () => {
  const rendered = renderNextAction({
    actiepunten: [
      { action: "Nand belt Emiel terug", deadline: "2026-09-22T07:00:00.000Z", kind: "CALL", owner: "MEDEWERKER", preparation: null },
      { action: "Emiel leest de mail", deadline: null, kind: "OTHER", owner: "KLANT", preparation: null },
      { action: "Nand stuurt informatie per e-mail", deadline: "2026-09-18T15:00:00.000Z", kind: "EMAIL", owner: "MEDEWERKER", preparation: null },
    ],
    nextAction: "Nand belt Emiel dinsdag of woensdag terug",
    nextActionOwner: "MEDEWERKER",
  }, { customer: "Emiel", employee: "Nand" });
  assert.equal(rendered, "Nand: Stuurt informatie per e-mail (18 sep); Belt Emiel terug (22 sep)");
});

test("falls back to the single next action when no employee action item exists", () => {
  assert.equal(
    renderNextAction({
      actiepunten: [{ action: "Emiel belt zelf terug", deadline: null, kind: "CALL", owner: "KLANT", preparation: null }],
      nextAction: "De klant belt zelf terug",
      nextActionOwner: "KLANT",
    }, { customer: "Emiel", employee: "Nand" }),
    "Emiel: Belt zelf terug",
  );
});

test("requires explicit next-action ownership", () => {
  const parsed = callSummarySchema.parse(valid);
  assert.equal(parsed.nextActionOwner, "MEDEWERKER");

  const { nextActionOwner: _owner, ...ownerless } = valid;
  assert.equal(callSummarySchema.safeParse(ownerless).success, false);
});

test("renders concrete speaker names in next actions", () => {
  assert.equal(
    renderNextAction(
      { nextAction: "De klant belt vanmiddag zelf terug", nextActionOwner: "KLANT" },
      { customer: "Joost", employee: "Nand" },
    ),
    "Joost: Belt vanmiddag zelf terug",
  );
  assert.equal(
    renderNextAction(
      { nextAction: "De medewerker belt de klant morgen", nextActionOwner: "MEDEWERKER" },
      { customer: "Joost", employee: "Nand" },
    ),
    "Nand: Belt Joost morgen",
  );
});

test("upgrades a persisted pre-title summary without losing the completed job", () => {
  const legacy = {
    actiepunten: [{ action: "Terugbellen", owner: "Nand", deadline: null }],
    belangrijksteFeiten: ["De klant heeft informatie gevraagd."],
    besluitenEnToezeggingen: [],
    bezwarenOfRisicos: ["Geen duidelijke behoefte."],
    followUpAt: null,
    language: "DUTCH",
    nextAction: "De klant terugbellen",
    nextActionOwner: "MEDEWERKER",
    outcome: "FOLLOW_UP_NEEDED",
    samenvatting: "Een kort gesprek.",
    volgendeStap: "Terugbellen na intern overleg.",
    voorgesteldeCrmWijzigingen: ["Noteer de gebruikte software."],
  };
  const parsed = persistedCallSummarySchema.parse(legacy);
  assert.equal(parsed.title, "Gesprek");
  assert.equal(parsed.actiepunten[0]?.owner, "ONBEKEND");
  assert.deepEqual(parsed.taxationSoftware, ["UNKNOWN"]);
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
  await summarizer.summarize("neutral transcript", "2026-08-27T10:00:00.000Z", "opaque:summary:v2", { customer: "Derk", employee: "Nand" });
  assert.equal(body?.model, "gpt-6-sol");
  assert.equal(body?.reasoning_effort, "medium");
  assert.equal(body?.max_completion_tokens, 4_000);
  assert.equal(idempotencyKey, "opaque:summary:v2");
  const user = (body?.messages as Array<{ role: string; content: string }>).find((m) => m.role === "user");
  assert.match(user?.content ?? "", /MEDEWERKER_LABEL=Nand\nKLANT_LABEL=Derk\nKLANT_CRM_NAAM=onbekend\nKLANT_CRM_BEDRIJF=onbekend\nBEGIN_TRANSCRIPT_DATA/);
});
