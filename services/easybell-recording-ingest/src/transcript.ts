import { z } from "zod";

const wordSchema = z.object({
  confidence: z.number().min(0).max(1).optional(),
  end: z.number().nonnegative(),
  punctuated_word: z.string().max(256).optional(),
  start: z.number().nonnegative(),
  word: z.string().max(256),
});

const alternativeSchema = z.object({
  transcript: z.string(),
  words: z.array(wordSchema),
});

export const deepgramResponseSchema = z.object({
  metadata: z.object({
    channels: z.literal(2),
    duration: z.number().positive().max(3_601),
    request_id: z.string().uuid(),
  }),
  results: z.object({
    channels: z.tuple([
      z.object({ alternatives: z.tuple([alternativeSchema]).rest(alternativeSchema) }),
      z.object({ alternatives: z.tuple([alternativeSchema]).rest(alternativeSchema) }),
    ]),
  }),
});

export type DeepgramResponse = z.infer<typeof deepgramResponseSchema>;

export interface TranscriptTurn {
  channel: 0 | 1;
  end: number;
  start: number;
  text: string;
}

function cleanToken(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const TURN_GAP_SECONDS = 1.25;

export function mergeChannelTranscript(response: DeepgramResponse): TranscriptTurn[] {
  // Group each channel's words into turns independently so short overlapping
  // speech on the other track does not fragment a speaker's sentence.
  const turns: TranscriptTurn[] = [];
  response.results.channels.forEach((channel, channelIndex) => {
    const words = channel.alternatives[0].words
      .map((word) => ({
        channel: channelIndex as 0 | 1,
        end: word.end,
        start: word.start,
        text: cleanToken(word.punctuated_word ?? word.word),
      }))
      .filter((word) => word.text.length > 0)
      .sort((left, right) => left.start - right.start);
    let current: TranscriptTurn | undefined;
    for (const word of words) {
      if (current && word.start - current.end <= TURN_GAP_SECONDS) {
        current.text = `${current.text} ${word.text}`;
        current.end = Math.max(current.end, word.end);
      } else {
        current = { ...word };
        turns.push(current);
      }
    }
  });

  if (turns.length === 0) throw new Error("callback_contains_no_speech");
  return turns.sort((left, right) => left.start - right.start || left.channel - right.channel);
}

function timestamp(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  const remainder = whole % 60;
  return [hours, minutes, remainder].map((value) => value.toString().padStart(2, "0")).join(":");
}

export interface SpeakerLabels {
  customer?: string;
  employee?: string;
}

export function renderTranscript(
  turns: readonly TranscriptTurn[],
  employeeChannel?: 0 | 1,
  speakers: SpeakerLabels = {},
): string {
  const employee = speakers.employee ?? "Medewerker";
  const customer = speakers.customer ?? "Klant";
  return turns.map((turn) => {
    const label = employeeChannel === undefined
      ? `Kanaal ${turn.channel + 1}`
      : turn.channel === employeeChannel ? employee : customer;
    return `[${timestamp(turn.start)}] ${label}: ${turn.text}`;
  }).join("\n\n");
}
