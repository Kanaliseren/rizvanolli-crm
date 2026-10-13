import assert from "node:assert/strict";
import test from "node:test";
import { classifyRecording, nonConversationTitle } from "../src/classification.js";
import type { TranscriptTurn } from "../src/transcript.js";

function turn(channel: 0 | 1, start: number, text: string, length = 2): TranscriptTurn {
  return { channel, end: start + length, start, text };
}

test("a busy announcement with no employee speech is not a conversation", () => {
  const turns = [turn(1, 1, "Degene die u belt is op dit moment in gesprek. Probeert u het later nog eens.")];
  const result = classifyRecording(turns, 0);
  assert.equal(result.kind, "ANNOUNCEMENT");
  assert.equal(result.employeeWords, 0);
  assert.equal(nonConversationTitle("ANNOUNCEMENT", turns[0]!.text), "Niet opgenomen: in gesprek");
});

test("a personalised busy greeting still matches on the shared phrase", () => {
  const turns = [turn(1, 1, "Igor Vernderick is op dit moment in gesprek")];
  assert.equal(classifyRecording(turns, 0).kind, "ANNOUNCEMENT");
});

test("repeated employee greetings into an unreachable announcement remain an announcement", () => {
  const turns = [
    turn(0, 0.5, "Hallo? Hallo?"),
    turn(1, 1, "Het nummer dat u heeft gekozen is tijdelijk niet bereikbaar."),
    turn(0, 5, "Goedemiddag, met Nand van Vlair. Kunt u mij horen?"),
  ];
  const result = classifyRecording(turns, 0);
  assert.equal(result.kind, "ANNOUNCEMENT");
  assert.equal(nonConversationTitle("ANNOUNCEMENT", turns[1]!.text), "Niet opgenomen: niet bereikbaar");
});

test("queue announcements without a human are announcements", () => {
  const turns = [turn(1, 0, "Al onze medewerkers zijn bezet. Een ogenblik geduld alstublieft.")];
  assert.equal(classifyRecording(turns, 0).kind, "ANNOUNCEMENT");
});

test("a voicemail greeting followed by a left message is classified as voicemail", () => {
  const turns = [
    turn(1, 0, "Hoi, dit is de voicemail van Kitty. Spreek een bericht in na de piep.", 5),
    turn(0, 6, "Hoi Kitty, met Nand van Vlair. Ik belde even over de demo van vorige week, bel me gerust terug op dit nummer. Fijne dag.", 8),
  ];
  const result = classifyRecording(turns, 0);
  assert.equal(result.kind, "VOICEMAIL_LEFT");
  assert.equal(nonConversationTitle("VOICEMAIL_LEFT", turns[0]!.text), "Voicemail ingesproken");
});

test("a voicemail greeting without a message is an announcement", () => {
  const turns = [turn(1, 0, "U bent verbonden met de voicemail van 06 1234. Spreek uw boodschap in na de toon.")];
  const result = classifyRecording(turns, 0);
  assert.equal(result.kind, "ANNOUNCEMENT");
  assert.equal(nonConversationTitle("ANNOUNCEMENT", turns[0]!.text), "Niet opgenomen: voicemail");
});

