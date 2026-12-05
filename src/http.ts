import { randomBytes, randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Server } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AttachmentService } from "./attachments.js";
import { authenticateHttp } from "./auth.js";
import { CloudAssistService } from "./cloudassist.js";
import { EnrollmentService } from "./enroll.js";
import { BusError, isBusError } from "./errors.js";
import { FileService, resolveFileStorage } from "./files.js";
import { applySecurityHeaders, readBody, writeJson } from "./http-util.js";
import { log } from "./logger.js";
import { createMcpServer } from "./mcp.js";
import type { MessageService } from "./service.js";
import type { BusConfig } from "./types.js";
import { handleWebRequest } from "./web.js";

type TlsOptions = { key: Buffer; cert: Buffer };

export function createBusHttpServer(
  config: BusConfig,
  service: MessageService,
  tls?: TlsOptions,
  attachments?: AttachmentService,
  enrollment?: EnrollmentService,
  files?: FileService,
  cloudAssist?: CloudAssistService,
): Server {
  const sessionSecret = randomBytes(32);
  const enroll = enrollment ?? new EnrollmentService(config);
  const fileService = files ?? new FileService(resolveFileStorage(config));
  const ops =
    cloudAssist ?? new CloudAssistService({ audit: service.opsAudit });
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

    applySecurityHeaders(res);
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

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

    try {
      if (
        await handleWebRequest(
          req,
          res,
          config,
          service,
          attachments,
          enroll,
          sessionSecret,
          Boolean(tls),
          url,
          fileService,
          ops,
        )
      ) {
        return;
      }
    } catch (error) {
      log("error", "web_unhandled_error", {
        request_id: requestId,
        message: error instanceof Error ? error.message : "unknown error",
      });
      if (!res.headersSent) {
        writeJson(res, 500, { error: { code: "INTERNAL", message: "internal server error" } });
      } else {
        res.end();
      }
      return;
    }

    if (path !== "/mcp") {
      writeJson(res, 404, { error: "not_found" });
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        allow: "GET, POST, OPTIONS",
        "access-control-allow-headers": "Authorization, Content-Type, X-Bus-Access-Key, MCP-Protocol-Version, Mcp-Session-Id",
        "access-control-allow-methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }

    if (req.method === "GET") {
      let sseAgent;
      try {
        sseAgent = authenticateHttp(config, req.headers, (token) =>
          enroll.hasInactiveInviteToken(token),
        );
      } catch (error) {
        log("warn", "auth_failed", {
          request_id: requestId,
          ip: req.socket.remoteAddress,
          channel: "sse",
          ...(isBusError(error) ? { code: error.code } : {}),
        });
        if (isBusError(error) && error.httpStatus === 403) {
          writeJson(res, 403, {
            jsonrpc: "2.0",
            error: { code: -32003, message: "forbidden" },
            id: null,
          });
          return;
        }
        res.setHeader("www-authenticate", 'Bearer realm="mcp"');
        writeJson(res, 401, {
          jsonrpc: "2.0",
          error: { code: -32001, message: "unauthorized" },
          id: null,
        });
        return;
      }

      // Experimental server->client channel from the 2025-06-18 Streamable
      // HTTP spec. Authentication is identical to POST /mcp; the connection
      // stays open and receives heartbeat comments plus `event: message`
      // frames for routed pushes.
      req.socket.setTimeout(0);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.flushHeaders();
      res.write("retry: 3000\n\n");
      service.sseRegistry.register(
        sseAgent.id,
        res,
        req.socket.remoteAddress ?? "unknown",
        typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
      );
      res.write(": connected\n\n");
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { allow: "GET, POST, OPTIONS" });
      res.end();
      return;
    }

    let agent;
    try {
      agent = authenticateHttp(config, req.headers, (token) =>
        enroll.hasInactiveInviteToken(token),
      );
    } catch (error) {
      log("warn", "auth_failed", {
        request_id: requestId,
        ip: req.socket.remoteAddress,
        ...(isBusError(error) ? { code: error.code } : {}),
      });
      if (isBusError(error) && error.httpStatus === 403) {
        writeJson(res, 403, {
          jsonrpc: "2.0",
          error: { code: -32003, message: "forbidden" },
          id: null,
        });
        return;
      }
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

    const mcpServer = createMcpServer(service, agent, fileService);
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
