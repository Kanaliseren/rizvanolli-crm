import { z } from "zod";
import { persistedCallSummarySchema } from "./summary.js";

const turnSchema = z.object({
  channel: z.union([z.literal(0), z.literal(1)]),
  end: z.number().nonnegative(),
  start: z.number().nonnegative(),
  text: z.string().min(1),
});

export const recordingJobSchema = z.object({
  attempt: z.number().int().nonnegative(),
  byteLength: z.number().int().positive(),
  callbackDeadlineAt: z.string().datetime({ offset: true }).optional(),
  callId: z.string().uuid().optional(),
  callEndedAt: z.string().datetime({ offset: true }).optional(),
  companyId: z.string().uuid().optional(),
  /** Linked Company name at correlation time; only used as a recogniser keyterm. */
  companyName: z.string().min(1).max(120).optional(),
  createdAt: z.string().datetime({ offset: true }),
  /** Linked Person first name at correlation time; the default transcript label for the other party. */
  customerName: z.string().min(1).max(120).optional(),
  /** Linked Person last name at correlation time; used for keyterms and to let the model verify the speaker. */
  customerLastName: z.string().min(1).max(120).optional(),
  deepgramDurationSeconds: z.number().positive().max(3_601).optional(),
  deepgramRequestId: z.string().uuid().optional(),
  durationSeconds: z.number().positive().max(3_600),
  endpointName: z.enum(["nand", "dren"]),
  /** First configured extension at upload time; correlation uses the live endpoint extension list. */
  extension: z.string().min(1),
  key: z.string().min(1),
  personId: z.string().uuid().optional(),
  failureCategory: z.string().min(1).max(100).optional(),
  resumeStage: z.enum([
    "UPLOADED",
    "TRANSCRIBING",
    "TRANSCRIPTION_SUBMITTING",
    "AWAITING_TRANSCRIPT",
    "TRANSCRIPT_READY",
    "AWAITING_CHANNEL_MAPPING",
    "SUMMARIZING",
    "SUMMARY_IN_FLIGHT",
    "UPDATING_TWENTY",
    "DELETING_AUDIO",
  ]).optional(),
  revision: z.number().int().nonnegative(),
  stage: z.enum([
    "UPLOADED",
    "TRANSCRIBING",
    "TRANSCRIPTION_SUBMITTING",
    "AWAITING_TRANSCRIPT",
    "TRANSCRIPT_READY",
    "AWAITING_CHANNEL_MAPPING",
    "SUMMARIZING",
    "SUMMARY_IN_FLIGHT",
    "UPDATING_TWENTY",
    "DELETING_AUDIO",
    "FAILED",
  ]),
  summary: persistedCallSummarySchema.optional(),
  turns: z.array(turnSchema).optional(),
  transcriptionLatencyMs: z.number().int().nonnegative().optional(),
  transcriptionSubmittedAt: z.string().datetime({ offset: true }).optional(),
  versionId: z.string().min(1),
}).strict();

export type RecordingJob = z.infer<typeof recordingJobSchema>;
