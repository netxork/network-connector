import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readLocalhostHistory } from "./history.js";
import { HISTORY_SCHEMA, HISTORY_TURN_LIMIT, HISTORY_TEXT_LIMIT, HISTORY_NAME_LIMIT } from "./schema.js";

export type ToolContext = {
  supabaseUrl: string | undefined;
  accessToken: string | undefined;
  fetchImpl?: typeof fetch;
};

const turnSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string().max(HISTORY_TEXT_LIMIT),
  createdAt: z.string().nullable(),
}).strict();

const historyOutput = {
  schema: z.literal(HISTORY_SCHEMA),
  schemaVersion: z.literal(1),
  historyDate: z.string(),
  bundleIdentifier: z.literal("com.network.localhost"),
  agentID: z.string(),
  agentName: z.string().max(HISTORY_NAME_LIMIT),
  selection: z.enum(["pinned", "mostChatted"]),
  chatCount: z.number().int(),
  storage: z.literal("network"),
  allowed: z.literal(true),
  turns: z.array(turnSchema).max(HISTORY_TURN_LIMIT),
};

const READ_TOOL = "read_localhost_main_agent_history";

function registerHistoryTool(server: McpServer, context: ToolContext): void {
  server.registerTool(
    READ_TOOL,
    {
      title: "Read localhost main-agent history",
      description:
        "Read the signed-in person's stored localhost main-agent history for one local day, for Grok Bot. " +
        `The post is schema ${HISTORY_SCHEMA}. historyDate is that person's local calendar day, YYYY-MM-DD. ` +
        "The person is whoever signed in. This tool does not take another person's id or another local agent's id. " +
        "Only the pinned main local agent is in that day. The daily post keeps that agent's turns from the past 24 hours. " +
        "Other localhost agents stay out of this read. The stored day is Network cloud.",
      inputSchema: z.object({
        historyDate: z.string().describe("The person's local day, YYYY-MM-DD."),
      }).strict(),
      outputSchema: historyOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ historyDate }) => {
      const result = await readLocalhostHistory({
        supabaseUrl: context.supabaseUrl,
        accessToken: context.accessToken,
        historyDate,
        fetchImpl: context.fetchImpl,
      });
      if (!result.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: result.error }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(result.history) }],
        structuredContent: result.history,
      };
    },
  );
}

/** Tools on the general Network connector. The history read is the first. */
export function registerTools(server: McpServer, context: ToolContext): void {
  registerHistoryTool(server, context);
}

export function createNetworkServer(context: ToolContext): McpServer {
  const server = new McpServer(
    { name: "network", version: "0.1.0" },
    {
      instructions:
        "Grok Bot uses this connector to read one signed-in person's stored localhost main-agent history for a local day. " +
        "The stored day is the pinned main agent's past 24 hours on Network cloud. Other localhost agents are not in that day.",
    },
  );
  registerTools(server, context);
  return server;
}

export function accessTokenFromHeader(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return undefined;
  const match = /^Bearer\s+(\S+)$/.exec(value);
  return match?.[1];
}
