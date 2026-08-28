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
