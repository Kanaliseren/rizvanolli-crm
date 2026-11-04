import { EventEmitter } from "node:events";
import net from "node:net";
import tls from "node:tls";
import { AmiFrameDecoder, amiValue, type AmiFrame } from "./frames.js";

export interface AmiClientOptions {
  host: string;
  port: number;
  username: string;
  secret: string;
  tls: boolean;
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
  staleAfterMs?: number;
}

export interface AmiStatus {
  connected: boolean;
  authenticated: boolean;
  lastFrameAt?: number;
  lastError?: string;
}

export class AmiClient extends EventEmitter {
  private socket?: net.Socket;
  private readonly decoder = new AmiFrameDecoder();
  private reconnectTimer?: NodeJS.Timeout;
  private pingTimer?: NodeJS.Timeout;
  private authenticationTimer?: NodeJS.Timeout;
  private lastPingSentAt: number | undefined;
  private retryMs = 1_000;
  private stopped = true;
  private readonly status: AmiStatus = { connected: false, authenticated: false };

  constructor(private readonly options: AmiClientOptions) {
    super();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.authenticationTimer);
    clearInterval(this.pingTimer);
    this.socket?.destroy();
  }

  getStatus(): AmiStatus {
    return { ...this.status };
  }

  private connect(): void {
    this.decoder.reset();
    const connected = () => {
      const connectTimeoutMs = this.options.connectTimeoutMs ?? 15_000;
      socket.setTimeout(0);
      this.status.connected = true;
      delete this.status.lastError;
      this.send({
        Action: "Login",
        ActionID: "connector-login",
        UserName: this.options.username,
        Secret: this.options.secret,
      });
      this.authenticationTimer = setTimeout(() => {
        socket.destroy(new Error("AMI authentication timed out"));
      }, Math.min(connectTimeoutMs, 3_000));
      this.emit("status", this.getStatus());
    };

    const socket = this.options.tls
      ? tls.connect(
          {
            host: this.options.host,
            port: this.options.port,
            servername: this.options.host,
            rejectUnauthorized: true,
          },
          connected,
        )
      : net.createConnection(
          { host: this.options.host, port: this.options.port },
          connected,
        );
    this.socket = socket;
    socket.setKeepAlive(true, 30_000);
    socket.setTimeout(this.options.connectTimeoutMs ?? 15_000, () => {
      socket.destroy(new Error("AMI connection timed out"));
    });

    // @types/node 26 types "data" as string | Buffer; no encoding is set, so
    // chunks arrive as Buffers, but normalize defensively for the decoder.
    socket.on("data", (chunk) => this.consume(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
    socket.on("error", (error) => {
      this.status.lastError = error instanceof Error ? error.message : "AMI connection error";
      this.emit("connectionError", error);
    });
    socket.on("close", () => {
      clearTimeout(this.authenticationTimer);
      clearInterval(this.pingTimer);
      this.lastPingSentAt = undefined;
      this.decoder.reset();
      this.status.connected = false;
      this.status.authenticated = false;
      this.emit("status", this.getStatus());
      if (this.stopped) return;
      const delay = this.retryMs + Math.floor(Math.random() * 500);
      this.retryMs = Math.min(this.retryMs * 2, 30_000);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
  }

  private send(fields: Record<string, string>): void {
    if (!this.socket?.writable) return;
    const message = `${Object.entries(fields)
      .map(([key, value]) => `${key}: ${value}`)
      .join("\r\n")}\r\n\r\n`;
    this.socket.write(message);
  }

  private startHeartbeat(): void {
    clearInterval(this.pingTimer);
    const pingIntervalMs = this.options.pingIntervalMs ?? 30_000;
    const staleAfterMs = this.options.staleAfterMs ?? 90_000;
    const heartbeat = () => {
      const now = Date.now();
      if (this.lastPingSentAt) {
        if (now - this.lastPingSentAt >= staleAfterMs) {
          this.socket?.destroy(new Error("AMI heartbeat timed out"));
        }
        return;
      }
      this.lastPingSentAt = now;
      this.send({ Action: "Ping", ActionID: `ping-${now}` });
    };
    heartbeat();
    this.pingTimer = setInterval(heartbeat, pingIntervalMs);
  }

  private consume(data: Buffer): void {
    let frames: AmiFrame[];
    try {
      frames = this.decoder.push(data);
    } catch (error) {
      this.decoder.reset();
      this.status.lastError = error instanceof Error ? error.message : "Invalid AMI frame";
      this.emit("connectionError", error);
      this.socket?.destroy();
      return;
    }

    for (const frame of frames) {
      this.status.lastFrameAt = Date.now();
      this.lastPingSentAt = undefined;
      const actionId = amiValue(frame, "ActionID");
      if (actionId === "connector-login") {
        clearTimeout(this.authenticationTimer);
        this.status.authenticated = amiValue(frame, "Response") === "Success";
        if (!this.status.authenticated) {
          this.status.lastError = amiValue(frame, "Message") ?? "AMI login rejected";
          this.emit("status", this.getStatus());
          this.socket?.destroy(new Error("AMI login rejected"));
          continue;
        }

        this.retryMs = 1_000;
        this.startHeartbeat();
        this.emit("status", this.getStatus());
      }
      this.emit("frame", frame satisfies AmiFrame);
    }
  }
}
