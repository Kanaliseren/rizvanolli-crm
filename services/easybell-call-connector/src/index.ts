import { AmiClient } from "./ami.js";
import { CallStatusTracker } from "./call-status.js";
import { loadConfig } from "./config.js";
import { amiReadiness, createHealthServer } from "./health.js";

function log(level: "info" | "warn" | "error", message: string, details: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ level, message, ...details, time: new Date().toISOString() })}\n`);
}

const config = loadConfig();
let client: AmiClient | undefined;
const statusTracker = new CallStatusTracker();
let statusSweepTimer: NodeJS.Timeout | undefined;

if (config.amiEnabled) {
  if (!config.amiTls) {
    log("warn", "AMI plaintext transport explicitly enabled");
  }
  client = new AmiClient({
    host: config.amiHost,
    port: config.amiPort,
    username: config.amiUsername!,
    secret: config.amiSecret!,
    tls: config.amiTls,
    staleAfterMs: config.staleAfterMs,
  });
  client.on("connectionError", (error: unknown) => {
    log("warn", "AMI connection failed", {
      error: error instanceof Error ? error.message : "unknown connection error",
    });
  });
  client.on("status", (status: { connected: boolean; authenticated: boolean }) => {
    if (!status.connected) statusTracker.discardActiveCalls();
    log("info", "AMI connection status changed", {
      connected: status.connected,
      authenticated: status.authenticated,
    });
  });
  client.on("frame", (frame) => statusTracker.ingest(frame));
  statusSweepTimer = setInterval(() => {
    for (const finalizedStatus of statusTracker.sweep()) {
      log("info", "AMI call classified", { status: finalizedStatus.status });
    }
  }, 1_000);
  client.start();
} else {
  log("info", "AMI connector staged with outbound connection disabled");
}

const healthServer = createHealthServer(config.port, () =>
  amiReadiness(
    config.amiEnabled,
    client?.getStatus() ?? { connected: false, authenticated: false },
    Date.now(),
    config.staleAfterMs,
  ),
);
log("info", "Health server listening", { port: config.port });

function shutdown(signal: string): void {
  log("info", "Shutting down", { signal });
  clearInterval(statusSweepTimer);
  client?.stop();
  healthServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
