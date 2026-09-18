import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Config, EndpointIdentity } from "./config.js";
import { validateDeepgramCallback } from "./deepgram.js";
import type { RecordingJob } from "./job.js";
import { logEvent } from "./logger.js";
import type { RecordingOutbox } from "./outbox.js";
import type { AudioStorage } from "./storage.js";
import { mergeChannelTranscript } from "./transcript.js";
import { MAX_UPLOAD_BYTES, WavValidationError } from "./wav.js";

const MAX_CALLBACK_BYTES = 32 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS = 2;

export interface IngestServerDependencies {
  config: Pick<Config, "dedupePepper" | "deepgramCallbackToken" | "endpoints" | "port">;
  outbox: Pick<RecordingOutbox, "acceptTranscript" | "assertReady" | "enqueue" | "get">;
  retentionReady?: () => boolean;
  storage: Pick<AudioStorage, "deleteExact" | "upload">;
  writeLog?: (line: string) => void;
}

function tokenDigest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function authenticateEndpoint(token: string | null, endpoints: readonly EndpointIdentity[]): EndpointIdentity | null {
  const candidate = tokenDigest(token ?? "");
  let match: EndpointIdentity | null = null;
  for (const endpoint of endpoints) {
    if (timingSafeEqual(candidate, endpoint.tokenDigest)) match = endpoint;
  }
  return match;
}

export function createIngestServer(dependencies: IngestServerDependencies) {
  let initialized = false;
  let activeUploads = 0;
  const server = createServer(async (request, response) => {
    try {
      await route(request, response, dependencies, () => initialized, {
        acquireUpload: () => {
          if (activeUploads >= MAX_CONCURRENT_UPLOADS) return false;
          activeUploads += 1;
          return true;
        },
        releaseUpload: () => { activeUploads = Math.max(0, activeUploads - 1); },
      });
    } catch (error) {
      const category = error instanceof WavValidationError ? error.category : "request_failed";
      logEvent({ category, event: "request_rejected", status: "rejected" }, dependencies.writeLog);
      if (!response.headersSent) sendJson(response, error instanceof WavValidationError ? 422 : 503, { status: "rejected" });
      else response.destroy();
    }
  });
  server.requestTimeout = 60 * 60_000;
  server.headersTimeout = 60_000;

  return {
    server,
    async initialize(): Promise<void> {
      await dependencies.outbox.assertReady();
      initialized = true;
    },
    setNotReady(): void { initialized = false; },
  };
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  dependencies: IngestServerDependencies,
  isInitialized: () => boolean,
  uploads: { acquireUpload: () => boolean; releaseUpload: () => void },
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://ingest.invalid");
  if (request.method === "GET" && url.pathname === "/healthz") {
    sendJson(response, 200, { status: "ok" });
    return;
  }
  if (request.method === "GET" && url.pathname === "/readyz") {
    const ready = isInitialized() && await dependencyReady(dependencies);
    sendJson(response, ready ? 200 : 503, { status: ready ? "ready" : "not_ready" });
    return;
  }
  if (request.method === "POST" && url.pathname === "/deepgram/callback") {
    await handleDeepgramCallback(request, response, url, dependencies);
    return;
  }
  if ((request.method !== "PUT" && request.method !== "POST") || url.pathname !== "/easybell/recordings") {
    rejectJson(request, response, 404, { status: "not_found" });
    return;
  }
  if (!isInitialized() || !(await dependencyReady(dependencies))) {
    rejectJson(request, response, 503, { status: "not_ready" });
    return;
  }
  const tokenValues = url.searchParams.getAll("token");
  if (tokenValues.length !== 1 || [...url.searchParams.keys()].some((key) => key !== "token")) {
    rejectJson(request, response, 401, { status: "unauthorized" });
    return;
  }
  const endpoint = authenticateEndpoint(tokenValues[0] ?? null, dependencies.config.endpoints);
  if (!endpoint) {
    rejectJson(request, response, 401, { status: "unauthorized" });
    return;
  }
  const declaredLength = Number(request.headers["content-length"] ?? 0);
  if (request.headers["content-length"] !== undefined && (!Number.isSafeInteger(declaredLength) || declaredLength <= 0 || declaredLength > MAX_UPLOAD_BYTES)) {
    rejectJson(request, response, 413, { status: "rejected" });
    return;
  }
  if (!uploads.acquireUpload()) {
    rejectJson(request, response, 503, { status: "busy" });
    return;
  }

  request.setTimeout(60_000, () => request.destroy(new Error("upload_inactivity")));
  try {
    const stored = await dependencies.storage.upload(randomUUID(), request);
    const id = randomBytes(32).toString("hex");
    const dedupeKey = createHmac("sha256", dependencies.config.dedupePepper)
      .update(endpoint.name)
      .update(":")
      .update(stored.wav.sha256)
      .digest("hex");
    const job: RecordingJob = {
      attempt: 0,
      byteLength: stored.wav.byteLength,
      createdAt: new Date().toISOString(),
      durationSeconds: stored.wav.durationSeconds,
      endpointName: endpoint.name,
      extension: endpoint.extensions[0]!,
      key: stored.key,
      revision: 0,
      stage: "UPLOADED",
      versionId: stored.versionId,
    };
    const admitted = await dependencies.outbox.enqueue(id, dedupeKey, job);
    if (admitted.status === "DUPLICATE") {
      await dependencies.storage.deleteExact(stored.key, stored.versionId);
      logEvent({ event: "upload_duplicate", jobId: admitted.id, status: "duplicate" }, dependencies.writeLog);
      sendJson(response, 200, { id: admitted.id, status: "accepted" });
      return;
    }
    logEvent({ event: "upload_accepted", jobId: id, status: "queued" }, dependencies.writeLog);
    sendJson(response, 202, { id, status: "accepted" });
  } finally {
    uploads.releaseUpload();
  }
}

