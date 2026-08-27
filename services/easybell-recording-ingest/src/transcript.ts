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

export function mergeChannelTranscript(response: DeepgramResponse): TranscriptTurn[] {
  const words = response.results.channels.flatMap((channel, channelIndex) =>
    channel.alternatives[0].words.map((word) => ({
      channel: channelIndex as 0 | 1,
      end: word.end,
      start: word.start,
      text: cleanToken(word.punctuated_word ?? word.word),
    })),
  ).filter((word) => word.text.length > 0)
    .sort((left, right) => left.start - right.start || left.channel - right.channel);

  if (!words.some((word) => word.channel === 0) || !words.some((word) => word.channel === 1)) {
    throw new Error("both_channels_must_contain_speech");
  }

  const turns: TranscriptTurn[] = [];
  for (const word of words) {
    const previous = turns.at(-1);
    if (previous && previous.channel === word.channel && word.start - previous.end <= 1.25) {
      previous.text = `${previous.text} ${word.text}`;
      previous.end = Math.max(previous.end, word.end);
    } else {
      turns.push({ ...word });
    }
  }
  return turns;
}

function timestamp(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  const remainder = whole % 60;
  return [hours, minutes, remainder].map((value) => value.toString().padStart(2, "0")).join(":");
}

export function renderTranscript(turns: readonly TranscriptTurn[], employeeChannel?: 0 | 1): string {
  return turns.map((turn) => {
    const label = employeeChannel === undefined
      ? `Kanaal ${turn.channel + 1}`
      : turn.channel === employeeChannel ? "Medewerker" : "Klant";
    return `[${timestamp(turn.start)}] ${label}: ${turn.text}`;
  }).join("\n\n");
}
