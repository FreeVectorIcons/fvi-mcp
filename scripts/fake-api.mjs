/**
 * A local stand-in for the FVI API that grants every scope and capability, and
 * a helper that lists tools from a built server over stdio against it.
 */
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ALL_SCOPES = ["read", "write:assets", "write:collection", "write:records", "delete"];
const ALL_CAPABILITIES = {
  designMd: true,
  purpose: true,
  versionUpload: true,
  versionHistory: true,
  batchDownloadUrls: true,
};

// Original demo artwork, authored for the preview. No real brands.
const COMPASS_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/></svg>';
const ANCHOR_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.5"/><path d="M12 7.5V21"/><path d="M6 12H4a8 8 0 0 0 16 0h-2"/></svg>';
const LANTERN_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3h6"/><path d="M8 6h8l1 3v8l-2 3H9l-2-3V9z"/><path d="M12 11v4"/></svg>';
const WAVE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9c2.5-3 5-3 7.5 0s5 3 7.5 0 3-2 5-1"/><path d="M2 15c2.5-3 5-3 7.5 0s5 3 7.5 0 3-2 5-1"/></svg>';
const PEAK_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="m2 20 7-13 4 7 2-3 7 9z"/></svg>';
const TENT_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3 2 20h20zm0 7 5 8H7z" fill-rule="evenodd"/></svg>';
const MAP_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5.5 9 3v15l-6 2.5zM15 6l6-2.5v15L15 21z"/><path d="M10 3.2 14 6v15l-4-2.8z" opacity=".6"/></svg>';
const FLAG_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M5 3h2v18H5z"/><path d="M8 4h11l-3 4.5 3 4.5H8z"/></svg>';
// Brand-style artwork with its own colours: one bright, one dark (to check the specimen backing on a dark host).
const TRAILHEAD_LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#0f9d8a"/><path d="M14 46 28 20l8 14 5-8 9 20z" fill="#ffffff"/><circle cx="46" cy="18" r="5" fill="#f5a623"/></svg>';
const WAYFINDER_BADGE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="6" y="6" width="52" height="52" rx="12" fill="#1c2541"/><path d="m32 14 8 18-8 18-8-18z" fill="#3a7bd5"/><circle cx="32" cy="32" r="4" fill="#1c2541"/></svg>';

const SAMPLE_ASSETS = [
  { assetId: "ast_compass", collectionItemId: "itm_compass", name: "Compass mark", assetKind: "svg", contentType: "image/svg+xml", category: "Icons" },
  // The API reports an explicit metadata kind when one was set, and a charset on the type.
  { assetId: "ast_trailhead", collectionItemId: "itm_trailhead", name: "Trailhead logo", assetKind: "Logo", contentType: "image/svg+xml; charset=utf-8", category: "Brand" },
  { assetId: "ast_wayfinder", collectionItemId: "itm_wayfinder", name: "Wayfinder badge", assetKind: "svg", contentType: "image/svg+xml", category: "Brand" },
  { assetId: "ast_md", collectionItemId: "itm_md", name: "DESIGN.md", assetKind: "markdown", contentType: "text/markdown", category: "Brand" },
  { assetId: "ast_pdf", collectionItemId: "itm_pdf", name: "Wayfinder brief", assetKind: "pdf", contentType: "application/pdf", category: "Brand" },
];

/** What the asset content route returns for the SVG assets above. */
const ASSET_CONTENT = {
  ast_compass: { contentType: "image/svg+xml", text: COMPASS_ICON },
  ast_trailhead: { contentType: "image/svg+xml; charset=utf-8", text: `<?xml version="1.0" encoding="UTF-8"?>${TRAILHEAD_LOGO}` },
  ast_wayfinder: { contentType: "image/svg+xml", text: WAYFINDER_BADGE },
};

const SAMPLE_PACKS = [
  { slug: "empowering-fitness", name: "Empowering fitness", gallery: { itemCount: 148, shareToken: "shr_outline" } },
  { slug: "trail-and-camp", name: "Trail and camp", gallery: { itemCount: 96, shareToken: "shr_filled" } },
  { slug: "material-design-icons", name: "Material design icons", gallery: { itemCount: 8218 } },
];

/** Public gallery items per share token, served on `/api/share/:token/items` (the preview points the server's site origin here). */
const SHARE_ITEMS = {
  shr_outline: [COMPASS_ICON, ANCHOR_ICON, LANTERN_ICON, WAVE_ICON],
  shr_filled: [PEAK_ICON, TENT_ICON, MAP_ICON, FLAG_ICON],
};

/** Sample responses for the read tools the tests and the host preview call. */
const SAMPLE_ROUTES = {
  "/mcp/collections/col_contract/assets": { assets: SAMPLE_ASSETS },
  "/packs/catalog": { packs: SAMPLE_PACKS },
};

export async function startFakeApi() {
  let flags = {};
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && SAMPLE_ROUTES[req.url]) {
      res.end(JSON.stringify(SAMPLE_ROUTES[req.url]));
      return;
    }
    const content = /^\/mcp\/collections\/col_contract\/assets\/([^/?]+)\/content$/.exec(req.url ?? "");
    if (req.method === "GET" && content && ASSET_CONTENT[content[1]]) {
      const body = ASSET_CONTENT[content[1]];
      res.end(JSON.stringify({ asset: SAMPLE_ASSETS.find((asset) => asset.assetId === content[1]), content: { ...body, encoding: "utf-8", sizeBytes: body.text.length, truncated: false } }));
      return;
    }
    const share = /^\/api\/share\/([^/?]+)\/items(?:\?|$)/.exec(req.url ?? "");
    if (req.method === "GET" && share && SHARE_ITEMS[share[1]]) {
      res.end(JSON.stringify({ items: SHARE_ITEMS[share[1]].map((svg) => ({ catalogIcon: { svg } })) }));
      return;
    }
    if (req.url === "/feature-flags") {
      res.end(JSON.stringify({ flags }));
      return;
    }
    if (req.url === "/mcp/whoami") {
      res.end(JSON.stringify({
        tokenId: "tok_contract",
        collectionId: "col_contract",
        tokenKind: "collection",
        scopes: ALL_SCOPES,
        capabilities: ALL_CAPABILITIES,
      }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "NOT_FOUND" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const apiUrl = `http://127.0.0.1:${server.address().port}`;

  /** Runs `use` against a connected client for the built server. The client is closed afterwards. */
  async function withClient(serverFile, use, extraEnv = {}, runFlags = {}) {
    flags = runFlags;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverFile],
      env: {
        PATH: process.env.PATH ?? "",
        FVI_API_URL: apiUrl,
        FVI_TOKEN: `fvi_col_${"a".repeat(43)}`,
        FVI_LOG_LEVEL: "error",
        ...extraEnv,
      },
      stderr: "ignore",
    });
    const client = new Client({ name: "fvi-mcp-contract", version: "0.0.0" });
    await client.connect(transport);
    try {
      return await use(client);
    } finally {
      await client.close();
    }
  }

  async function listTools(serverFile, extraEnv = {}, runFlags = {}) {
    return withClient(serverFile, async (client) => (await client.listTools()).tools, extraEnv, runFlags);
  }

  return { apiUrl, listTools, withClient, close: () => server.close() };
}
