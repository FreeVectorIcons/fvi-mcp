import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";
import type { ToolDefinition, ToolHost, ToolResult, ToolUiBinding } from "./types.js";

export type RegisteredToolEntry = {
  definition: ToolDefinition;
  tool: ReturnType<McpServer["registerTool"]>;
};

function hostInputSchema(definition: ToolDefinition, host: ToolHost): z.ZodRawShape {
  if (host.readLocalFile || !definition.localOnlyInputs?.length) return definition.inputSchema;
  const localOnly = new Set<string>(definition.localOnlyInputs);
  return Object.fromEntries(
    Object.entries(definition.inputSchema).filter(([key]) => !localOnly.has(key)),
  );
}

/** Adds `structuredContent` from the text payload. Text stays, so clients without MCP Apps lose nothing. */
async function withStructuredContent(result: ToolResult, binding: ToolUiBinding, host: ToolHost): Promise<ToolResult> {
  const text = result.content[0]?.text;
  if (typeof text !== "string") return result;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return result;
  }
  const structured = binding.toStructured(payload);
  if (!binding.enrich) return { ...result, structuredContent: structured };
  try {
    return { ...result, structuredContent: await binding.enrich(structured, payload, host) };
  } catch {
    // Previews are an extra. The view still gets its tiles, with placeholders.
    return { ...result, structuredContent: structured };
  }
}

/**
 * Registers definitions in order. Write tools are skipped entirely when `includeWrites` is false.
 * `ui` attaches MCP App views to some tools. Omit it for hosts that do not serve `ui://` resources.
 */
export function registerTools(
  server: McpServer,
  host: ToolHost,
  definitions: readonly ToolDefinition[],
  options: { includeWrites: boolean; ui?: Readonly<Record<string, ToolUiBinding>> },
): RegisteredToolEntry[] {
  const entries: RegisteredToolEntry[] = [];
  for (const definition of definitions) {
    if (!options.includeWrites && definition.scope !== "read") continue;
    const binding = options.ui?.[definition.name];
    const tool = server.registerTool(
      definition.name,
      {
        title: definition.title,
        description: definition.description,
        inputSchema: hostInputSchema(definition, host),
        // The title is set twice because hosts differ in which field they show on an approval card.
        annotations: { ...definition.annotations, title: definition.title },
        ...(binding ? { _meta: { ui: { resourceUri: binding.resourceUri } } } : {}),
      } as never,
      (async (args: Record<string, unknown>) => {
        const result = await definition.handler(host, args as never);
        return binding ? await withStructuredContent(result, binding, host) : result;
      }) as never,
    );
    entries.push({ definition, tool });
  }
  return entries;
}
