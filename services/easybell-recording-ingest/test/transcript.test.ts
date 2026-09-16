import assert from "node:assert/strict";
import test from "node:test";
import { deepgramResponseSchema, mergeChannelTranscript, renderTranscript } from "../src/transcript.js";

test("merges two channels chronologically and labels only after mapping", () => {
  const response = deepgramResponseSchema.parse({
    metadata: { channels: 2, duration: 3, request_id: "11111111-1111-4111-8111-111111111111" },
    results: {
      channels: [
        { alternatives: [{ transcript: "Hallo daar", words: [
          { word: "Hallo", punctuated_word: "Hallo", start: 0, end: 0.3 },
          { word: "daar", punctuated_word: "daar.", start: 0.4, end: 0.8 },
        ] }] },
        { alternatives: [{ transcript: "Hi", words: [
          { word: "Hi", punctuated_word: "Hi!", start: 1, end: 1.2 },
        ] }] },
      ],
    },
  });
  const turns = mergeChannelTranscript(response);
  assert.match(renderTranscript(turns), /Kanaal 1: Hallo daar\./);
  assert.match(renderTranscript(turns, 1), /Klant: Hallo daar\./);
  assert.match(renderTranscript(turns, 1), /Medewerker: Hi!/);
  const named = renderTranscript(turns, 1, { customer: "Derk", employee: "Nand" });
  assert.match(named, /Derk: Hallo daar\./);
  assert.match(named, /Nand: Hi!/);
  assert.match(renderTranscript(turns, 1, { employee: "Nand" }), /Klant: Hallo daar\./);
});

test("keeps a one-sided transcript when the other Easybell track is silent", () => {
  const response = deepgramResponseSchema.parse({
    metadata: { channels: 2, duration: 1, request_id: "11111111-1111-4111-8111-111111111111" },
    results: { channels: [
      { alternatives: [{ transcript: "Hallo", words: [{ word: "Hallo", start: 0, end: 0.5 }] }] },
      { alternatives: [{ transcript: "", words: [] }] },
    ] },
  });
  assert.deepEqual(mergeChannelTranscript(response), [{
    channel: 0,
    end: 0.5,
    start: 0,
    text: "Hallo",
  }]);
});

test("keeps a speaker's sentence together when the other track briefly overlaps", () => {
  const response = deepgramResponseSchema.parse({
    metadata: { channels: 2, duration: 3, request_id: "11111111-1111-4111-8111-111111111111" },
    results: {
      channels: [
        { alternatives: [{ transcript: "Is goed", words: [
          { word: "Is", punctuated_word: "Is", start: 0.0, end: 0.2 },
          { word: "goed", punctuated_word: "goed.", start: 0.5, end: 0.8 },
        ] }] },
        { alternatives: [{ transcript: "Houd in contact", words: [
          { word: "Houd", punctuated_word: "Houd", start: 0.1, end: 0.3 },
          { word: "in", punctuated_word: "in", start: 0.6, end: 0.7 },
          { word: "contact", punctuated_word: "contact.", start: 0.9, end: 1.3 },
        ] }] },
      ],
    },
  });
  const turns = mergeChannelTranscript(response);
  assert.deepEqual(turns.map((turn) => [turn.channel, turn.text]), [[0, "Is goed."], [1, "Houd in contact."]]);
  const rendered = renderTranscript(turns, 0, { customer: "Derk", employee: "Nand" });
  assert.equal(rendered, "[00:00:00] Nand: Is goed.\n\n[00:00:00] Derk: Houd in contact.");
});
