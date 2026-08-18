import http, { type Server } from "node:http";

export interface Readiness {
  ready: boolean;
  reason: string;
}

/**
 * Everything `/readyz` is allowed to see. All of it is operational state:
 * counts, flags and timestamps, never message content.
 */
export interface InboxHealth {
  /** A used FORCE_RECONCILE nonce is still present in the environment. */
  forceReconcileNonceSpent: boolean;
  /** A message inside its retry budget is currently blocking the cursor. */
  ingestStalled: boolean;
  /** The daily deletion sweep refused to run because a source crawl failed. */
  sourceCrawlFailed: boolean;
  /**
   * A permanent source/API/permission/schema fault stopped synchronization.
   * Nothing is written or deleted afterwards; an operator must intervene.
   */
  syncHalted: boolean;
  /** The opaque category of the fault that halted synchronization. */
  haltCategory?: string;
  lastTickAt?: number;
  quarantineCount: number;
  redisReady: boolean;
  shuttingDown: boolean;
  syncEnabled: boolean;
}

export function inboxReadiness(
  state: InboxHealth,
  now: number,
  staleAfterMs: number,
): Readiness {
  if (state.shuttingDown) return { ready: false, reason: "Connector is shutting down" };
  // A staged deploy with the master switch off is a *healthy* deploy: §9 Phase
  // 3 requires a successful `/readyz` from a connector deployed with
  // EMAIL_SYNC_ENABLED=false, before sync is switched on. The process has no
  // dependencies in that mode — it reads nothing and writes nothing — so the
  // remaining checks, which all describe running synchronization, do not apply.
  if (!state.syncEnabled) return { ready: true, reason: "Email sync is staged and disabled" };
  if (state.syncHalted) {
    return {
      ready: false,
      reason: `Synchronization halted on a source or schema fault: ${
        state.haltCategory ?? "unknown"
      }`,
    };
  }
  if (!state.redisReady) return { ready: false, reason: "Redis is unavailable" };
  if (state.sourceCrawlFailed) {
    return { ready: false, reason: "Source message crawl failed; reconciliation is suspended" };
  }
  if (state.forceReconcileNonceSpent) {
    return { ready: false, reason: "FORCE_RECONCILE nonce is spent and must be removed" };
  }
  if (state.ingestStalled) return { ready: false, reason: "Ingest is stalled on a retrying message" };
  if (state.quarantineCount > 0) return { ready: false, reason: "Quarantine is not empty" };
  if (!state.lastTickAt || now - state.lastTickAt > staleAfterMs) {
    return { ready: false, reason: "Sync has not completed a recent tick" };
  }
  return { ready: true, reason: "Email sync is healthy" };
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
