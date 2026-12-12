import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UI_RESOURCE_MIME_TYPE, UI_RESOURCES } from "./bindings.js";

/** Serves every MCP App view as a `ui://` resource. Used by the local stdio server and the hosted endpoint. */
export function registerUiResources(server: McpServer): void {
  for (const resource of UI_RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      { mimeType: UI_RESOURCE_MIME_TYPE, description: "FreeVectorIcons MCP App view" },
      async () => ({
        contents: [{ uri: resource.uri, mimeType: UI_RESOURCE_MIME_TYPE, text: resource.html, _meta: { ui: { prefersBorder: true } } }],
      }),
    );
  }
}
