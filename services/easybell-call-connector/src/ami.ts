import { EventEmitter } from "node:events";
import net from "node:net";
import tls from "node:tls";
import { AmiFrameDecoder, type AmiFrame } from "./frames.js";

export interface AmiClientOptions {
  host: string;
  port: number;
  username: string;
  secret: string;
  tls: boolean;
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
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
    clearInterval(this.pingTimer);
    this.socket?.destroy();
  }

  getStatus(): AmiStatus {
    return { ...this.status };
  }

  private connect(): void {
    this.decoder.reset();
    const connected = () => {
      socket.setTimeout(0);
      this.status.connected = true;
      delete this.status.lastError;
      this.send({
        Action: "Login",
        ActionID: "connector-login",
        Username: this.options.username,
        Secret: this.options.secret,
        Events: "call",
      });
      this.pingTimer = setInterval(() => {
        this.send({ Action: "Ping", ActionID: `ping-${Date.now()}` });
      }, this.options.pingIntervalMs ?? 30_000);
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

    socket.on("data", (chunk) => this.consume(chunk.toString("utf8")));
    socket.on("error", (error) => {
      this.status.lastError = error instanceof Error ? error.message : "AMI connection error";
      this.emit("connectionError", error);
    });
    socket.on("close", () => {
      clearInterval(this.pingTimer);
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

  private consume(data: string): void {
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
      if (frame.ActionID === "connector-login") {
        this.status.authenticated = frame.Response === "Success";
        if (this.status.authenticated) {
          this.retryMs = 1_000;
        }
        if (!this.status.authenticated) {
          this.status.lastError = frame.Message ?? "AMI login rejected";
        }
        this.emit("status", this.getStatus());
      }
      this.emit("frame", frame satisfies AmiFrame);
    }
  }
}