async function handleDeepgramCallback(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  dependencies: IngestServerDependencies,
): Promise<void> {
  const signatureValues = url.searchParams.getAll("signature");
  const jobValues = url.searchParams.getAll("job");
  if (
    signatureValues.length !== 1 ||
    jobValues.length !== 1 ||
    [...url.searchParams.keys()].some((key) => key !== "signature" && key !== "job") ||
    !/^[a-f0-9]{64}$/.test(jobValues[0] ?? "") ||
    !matchesCallbackSignature(
      signatureValues[0] ?? null,
      jobValues[0]!,
      dependencies.config.deepgramCallbackToken,
    )
  ) {
    rejectJson(request, response, 401, { status: "unauthorized" });
    return;
  }
  const id = jobValues[0]!;
  const job = await dependencies.outbox.get(id);
  if (!job) {
    rejectJson(request, response, 404, { status: "not_found" });
    return;
  }
  const payload = await readJson(request, MAX_CALLBACK_BYTES);
  const transcription = validateDeepgramCallback(payload, job.durationSeconds);
  if (job.deepgramRequestId && transcription.metadata.request_id !== job.deepgramRequestId) {
    rejectJson(request, response, 409, { status: "request_mismatch" });
    return;
  }
  const result = await dependencies.outbox.acceptTranscript(id, job, {
    ...job,
    attempt: 0,
    deepgramDurationSeconds: transcription.metadata.duration,
    deepgramRequestId: transcription.metadata.request_id,
    stage: "TRANSCRIPT_READY",
    ...(job.transcriptionSubmittedAt
      ? { transcriptionLatencyMs: Math.max(0, Date.now() - Date.parse(job.transcriptionSubmittedAt)) }
      : {}),
    turns: mergeChannelTranscript(transcription),
  });
  logEvent({ event: "transcript_callback", jobId: id, status: result.toLowerCase() }, dependencies.writeLog);
  sendJson(response, 202, { status: "accepted" });
}

async function readJson(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  request.setTimeout(60_000, () => request.destroy(new Error("callback_inactivity")));
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > maxBytes) throw new Error("callback_too_large");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("callback_invalid_json");
  }
}

async function dependencyReady(
  dependencies: Pick<IngestServerDependencies, "outbox" | "retentionReady">,
): Promise<boolean> {
  try {
    await dependencies.outbox.assertReady();
    return dependencies.retentionReady?.() ?? true;
  } catch {
    return false;
  }
}

function matchesCallbackSignature(signature: string | null, jobId: string, secret: string): boolean {
  if (!signature || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const supplied = Buffer.from(signature, "hex");
  const expected = createHmac("sha256", secret).update(jobId).digest();
  return timingSafeEqual(supplied, expected);
}

function rejectJson(request: IncomingMessage, response: ServerResponse, statusCode: number, body: Record<string, string>): void {
  response.shouldKeepAlive = false;
  response.setHeader("connection", "close");
  sendJson(response, statusCode, body);
  response.once("finish", () => request.destroy());
}

function sendJson(response: ServerResponse, statusCode: number, body: Record<string, string>): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
    "content-type": "application/json; charset=utf-8",
    "x-content-type-options": "nosniff",
  });
  response.end(payload);
}
