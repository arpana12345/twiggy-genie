// Phase 2, Step 3: the MCP tools.  (Phase 4, Step 2: now a thin loop over the shared registry.)
//
// The tools themselves (name, description, input schema, what they run) live in
// src/lib/tools/registry.ts, shared with Genie, so both expose EXACTLY the same tools.
// This file only adapts them to MCP: registerTool + turning the outcome into a CallToolResult.
// No business rules live here. Allergen/diet blocks, the confirmation code,
// the Rs 2000 check, closed restaurants, injection cleaning: all in src/lib/services,
// so they apply no matter which AI calls us, or what it was told.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createLogger } from "@/lib/debug";
import type { User } from "@/lib/services/auth";
import { mcpOutputSchema } from "@/lib/tools/output-schemas";
import { TOOLS, callTool, toolInstructions, type ToolOutcome } from "@/lib/tools/registry";

const log = createLogger("mcp:tool");

export const SERVER_NAME = "twiggy";
export const SERVER_VERSION = "1.0.0";

/** Instructions the AI receives when it connects (sent in the "initialize" reply). */
export const serverInstructions = toolInstructions;

/** Tool outcome -> MCP result: JSON text + structuredContent, or isError with the code. */
function toMcpResult(outcome: ToolOutcome): CallToolResult {
  if (outcome.ok) {
    const data = outcome.data;
    const structured = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : { result: data };
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: structured };
  }
  const { code, message, details } = outcome;
  return {
    isError: true,
    content: [{ type: "text", text: `${code}: ${message}${details ? `\n${JSON.stringify(details)}` : ""}` }],
    structuredContent: { error: { code, message, ...(details ? { details } : {}) } },
  };
}

// ---------------------------------------------------------------------------
// The server: one per request (stateless), bound to the logged-in user.
// ---------------------------------------------------------------------------
export function createMcpServer(user: User): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION, title: "Twiggy food ordering" },
    { instructions: serverInstructions(user) },
  );

  for (const def of TOOLS) {
    const hasInput = Object.keys(def.input).length > 0;
    server.registerTool(
      def.name,
      {
        title: def.title,
        description: def.description,
        ...(hasInput ? { inputSchema: def.input } : {}),
        outputSchema: mcpOutputSchema(def.output),
        annotations: def.annotations,
      },
      // The SDK has already checked args against inputSchema before calling us.
      async (...cbArgs: unknown[]) => toMcpResult(await callTool(def, user, hasInput ? cbArgs[0] : {}, log)),
    );
  }

  log.debug("server created", { user_id: user.id, tools: TOOLS.length });
  return server;
}
