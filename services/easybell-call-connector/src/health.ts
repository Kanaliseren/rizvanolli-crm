import http, { type Server } from "node:http";
import type { AmiStatus } from "./ami.js";

export interface Readiness {
  ready: boolean;
  reason: string;
}

export function amiReadiness(
  enabled: boolean,
  status: AmiStatus,
  now: number,
  staleAfterMs: number,
  syncReady = true,
): Readiness {
  if (!enabled) return { ready: false, reason: "AMI connection is staged but disabled" };
  if (!status.connected) return { ready: false, reason: "AMI is disconnected" };
  if (!status.authenticated) return { ready: false, reason: "AMI is not authenticated" };
  if (!status.lastFrameAt || now - status.lastFrameAt > staleAfterMs) {
    return { ready: false, reason: "AMI frame stream is stale" };
  }
  if (!syncReady) return { ready: false, reason: "Call synchronization is unavailable" };
  return { ready: true, reason: "AMI stream is healthy" };
}

export function createHealthServer(port: number, readiness: () => Readiness): Server {
  return http.createServer((request, response) => {
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("cache-control", "no-store");

    if (request.url === "/healthz") {
      response.writeHead(200).end(JSON.stringify({ live: true }));
      return;
    }

    if (request.url === "/readyz") {
      const state = readiness();
      response.writeHead(state.ready ? 200 : 503).end(JSON.stringify(state));
      return;
    }

    response.writeHead(404).end(JSON.stringify({ error: "not found" }));
  }).listen(port);
}
