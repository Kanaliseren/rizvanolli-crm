import { AmiClient } from "./ami.js";
import { loadConfig } from "./config.js";
import { anonymizeFrame, type AmiFrame } from "./frames.js";
import { amiReadiness, createHealthServer } from "./health.js";

function log(level: "info" | "warn" | "error", message: string, details: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ level, message, ...details, time: new Date().toISOString() })}\n`);
}

const config = loadConfig();
let client: AmiClient | undefined;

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
  });
  client.on("frame", (frame: AmiFrame) => {
    if (frame.Event || frame.Response) {
      log("info", frame.Event ? "AMI probe event" : "AMI probe response", {
        frame: anonymizeFrame(frame, config.probeHashKey!),
      });
    }
  });
  client.on("connectionError", (error: unknown) => {
    log("warn", "AMI connection failed", {
      error: error instanceof Error ? error.message : "unknown connection error",
    });
  });
  client.on("status", (status: { connected: boolean; authenticated: boolean }) => {
    log("info", "AMI connection status changed", {
      connected: status.connected,
      authenticated: status.authenticated,
    });
  });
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
  client?.stop();
  healthServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
