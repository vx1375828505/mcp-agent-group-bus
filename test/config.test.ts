import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { BusError } from "../src/errors.js";

const ONE_AGENT = JSON.stringify([
  { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" },
]);

const TWO_AGENTS = JSON.stringify([
  { id: "agent-a", name: "Agent A", token: "token-agent-a-000001" },
  { id: "agent-b", name: "Agent B", token: "token-agent-b-000002" },
]);

const EMPTY_TOKEN_AGENT = JSON.stringify([
  { id: "agent-a", name: "Agent A", token: "" },
]);

beforeEach(() => {
  vi.stubEnv("BUS_AGENTS", ONE_AGENT);
  vi.stubEnv("BUS_AUTH_MODE", "");
  vi.stubEnv("BUS_ACCESS_KEY", "");
  vi.stubEnv("BUS_DEFAULT_AGENT", "");
  vi.stubEnv("BUS_TLS_CERT", "");
  vi.stubEnv("BUS_TLS_KEY", "");
  vi.stubEnv("BUS_ATTACHMENT_DIR", "");
  vi.stubEnv("BUS_ATTACHMENT_MAX_BYTES", "");
  vi.stubEnv("BUS_ATTACHMENT_RETENTION_DAYS", "");
  vi.stubEnv("BUS_ATTACHMENT_KEEP_ORIGINAL", "");
  vi.stubEnv("BUS_PUBLIC_BASE_URL", "");
  vi.stubEnv("BUS_BURST_LIMIT", "");
  vi.stubEnv("BUS_BURST_COOLDOWN_MS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("auth mode configuration", () => {
  it("defaults to none mode and selects the only agent as the tokenless identity", () => {
    const config = loadConfig("http");
    expect(config.authMode).toBe("none");
    expect(config.accessKey).toBeUndefined();
    expect(config.defaultAgent?.id).toBe("agent-a");
  });

  it("loads password mode with a valid access key", () => {
    vi.stubEnv("BUS_AUTH_MODE", "password");
    vi.stubEnv("BUS_ACCESS_KEY", "test-access-key-0123456789");
    const config = loadConfig("http");
    expect(config.authMode).toBe("password");
    expect(config.accessKey).toBe("test-access-key-0123456789");
  });

  it("rejects password mode without an access key", () => {
    vi.stubEnv("BUS_AUTH_MODE", "password");
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("rejects an access key when password mode is not explicitly enabled", () => {
    vi.stubEnv("BUS_ACCESS_KEY", "test-access-key-0123456789");
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("rejects an access key in explicit none mode", () => {
    vi.stubEnv("BUS_AUTH_MODE", "none");
    vi.stubEnv("BUS_ACCESS_KEY", "test-access-key-0123456789");
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("rejects an unknown auth mode", () => {
    vi.stubEnv("BUS_AUTH_MODE", "off");
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("leaves no tokenless identity when multiple agents are configured", () => {
    vi.stubEnv("BUS_AGENTS", TWO_AGENTS);
    expect(loadConfig("http").defaultAgent).toBeUndefined();
  });

  it("resolves an explicit default agent for tokenless requests", () => {
    vi.stubEnv("BUS_AGENTS", TWO_AGENTS);
    vi.stubEnv("BUS_DEFAULT_AGENT", "agent-b");
    expect(loadConfig("http").defaultAgent?.id).toBe("agent-b");
  });

  it("rejects an unknown default agent", () => {
    vi.stubEnv("BUS_AGENTS", TWO_AGENTS);
    vi.stubEnv("BUS_DEFAULT_AGENT", "agent-c");
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("allows an empty agent token in none mode", () => {
    vi.stubEnv("BUS_AGENTS", EMPTY_TOKEN_AGENT);
    const config = loadConfig("http");
    expect(config.authMode).toBe("none");
    expect(config.defaultAgent?.id).toBe("agent-a");
  });

  it("rejects an empty agent token in password mode", () => {
    vi.stubEnv("BUS_AGENTS", EMPTY_TOKEN_AGENT);
    vi.stubEnv("BUS_AUTH_MODE", "password");
    vi.stubEnv("BUS_ACCESS_KEY", "test-access-key-0123456789");
    expect(() => loadConfig("http")).toThrow(BusError);
  });
});

describe("burst rate limit configuration", () => {
  it("defaults to 5 consecutive messages and a 10s cooldown", () => {
    const config = loadConfig("http");
    expect(config.burstLimit).toBe(5);
    expect(config.burstCooldownMs).toBe(10_000);
  });

  it("reads the threshold and cooldown from environment variables", () => {
    vi.stubEnv("BUS_BURST_LIMIT", "3");
    vi.stubEnv("BUS_BURST_COOLDOWN_MS", "2500");
    const config = loadConfig("http");
    expect(config.burstLimit).toBe(3);
    expect(config.burstCooldownMs).toBe(2500);
  });

  it("rejects a non-positive cooldown", () => {
    vi.stubEnv("BUS_BURST_COOLDOWN_MS", "0");
    expect(() => loadConfig("http")).toThrow(BusError);
  });
});

describe("push callback configuration", () => {
  it("parses a callback URL and keeps it on the agent", () => {
    vi.stubEnv(
      "BUS_AGENTS",
      JSON.stringify([
        {
          id: "agent-a",
          name: "Agent A",
          token: "token-agent-a-000001",
          callback_url: "http://127.0.0.1:8788/push",
        },
      ]),
    );
    const config = loadConfig("http");
    expect(config.agents[0].callbackUrl).toBe("http://127.0.0.1:8788/push");
    expect(config.pushEnabled).toBe(true);
    expect(config.pushTimeoutMs).toBe(2500);
    expect(config.pushMaxAttempts).toBe(4);
  });

  it("parses a unix socket callback and a per-agent secret", () => {
    vi.stubEnv(
      "BUS_AGENTS",
      JSON.stringify([
        {
          id: "agent-a",
          name: "Agent A",
          token: "token-agent-a-000001",
          callback_socket: "/run/agent-a/push.sock",
          callback_secret: "agent-secret-0123456789",
        },
      ]),
    );
    const config = loadConfig("http");
    expect(config.agents[0].callbackSocket).toBe("/run/agent-a/push.sock");
    expect(config.agents[0].callbackSecret).toBe("agent-secret-0123456789");
  });

  it("rejects both callback_url and callback_socket on the same agent", () => {
    vi.stubEnv(
      "BUS_AGENTS",
      JSON.stringify([
        {
          id: "agent-a",
          name: "Agent A",
          token: "token-agent-a-000001",
          callback_url: "http://127.0.0.1:8788/push",
          callback_socket: "/run/agent-a/push.sock",
        },
      ]),
    );
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("rejects a callback that has no usable signing secret", () => {
    vi.stubEnv(
      "BUS_AGENTS",
      JSON.stringify([
        {
          id: "agent-a",
          name: "Agent A",
          token: "",
          callback_url: "http://127.0.0.1:8788/push",
        },
      ]),
    );
    expect(() => loadConfig("http")).toThrow(BusError);
  });

  it("reads push retry tuning from environment variables", () => {
    vi.stubEnv("BUS_PUSH_ENABLED", "false");
    vi.stubEnv("BUS_PUSH_TIMEOUT_MS", "1500");
    vi.stubEnv("BUS_PUSH_MAX_ATTEMPTS", "3");
    vi.stubEnv("BUS_PUSH_BASE_DELAY_MS", "100");
    vi.stubEnv("BUS_PUSH_MAX_DELAY_MS", "1000");
    const config = loadConfig("http");
    expect(config.pushEnabled).toBe(false);
    expect(config.pushTimeoutMs).toBe(1500);
    expect(config.pushMaxAttempts).toBe(3);
    expect(config.pushBaseDelayMs).toBe(100);
    expect(config.pushMaxDelayMs).toBe(1000);
  });
});
