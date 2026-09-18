import { createHash } from "node:crypto";
import { z } from "zod";

const tokenSchema = z.string().min(43).max(256).refine(
  (value) => !/\s/.test(value),
  "upload tokens cannot contain whitespace",
);

const extensionListSchema = z.string().min(1).max(512).transform((value, context) => {
  const extensions = [...new Set(value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0))];
  if (extensions.length === 0 || extensions.some((entry) => entry.length > 64)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "expected comma-separated extensions of at most 64 characters" });
    return z.NEVER;
  }
  return extensions;
});

const environmentSchema = z.object({
  CLIPROXY_BASE_URL: z.string().url().default("http://cliproxy.railway.internal:8317/v1"),
  CREATE_FOLLOW_UP_TASKS: z.enum(["true", "false"]).default("false"),
  DEDUPE_PEPPER: tokenSchema,
  DEEPGRAM_API_KEY: z.string().min(1),
  DEEPGRAM_CALLBACK_TOKEN: tokenSchema,
  DREN_INTERNAL_EXTENSION: extensionListSchema,
  DREN_UPLOAD_TOKEN: tokenSchema,
  DREN_WORKSPACE_MEMBER_ID: z.string().uuid().optional(),
  EMPLOYEE_CHANNEL_INDEX: z.enum(["0", "1"]).optional(),
  NAND_INTERNAL_EXTENSION: extensionListSchema,
  NAND_UPLOAD_TOKEN: tokenSchema,
  NAND_WORKSPACE_MEMBER_ID: z.string().uuid().optional(),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  PUBLIC_BASE_URL: z.string().url().refine((value) => value.startsWith("https://")),
  RECORDING_S3_ACCESS_KEY_ID: z.string().min(1),
  RECORDING_S3_BUCKET: z.string().min(3),
  RECORDING_S3_ENDPOINT: z.string().url().optional(),
  RECORDING_S3_PREFIX: z.literal("temporary/easybell-recordings/v1/"),
  RECORDING_S3_REGION: z.string().min(1),
  RECORDING_S3_SECRET_ACCESS_KEY: z.string().min(1),
  REDIS_URL: z.string().url(),
  TWENTY_API_KEY: z.string().min(1),
  TWENTY_BASE_URL: z.string().url(),
});

export interface EndpointIdentity {
  /** Every Twenty `internalExtension` value the AMI connector may store for this employee's calls. */
  extensions: readonly string[];
  name: "dren" | "nand";
  tokenDigest: Buffer;
  workspaceMemberId?: string;
}

export interface Config {
  cliproxyBaseUrl: string;
  createFollowUpTasks: boolean;
  dedupePepper: string;
  deepgramApiKey: string;
  deepgramCallbackToken: string;
  employeeChannelIndex?: 0 | 1;
  endpoints: readonly EndpointIdentity[];
  port: number;
  publicBaseUrl: string;
  redisUrl: string;
  s3: {
    accessKeyId: string;
    bucket: string;
    endpoint?: string;
    prefix: string;
    region: string;
    secretAccessKey: string;
  };
  twentyApiKey: string;
  twentyBaseUrl: string;
}

function digestToken(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): Config {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path[0]).filter(Boolean))];
    throw new Error(`Invalid configuration: ${names.join(", ")}`);
  }
  const value = parsed.data;
  if (value.NAND_UPLOAD_TOKEN === value.DREN_UPLOAD_TOKEN) {
    throw new Error("NAND_UPLOAD_TOKEN and DREN_UPLOAD_TOKEN must differ");
  }
  if (
    value.DEEPGRAM_CALLBACK_TOKEN === value.NAND_UPLOAD_TOKEN ||
    value.DEEPGRAM_CALLBACK_TOKEN === value.DREN_UPLOAD_TOKEN
  ) {
    throw new Error("DEEPGRAM_CALLBACK_TOKEN must differ from both upload tokens");
  }
  return {
    cliproxyBaseUrl: withoutTrailingSlash(value.CLIPROXY_BASE_URL),
    createFollowUpTasks: value.CREATE_FOLLOW_UP_TASKS === "true",
    dedupePepper: value.DEDUPE_PEPPER,
    deepgramApiKey: value.DEEPGRAM_API_KEY,
    deepgramCallbackToken: value.DEEPGRAM_CALLBACK_TOKEN,
    endpoints: [
      {
        extensions: value.NAND_INTERNAL_EXTENSION,
        name: "nand",
        tokenDigest: digestToken(value.NAND_UPLOAD_TOKEN),
        ...(value.NAND_WORKSPACE_MEMBER_ID ? { workspaceMemberId: value.NAND_WORKSPACE_MEMBER_ID } : {}),
      },
      {
        extensions: value.DREN_INTERNAL_EXTENSION,
        name: "dren",
        tokenDigest: digestToken(value.DREN_UPLOAD_TOKEN),
        ...(value.DREN_WORKSPACE_MEMBER_ID ? { workspaceMemberId: value.DREN_WORKSPACE_MEMBER_ID } : {}),
      },
    ],
    port: value.PORT,
    publicBaseUrl: withoutTrailingSlash(value.PUBLIC_BASE_URL),
    redisUrl: value.REDIS_URL,
    s3: {
      accessKeyId: value.RECORDING_S3_ACCESS_KEY_ID,
      bucket: value.RECORDING_S3_BUCKET,
      prefix: value.RECORDING_S3_PREFIX,
      region: value.RECORDING_S3_REGION,
      secretAccessKey: value.RECORDING_S3_SECRET_ACCESS_KEY,
      ...(value.RECORDING_S3_ENDPOINT ? { endpoint: value.RECORDING_S3_ENDPOINT } : {}),
    },
    twentyApiKey: value.TWENTY_API_KEY,
    twentyBaseUrl: withoutTrailingSlash(value.TWENTY_BASE_URL),
    ...(value.EMPLOYEE_CHANNEL_INDEX
      ? { employeeChannelIndex: Number(value.EMPLOYEE_CHANNEL_INDEX) as 0 | 1 }
      : {}),
  };
}
