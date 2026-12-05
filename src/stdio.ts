import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { FileService } from "./files.js";
import { log } from "./logger.js";
import { createMcpServer } from "./mcp.js";
import type { MessageService } from "./service.js";
import type { AgentConfig } from "./types.js";

export async function runStdio(
  service: MessageService,
  agent: AgentConfig,
  files?: FileService,
): Promise<void> {
  const server = createMcpServer(service, agent, files);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("info", "stdio_started", { agent_id: agent.id, agent_name: agent.name });
}
