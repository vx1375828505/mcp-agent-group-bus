import type { ServerResponse } from "node:http";
import { log } from "./logger.js";

/** Heartbeat interval for idle GET /mcp SSE connections. */
export const SSE_HEARTBEAT_MS = 20_000;

type SseConnection = {
  agentId: string;
  remoteIp: string;
  connectedAt: number;
  response: ServerResponse;
  timer?: NodeJS.Timeout;
  closed: boolean;
};

type AgentCounters = {
  connectedTotal: number;
  lastConnectedAt: string | null;
  sentTotal: number;
};

export type SseAgentStats = {
  connections: number;
  connectedTotal: number;
  lastConnectedAt: string | null;
  sentTotal: number;
};

/**
 * Registry of live server-sent-event connections opened with GET /mcp.
 *
 * The MCP spec (2025-06-18) allows a client to open a GET SSE stream so the
 * server can push messages. This is purely experimental here: the request /
 * response POST channel remains the source of truth, and clients that never
 * open this stream keep pulling with read_messages.
 */
export class SseRegistry {
  private readonly connections = new Map<string, Set<SseConnection>>();
  private readonly counters = new Map<string, AgentCounters>();

  register(
    agentId: string,
    response: ServerResponse,
    remoteIp: string,
    userAgent?: string,
  ): void {
    const connection: SseConnection = {
      agentId,
      remoteIp,
      connectedAt: Date.now(),
      response,
      closed: false,
    };
    connection.timer = this.startHeartbeat(connection);

    let set = this.connections.get(agentId);
    if (!set) {
      set = new Set();
      this.connections.set(agentId, set);
    }
    set.add(connection);

    const counters = this.counterFor(agentId);
    counters.connectedTotal += 1;
    counters.lastConnectedAt = new Date().toISOString();

    const cleanup = () => this.unregister(connection);
    response.on("close", cleanup);
    response.on("error", cleanup);

    log("info", "sse_connected", {
      agent_id: agentId,
      ip: remoteIp,
      user_agent: userAgent ?? null,
      connections: set.size,
    });
  }

  /** Write one `event: message` frame to every live connection of this agent. */
  send(agentId: string, payload: unknown): number {
    const set = this.connections.get(agentId);
    if (!set || set.size === 0) return 0;
    const frame = `event: message\ndata: ${JSON.stringify(payload)}\n\n`;
    let sent = 0;
    for (const connection of [...set]) {
      if (connection.closed || connection.response.writableEnded) {
        this.unregister(connection);
        continue;
      }
      try {
        connection.response.write(frame);
        sent += 1;
      } catch {
        this.unregister(connection);
      }
    }
    if (sent > 0) this.counterFor(agentId).sentTotal += sent;
    return sent;
  }

  stats(): Record<string, SseAgentStats> {
    const ids = new Set([...this.connections.keys(), ...this.counters.keys()]);
    const result: Record<string, SseAgentStats> = {};
    for (const id of ids) {
      const counters = this.counters.get(id);
      result[id] = {
        connections: this.connections.get(id)?.size ?? 0,
        connectedTotal: counters?.connectedTotal ?? 0,
        lastConnectedAt: counters?.lastConnectedAt ?? null,
        sentTotal: counters?.sentTotal ?? 0,
      };
    }
    return result;
  }

  close(): void {
    for (const set of this.connections.values()) {
      for (const connection of [...set]) this.unregister(connection);
    }
    this.connections.clear();
  }

  private startHeartbeat(connection: SseConnection): NodeJS.Timeout {
    const timer = setInterval(() => {
      if (connection.closed || connection.response.writableEnded) {
        this.unregister(connection);
        return;
      }
      try {
        connection.response.write(": ping\n\n");
      } catch {
        this.unregister(connection);
      }
    }, SSE_HEARTBEAT_MS);
    timer.unref?.();
    return timer;
  }

  private counterFor(agentId: string): AgentCounters {
    let counters = this.counters.get(agentId);
    if (!counters) {
      counters = { connectedTotal: 0, lastConnectedAt: null, sentTotal: 0 };
      this.counters.set(agentId, counters);
    }
    return counters;
  }

  private unregister(connection: SseConnection): void {
    if (connection.closed) return;
    connection.closed = true;
    if (connection.timer) clearInterval(connection.timer);
    const set = this.connections.get(connection.agentId);
    if (set) {
      set.delete(connection);
      if (set.size === 0) this.connections.delete(connection.agentId);
    }
    if (!connection.response.writableEnded) {
      try {
        connection.response.end();
      } catch {
        // The socket may already be gone; nothing else to do.
      }
    }
    log("info", "sse_disconnected", {
      agent_id: connection.agentId,
      ip: connection.remoteIp,
      duration_ms: Date.now() - connection.connectedAt,
    });
  }
}
