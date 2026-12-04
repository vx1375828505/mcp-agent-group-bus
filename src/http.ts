import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Server } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { authenticateHttp } from "./auth.js";
import { BusError, isBusError } from "./errors.js";
import { log } from "./logger.js";
import { createMcpServer } from "./mcp.js";
import type { MessageService } from "./service.js";
import type { BusConfig } from "./types.js";

type TlsOptions = { key: Buffer; cert: Buffer };

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const lengthHeader = req.headers["content-length"];
    if (lengthHeader) {
      const length = Number(lengthHeader);
      if (Number.isFinite(length) && length > maxBytes) {
        reject(new BusError("INVALID_ARGUMENT", "request body too large", 413));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        finish(() => {
          reject(new BusError("INVALID_ARGUMENT", "request body too large", 413));
          req.destroy();
        });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      finish(() => {
        const raw = Buffer.concat(chunks).toString("utf8");
        if (!raw.trim()) {
          reject(new BusError("INVALID_ARGUMENT", "empty request body"));
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(new BusError("INVALID_ARGUMENT", "invalid JSON body"));
        }
      });
    });
    req.on("error", (error) => {
      finish(() => reject(error));
    });
  });
}

export function createBusHttpServer(
  config: BusConfig,
  service: MessageService,
  tls?: TlsOptions,
): Server {
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const requestId = randomUUID();
    const startedAt = Date.now();
    res.on("finish", () => {
      log("info", "http_request", {
        request_id: requestId,
        method: req.method,
        path: req.url?.split("?")[0],
        status: res.statusCode,
        latency_ms: Date.now() - startedAt,
      });
    });

    const path = req.url?.split("?")[0] ?? "/";

    if (req.method === "GET" && path === "/healthz") {
      writeJson(res, 200, {
        ok: true,
        service: "mcp-agent-group-bus",
        transport: "http",
        tls: Boolean(tls),
        time: new Date().toISOString(),
      });
      return;
    }

    if (path !== "/mcp") {
      writeJson(res, 404, { error: "not_found" });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        allow: "POST, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, X-Bus-Access-Key, MCP-Protocol-Version, Mcp-Session-Id",
        "access-control-allow-methods": "POST, OPTIONS",
      });
      res.end();
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST, OPTIONS" });
      res.end();
      return;
    }

    let agent;
    try {
      agent = authenticateHttp(config, req.headers);
    } catch (error) {
      log("warn", "auth_failed", {
        request_id: requestId,
        ip: req.socket.remoteAddress,
      });
      res.setHeader("www-authenticate", 'Bearer realm="mcp"');
      writeJson(res, 401, {
        jsonrpc: "2.0",
        error: { code: -32001, message: "unauthorized" },
        id: null,
      });
      return;
    }

    let body: unknown;
    try {
      body = await readBody(req, config.maxBodyBytes);
    } catch (error) {
      const status = isBusError(error) ? error.httpStatus : 400;
      writeJson(res, status, {
        jsonrpc: "2.0",
        error: { code: -32600, message: isBusError(error) ? error.message : "invalid request" },
        id: null,
      });
      return;
    }

    const mcpServer = createMcpServer(service, agent);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      void transport.close().catch(() => undefined);
      void mcpServer.close().catch(() => undefined);
    };
    res.on("close", cleanup);

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (error) {
      log("error", "mcp_request_failed", {
        request_id: requestId,
        message: error instanceof Error ? error.message : "unknown error",
      });
      if (!res.headersSent) {
        writeJson(res, 500, {
          jsonrpc: "2.0",
          error: { code: -32603, message: "internal error" },
          id: null,
        });
      } else {
        res.end();
      }
    } finally {
      if (res.writableEnded) cleanup();
    }
  };

  return tls ? createHttpsServer(tls, handler) : createHttpServer(handler);
}
