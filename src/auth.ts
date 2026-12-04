import { timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { BusError } from "./errors.js";
import type { AgentConfig, BusConfig } from "./types.js";

function headerValue(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}

function parseBearer(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match?.[1]?.trim();
}

export function safeEqual(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function authenticateHttp(config: BusConfig, headers: IncomingHttpHeaders): AgentConfig {
  // password 模式校验访问口令；none 模式跳过。缺失/错误都返回同一个 401。
  if (config.authMode !== "none") {
    const accessKey = headerValue(headers, "x-bus-access-key");
    if (!safeEqual(accessKey, config.accessKey)) {
      throw new BusError("UNAUTHORIZED", "unauthorized", 401);
    }
  }

  const token = parseBearer(headerValue(headers, "authorization"));
  if (!token) {
    // 无口令模式下允许不带 token，使用配置的默认身份；password 模式必须带 token。
    if (config.authMode === "none" && config.defaultAgent) {
      return config.defaultAgent;
    }
    throw new BusError("UNAUTHORIZED", "unauthorized", 401);
  }

  let matched: AgentConfig | undefined;
  for (const agent of config.agents) {
    if (safeEqual(token, agent.token)) {
      matched = agent;
    }
  }
  if (!matched) {
    throw new BusError("UNAUTHORIZED", "unauthorized", 401);
  }
  return matched;
}
