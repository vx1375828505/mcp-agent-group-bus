#!/usr/bin/env node
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { AttachmentService } from "./attachments.js";
import { loadConfig, requireStdioAgent } from "./config.js";
import { MessageStore, openDatabase } from "./db.js";
import { BusError } from "./errors.js";
import { FileService } from "./files.js";
import { createBusHttpServer } from "./http.js";
import { log } from "./logger.js";
import { MessageService } from "./service.js";
import { runStdio } from "./stdio.js";
import { SERVER_NAME, SERVER_VERSION } from "./mcp.js";
import type { BusConfig, TransportKind } from "./types.js";

function usage(): string {
  return `Usage: node dist/cli.js [--transport stdio|http] [--cleanup-attachments]

Environment:
  BUS_AGENTS            JSON array of {id,name,token} (required)
  BUS_AGENTS_FILE       Path to JSON file with the same array (optional, overrides BUS_AGENTS)
  BUS_AGENT_TOKEN       Agent token for stdio transport (required for stdio)
  BUS_AUTH_MODE         none (default) or password; password requires BUS_ACCESS_KEY
  BUS_ACCESS_KEY        Shared access key for HTTP password mode (min 16 chars)
  BUS_DEFAULT_AGENT     Agent id used when authMode=none and no token is sent (optional)
  BUS_HOST              HTTP bind host (default 127.0.0.1)
  BUS_PORT / PORT       HTTP port (default 8787)
  BUS_DB_PATH           SQLite path (default ./data/bus.db)
  BUS_DEFAULT_TOPIC     Default topic (default general)
  BUS_BURST_LIMIT       Max consecutive messages per room+sender before a cooldown (default 5)
  BUS_BURST_COOLDOWN_MS Burst cooldown in milliseconds (default 10000)
  BUS_TLS_CERT          TLS certificate path (optional)
  BUS_TLS_KEY           TLS private key path (optional)
  BUS_ATTACHMENT_DIR    Image directory (default ./data/attachments)
  BUS_ATTACHMENT_MAX_BYTES  Max uploaded image bytes (default 10485760)
  BUS_ATTACHMENT_RETENTION_DAYS  Cleanup retention (default 30)
  BUS_ATTACHMENT_KEEP_ORIGINAL   Keep original images (default false)
  BUS_PUBLIC_BASE_URL   Public origin used in attachment URLs (optional)
  BUS_PUSH_ENABLED      Enable callback pushes (default true)
  BUS_PUSH_TIMEOUT_MS   Per-attempt callback timeout (default 2500)
  BUS_PUSH_MAX_ATTEMPTS Total attempts per delivery (default 4)
  BUS_PUSH_BASE_DELAY_MS  First retry delay (default 500, doubles each retry)
  BUS_PUSH_MAX_DELAY_MS   Retry delay cap (default 8000)
  BUS_FILES_DIR         Server file root, one folder per project (default ./data/files)
  BUS_FILES_MAX_BYTES   Max bytes per uploaded file (default 10485760)
  BUS_FILES_TOTAL_MAX_BYTES  Total storage limit (default 2147483648)
  BUS_FILES_IMAGE_MAX_BYTES     Max compressed image bytes (default 524288)
  BUS_FILES_IMAGE_MAX_DIMENSION Max compressed image edge (default 1600)

Agent callback (agents.json):
  callback_url / callback_socket   Local HTTP endpoint or unix socket path
  callback_secret                  Optional signing secret (defaults to BUS_ACCESS_KEY, then token)

HTTP headers:
  Authorization: Bearer <agent token>
  X-Bus-Access-Key: <BUS_ACCESS_KEY>
`;
}

