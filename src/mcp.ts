import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { MessageService } from "./service.js";
import { registerTools } from "./tools.js";
import type { AgentConfig } from "./types.js";

export const SERVER_NAME = "mcp-agent-group-bus";
export const SERVER_VERSION = "0.2.0";

export function createMcpServer(service: MessageService, agent: AgentConfig): McpServer {
  service.touchAgent(agent);
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });
  registerTools(server, service, agent);
  return server;
}