test("a person who says they are busy but keeps talking is a conversation", () => {
  const turns = [
    turn(0, 0, "Hoi Ewoud, met Nand van Vlair, bel ik gelegen?"),
    turn(1, 3, "Hé Nand, ik zit nu in gesprek, kan ik je over een uur terugbellen?"),
    turn(0, 7, "Ja prima, dan hoor ik je straks."),
  ];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("availability or voicemail mentioned by a person never counts as automation", () => {
  const available = [
    turn(0, 0, "Hoi, met Nand. Ja, prima."),
    turn(1, 2, "Ik ben nu beschikbaar, stuur de offerte maar."),
  ];
  assert.equal(classifyRecording(available, 0).kind, "CONVERSATION");
  const heard = [
    turn(1, 0, "Ik heb je voicemail gehoord, stuur me de informatie maar."),
    turn(0, 3, "Doe ik, dan stuur ik vanmiddag de informatie en de prijzen naar je toe, fijne dag nog."),
  ];
  assert.equal(classifyRecording(heard, 0).kind, "CONVERSATION");
});

test("a receptionist reporting that the contact is busy is a conversation", () => {
  const turns = [
    turn(1, 0, "Goedemorgen, Makelaarsgroep, met Monique."),
    turn(0, 2, "Hoi, met Nand van Vlair, is Jasper er?"),
    turn(1, 5, "Hij is op dit moment in gesprek, kan ik een boodschap doorgeven?"),
    turn(0, 8, "Graag, of hij mij terugbelt."),
  ];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("a short real conversation stays a conversation", () => {
  const turns = [
    turn(1, 0, "Met Jeroen."),
    turn(0, 1, "Hoi Jeroen, met Nand."),
    turn(1, 3, "Hoi, ik bel je zo terug, ik sta in de file."),
  ];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("a long other track is a conversation even when it quotes an announcement", () => {
  const words = Array.from({ length: 80 }, (_, index) => `woord${index}`).join(" ");
  const turns = [turn(1, 0, `${words} is op dit moment in gesprek`), turn(0, 3, "Ja.")];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("the employee channel index selects which track is the announcement", () => {
  const turns = [turn(0, 1, "Degene die u belt is op dit moment in gesprek.")];
  assert.equal(classifyRecording(turns, 1).kind, "ANNOUNCEMENT");
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("English network announcements are recognised", () => {
  const turns = [turn(1, 1, "The person you are calling is not available. Please leave a message after the tone.")];
  assert.equal(classifyRecording(turns, 0).kind, "ANNOUNCEMENT");
});

test("a receptionist who introduces herself or asks a question is a person", () => {
  const turns = [
    turn(0, 0, "Met Nand, is Jasper aanwezig?"),
    turn(1, 2, "Met Monique van Makelaarsgroep. Jasper is momenteel niet bereikbaar. Belt u morgen terug?"),
  ];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("a recorded greeting that promises to call back is still a mailbox", () => {
  const turns = [turn(1, 0, "Hoi, met Jasper. Ik bel je zo snel mogelijk terug. Laat een bericht achter na de piep.")];
  assert.equal(classifyRecording(turns, 0).kind, "ANNOUNCEMENT");
  assert.equal(nonConversationTitle("ANNOUNCEMENT", turns[0]!.text), "Niet opgenomen: voicemail");
});

test("passive carrier wording is an announcement", () => {
  for (const text of [
    "De persoon die u belt kan op dit moment niet worden bereikt.",
    "Het gekozen nummer wordt momenteel niet beantwoord.",
  ]) {
    assert.equal(classifyRecording([turn(1, 0, text)], 0).kind, "ANNOUNCEMENT", text);
  }
});

test("a receptionist explaining the contact cannot answer is a person, not a mailbox", () => {
  const turns = [
    turn(1, 0, "Goedemiddag, met Monique. Jasper kan nu niet opnemen. Belt u straks terug?"),
    turn(0, 4, "Ja, dat doe ik."),
  ];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
  assert.equal(classifyRecording(turns.map((t) => ({ ...t, channel: t.channel === 0 ? 1 : 0 as 0 | 1 })), 1).kind, "CONVERSATION");
});

test("a formal greeting marks a live reply even when it quotes network wording", () => {
  const turns = [
    turn(1, 0, "Goedemiddag, Jasper is momenteel niet bereikbaar. Ik geef uw nummer aan hem door."),
    turn(0, 4, "Dank u wel."),
  ];
  assert.equal(classifyRecording(turns, 0).kind, "CONVERSATION");
});

test("a greeting cut off by an immediate hang-up, with the employee silent, is not a conversation", () => {
  const truncated = [turn(1, 1, "Maurizio Hessels. Is op dit")];
  assert.equal(classifyRecording(truncated, 0).kind, "ANNOUNCEMENT");
  assert.equal(nonConversationTitle("ANNOUNCEMENT", truncated[0]!.text), "Niet opgenomen: in gesprek");
  const garbled = [turn(1, 2, "Eeluit bleek een molen.")];
  assert.equal(classifyRecording(garbled, 0).kind, "ANNOUNCEMENT");
  assert.equal(nonConversationTitle("ANNOUNCEMENT", garbled[0]!.text), "Niet opgenomen: geen gesprek");
  // The same few words with any employee speech remain a conversation.
  assert.equal(classifyRecording([...garbled, turn(0, 3, "Hoi, met Nand.")], 0).kind, "CONVERSATION");
});