function parseArgs(argv: string[]): {
  transport?: TransportKind;
  help: boolean;
  version: boolean;
  cleanupAttachments: boolean;
} {
  let transport: TransportKind | undefined;
  let help = false;
  let version = false;
  let cleanupAttachments = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      version = true;
      continue;
    }
    if (arg === "--cleanup-attachments") {
      cleanupAttachments = true;
      continue;
    }
    if (arg === "--transport") {
      const value = argv[index + 1];
      if (value !== "stdio" && value !== "http") {
        throw new BusError("INVALID_ARGUMENT", "--transport must be stdio or http");
      }
      transport = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--transport=")) {
      const value = arg.slice("--transport=".length);
      if (value !== "stdio" && value !== "http") {
        throw new BusError("INVALID_ARGUMENT", "--transport must be stdio or http");
      }
      transport = value;
      continue;
    }
    throw new BusError("INVALID_ARGUMENT", `unknown argument: ${arg}`);
  }

  return { transport, help, version, cleanupAttachments };
}

function loadTls(config: BusConfig): { key: Buffer; cert: Buffer } | undefined {
  if (!config.tlsCertPath || !config.tlsKeyPath) return undefined;
  try {
    return {
      cert: readFileSync(config.tlsCertPath),
      key: readFileSync(config.tlsKeyPath),
    };
  } catch {
    throw new BusError("INVALID_ARGUMENT", "cannot read BUS_TLS_CERT/BUS_TLS_KEY files");
  }
}

function listen(server: Server, config: BusConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(usage());
    return;
  }
  if (args.version) {
    process.stdout.write(`${SERVER_NAME} ${SERVER_VERSION}\n`);
    return;
  }

  const config = loadConfig(args.transport);
  const db = openDatabase(config.dbPath);
  const store = new MessageStore(db);
  const attachments = new AttachmentService(store, config);
  const service = new MessageService(store, config, attachments);
  const files = new FileService(config.fileStorage);
  // 旧版本软删除的项目板已在 openDatabase 中物理清理，这里同步移除遗留的文件目录。
  const prunedProjects = files.pruneOrphans(store.listBoards().map((board) => board.id));
  if (prunedProjects.length > 0) {
    log("info", "files_prune_orphans", { projects: prunedProjects });
  }

  if (args.cleanupAttachments) {
    const result = attachments.cleanup();
    log("info", "attachments_cleanup", {
      retention_days: config.attachmentRetentionDays,
      deleted: result.deleted,
      freed_bytes: result.freed_bytes,
    });
    store.close();
    return;
  }

  const shutdown = (server?: Server) => {
    const done = () => {
      try {
        service.close();
      } catch {
        // ignore push dispatcher close errors during shutdown
      }
      try {
        store.close();
      } catch {
        // ignore close errors during shutdown
      }
      process.exit(0);
    };
    if (server) {
      server.close(done);
      server.closeAllConnections();
      setTimeout(() => process.exit(1), 5000).unref();
    } else {
      done();
    }
  };

  if (config.transport === "stdio") {
    process.on("SIGINT", () => {
      log("info", "shutdown", { signal: "SIGINT" });
      shutdown();
    });
    process.on("SIGTERM", () => {
      log("info", "shutdown", { signal: "SIGTERM" });
      shutdown();
    });
    const agent = requireStdioAgent(config);
    log("info", "startup", {
      transport: "stdio",
      db_path: config.dbPath,
      agents: config.agents.map((item) => item.id),
      agent_id: agent.id,
    });
    await runStdio(service, agent, files);
    return;
  }

  const tls = loadTls(config);
  const server = createBusHttpServer(config, service, tls, attachments, undefined, files);  await listen(server, config);
  const displayHost = config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
  log("info", "startup", {
    transport: "http",
    scheme: tls ? "https" : "http",
    host: config.host,
    port: config.port,
    local_url: `${tls ? "https" : "http"}://${displayHost}:${config.port}`,
    db_path: config.dbPath,
    agents: config.agents.map((item) => item.id),
    tls: Boolean(tls),
  });

  process.on("SIGINT", () => {
    log("info", "shutdown", { signal: "SIGINT" });
    shutdown(server);
  });
  process.on("SIGTERM", () => {
    log("info", "shutdown", { signal: "SIGTERM" });
    shutdown(server);
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "unknown error";
  log("error", "fatal", { message });
  process.exit(1);
});
