import type { IncomingMessage, ServerResponse } from "node:http";
import { BusError } from "./errors.js";

export function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader(
    "content-security-policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  );
  res.setHeader("permissions-policy", "geolocation=(), microphone=(), camera=()");
  res.setHeader("cross-origin-resource-policy", "same-origin");
}

export function writeJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

export function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const lengthHeader = req.headers["content-length"];
    if (lengthHeader) {
      const length = Number(lengthHeader);
      if (Number.isFinite(length) && length > maxBytes) {
        reject(new BusError("ATTACHMENT_TOO_LARGE", "request body too large", 413));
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
          reject(new BusError("ATTACHMENT_TOO_LARGE", "request body too large", 413));
          req.destroy();
        });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      finish(() => resolve(Buffer.concat(chunks)));
    });
    req.on("error", (error) => {
      finish(() => reject(error));
    });
  });
}

export async function readBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const raw = (await readRawBody(req, maxBytes)).toString("utf8");
  if (!raw.trim()) {
    throw new BusError("INVALID_ARGUMENT", "empty request body");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new BusError("INVALID_ARGUMENT", "invalid JSON body");
  }
}
