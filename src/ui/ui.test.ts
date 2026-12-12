import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { UI_RESOURCE_MIME_TYPE, UI_TOOL_BINDINGS } from "./bindings.js";
import { registerUiResources } from "./register.js";
import { DEFAULT_TOOL_LIMITS, TOOL_DEFINITIONS, registerTools, type FviApiClient, type ToolHost } from "../tools/index.js";

const SAMPLE_ASSETS = [
  { assetId: "ast_compass", name: "Compass mark", assetKind: "svg", category: "Icons" },
  { assetId: "ast_pdf", name: "Wayfinder brief", assetKind: "pdf", category: "Brand" },
  { assetId: "ast_odd", name: "Mystery", assetKind: "<script>alert(1)</script>" },
];

function fakeApi(): FviApiClient {
  const respond = async (path: string): Promise<unknown> => {
    if (path.endsWith("/assets")) return { assets: SAMPLE_ASSETS };
    if (path === "/packs/catalog") {
      return { packs: [{ slug: "empowering-fitness", name: "Empowering fitness", gallery: { itemCount: 148 } }, { slug: "bare" }] };
    }
    return { ok: true };
  };
  return {
    get: async (path: string) => respond(path),
    post: async () => ({}),
    put: async () => ({}),
    patch: async () => ({}),
    delete: async () => ({}),
    upload: async () => {},
    collectionPath: async (path: string) => `/mcp/collections/col_test${path}`,
  } as unknown as FviApiClient;
}

async function connect(ui?: typeof UI_TOOL_BINDINGS) {
  const host: ToolHost = { api: fakeApi(), limits: DEFAULT_TOOL_LIMITS };
  const server = new McpServer({ name: "test", version: "0.0.0" });
  if (ui) registerUiResources(server);
  registerTools(server, host, TOOL_DEFINITIONS, { includeWrites: true, ui });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "ui-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

// Tools list the MCP App view they render into, and only those, on the bound server.
{
  const client = await connect(UI_TOOL_BINDINGS);
  const tools = (await client.listTools()).tools;
  const withUi = tools.filter((tool) => tool._meta && "ui" in tool._meta).map((tool) => tool.name).sort();
  assert.deepEqual(withUi, ["list_collection_assets", "list_community_packs"]);
  const meta = tools.find((tool) => tool.name === "list_collection_assets")?._meta as { ui?: { resourceUri?: string } } | undefined;
  assert.equal(meta?.ui?.resourceUri, "ui://freevectoricons/widgets/collection-assets");
}

// Without bindings (the hosted endpoint), nothing changes: no _meta and no structuredContent.
{
  const client = await connect();
  const tools = (await client.listTools()).tools;
  assert.ok(tools.every((tool) => !tool._meta || !("ui" in tool._meta)));
  const result = await client.callTool({ name: "list_collection_assets", arguments: {} });
  assert.equal(result.structuredContent, undefined);
}

// A bound tool returns text as before, plus structured data for the view.
{
  const client = await connect(UI_TOOL_BINDINGS);
  const result = await client.callTool({ name: "list_collection_assets", arguments: {} });
  const text = (result.content as Array<{ text: string }>)[0].text;
  assert.deepEqual(JSON.parse(text), { assets: SAMPLE_ASSETS });
  assert.deepEqual(result.structuredContent, {
    title: "Collection assets",
    summary: "3 assets",
    assets: [
      { title: "Compass mark", kind: "svg", meta: "Icons · SVG" },
      { title: "Wayfinder brief", kind: "pdf", meta: "Brand · PDF" },
      { title: "Mystery", kind: "other", meta: "File" },
    ],
  });
}

{
  const client = await connect(UI_TOOL_BINDINGS);
  const result = await client.callTool({ name: "list_community_packs", arguments: {} });
  assert.deepEqual(result.structuredContent, {
    title: "Community packs",
    summary: "2 packs in the public catalog",
    packs: [
      { title: "Empowering fitness", meta: "148 icons" },
      { title: "bare", meta: "" },
    ],
  });
}

// The view is served as an MCP App document, and its one inline script is allowed by hash.
{
  const client = await connect(UI_TOOL_BINDINGS);
  const read = await client.readResource({ uri: "ui://freevectoricons/widgets/collection-assets" });
  const content = read.contents[0] as { mimeType?: string; text?: string };
  assert.equal(content.mimeType, UI_RESOURCE_MIME_TYPE);
  const html = content.text ?? "";
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1]?.replaceAll("&#39;", "'") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /unsafe-inline'?;? ?script|script-src[^;]*unsafe/);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(script, "the runtime is inline");
  const hash = `sha256-${createHash("sha256").update(script).digest("base64")}`;
  assert.match(csp, new RegExp(`script-src '${hash.replaceAll("+", "\\+").replaceAll("/", "\\/")}'`));
  assert.equal((html.match(/<script/g) ?? []).length, 2, "one JSON data block and one runtime");
}

// Previews: tiles for SVG assets carry their own cleaned drawing, read with the tool's token. Text is unchanged.
const DRAWING = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 4h16v16H4z"/></svg>';
function previewApi(overrides: Record<string, unknown> = {}): FviApiClient {
  const calls: string[] = [];
  const api = {
    ...fakeApi(),
    get: async (path: string) => {
      calls.push(path);
      if (path.endsWith("/assets")) return { assets: SAMPLE_ASSETS };
      if (path.endsWith("/assets/ast_compass/content")) return { content: { contentType: "image/svg+xml", text: `<?xml version="1.0"?>${DRAWING.replace("<svg ", '<svg onload="x()" ')}` } };
      if (path === "/packs/catalog") return { packs: [{ slug: "empowering-fitness", name: "Empowering fitness", gallery: { itemCount: 148, shareToken: "shr_fit" } }, { slug: "bare" }] };
      return { ok: true };
    },
    ...overrides,
  } as unknown as FviApiClient;
  return Object.assign(api, { calls });
}

async function connectWith(api: FviApiClient) {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerUiResources(server);
  registerTools(server, { api, limits: DEFAULT_TOOL_LIMITS }, TOOL_DEFINITIONS, { includeWrites: true, ui: UI_TOOL_BINDINGS });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "ui-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

{
  const api = previewApi();
  const client = await connectWith(api);
  const result = await client.callTool({ name: "list_collection_assets", arguments: {} });
  const text = (result.content as Array<{ text: string }>)[0].text;
  assert.deepEqual(JSON.parse(text), { assets: SAMPLE_ASSETS }, "the text the model reads carries no drawings");
  const assets = (result.structuredContent as { assets: Array<Record<string, unknown>> }).assets;
  assert.equal(typeof assets[0].svg, "string");
  assert.match(String(assets[0].svg), /<path d="M4 4h16v16H4z"\/>/);
  assert.doesNotMatch(String(assets[0].svg), /onload|<\?xml/);
  assert.equal(assets[0].iconStyle, "outline");
  assert.equal("svg" in assets[1], false, "a PDF tile keeps its placeholder");
  assert.equal("svg" in assets[2], false);
  const reads = (api as unknown as { calls: string[] }).calls.filter((path) => path.includes("/content"));
  assert.deepEqual(reads, ["/mcp/collections/col_test/assets/ast_compass/content"], "only SVG tiles are read");
}

// A failing read leaves the tile on its placeholder and the call still succeeds.
{
  const api = previewApi({
    get: async (path: string) => {
      if (path.endsWith("/assets")) return { assets: SAMPLE_ASSETS };
      throw new Error("FVI API 500");
    },
  });
  const client = await connectWith(api);
  const result = await client.callTool({ name: "list_collection_assets", arguments: {} });
  assert.notEqual(result.isError, true);
  assert.equal(((result.structuredContent as { assets: Array<Record<string, unknown>> }).assets)[0].svg, undefined);
}

// Real uploads: an explicit metadata kind ("Logo"), a media type with a charset and brand colours still get their drawing,
// and brand artwork is marked "original" while a monochrome mark keeps the recolouring style.
{
  const BRAND = '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#0f9d8a"/></svg>';
  const assets = [
    { assetId: "ast_logo", name: "Trailhead logo", assetKind: "Logo", contentType: "image/svg+xml; charset=utf-8", category: "Brand" },
    { assetId: "ast_upper", name: "Wayfinder badge", assetKind: "SVG", contentType: "IMAGE/SVG+XML", category: "Brand" },
    { assetId: "ast_noext", name: "Compass mark.svg", assetKind: "asset", category: "Icons" },
    { assetId: "ast_png", name: "Photo", assetKind: "asset", contentType: "image/png" },
  ];
  const reads: string[] = [];
  const api = previewApi({
    get: async (path: string) => {
      if (path.endsWith("/assets")) return { assets };
      reads.push(path);
      if (path.endsWith("/ast_logo/content")) return { content: { contentType: "image/svg+xml; charset=utf-8", text: BRAND } };
      if (path.endsWith("/ast_upper/content")) return { content: { contentType: "IMAGE/SVG+XML", text: BRAND } };
      if (path.endsWith("/ast_noext/content")) return { content: { contentType: "image/svg+xml", text: DRAWING } };
      throw new Error("not read");
    },
  });
  const client = await connectWith(api);
  const result = await client.callTool({ name: "list_collection_assets", arguments: {} });
  const tiles = (result.structuredContent as { assets: Array<Record<string, unknown>> }).assets;
  assert.deepEqual(tiles.map((tile) => tile.kind), ["svg", "svg", "svg", "image"]);
  assert.match(String(tiles[0].svg), /fill="#0f9d8a"/, "brand colours survive cleaning");
  assert.equal(tiles[0].iconStyle, "original");
  assert.equal(tiles[1].iconStyle, "original");
  assert.equal(tiles[2].iconStyle, "outline", "a monochrome mark keeps the recolouring style");
  assert.equal("svg" in tiles[3], false, "a PNG keeps its placeholder");
  assert.equal(reads.length, 3, "only SVG tiles are read");
}

// Pack tiles get sample icons from the pack's public gallery; packs without a gallery keep the placeholder.
{
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    assert.ok(url.startsWith("https://freevectoricons.com/api/share/shr_fit/"), url);
    return Response.json({ items: [1, 2, 3, 4, 5].map(() => ({ catalogIcon: { svg: DRAWING } })) });
  }) as typeof fetch;
  try {
    const client = await connectWith(previewApi());
    const result = await client.callTool({ name: "list_community_packs", arguments: {} });
    const packs = (result.structuredContent as { packs: Array<Record<string, unknown>> }).packs;
    assert.equal((packs[0].svgs as string[]).length, 4);
    assert.equal(packs[0].iconStyle, "outline");
    assert.equal("svgs" in packs[1], false);
    assert.doesNotMatch((result.content as Array<{ text: string }>)[0].text, /<svg/);
  } finally {
    globalThis.fetch = original;
  }
}

// The view tools say they open an interactive browser and are the tool for seeing and browsing.
{
  const client = await connectWith(previewApi());
  const tools = (await client.listTools()).tools;
  for (const name of ["list_collection_assets", "list_community_packs"]) {
    const tool = tools.find((candidate) => candidate.name === name);
    assert.match(tool?.description ?? "", /interactive browser/, name);
    assert.match(tool?.description ?? "", /whenever the user wants to see, browse/, name);
    assert.match(tool?.description ?? "", /even if earlier results/, name);
  }
  // Every tool shows its friendly title on hosts that read either field.
  for (const tool of tools) {
    assert.ok(tool.title && tool.title !== tool.name, `${tool.name} has a display title`);
    assert.equal(tool.annotations?.title, tool.title, `${tool.name} mirrors its title in annotations`);
  }
  const titles = Object.fromEntries(tools.map((tool) => [tool.name, tool.title]));
  assert.equal(titles.list_collection_assets, "List Design Collection Assets");
  assert.equal(titles.list_community_packs, "List Community Packs");
}

// get_collection_context no longer returns the full asset list, and points to the view tool.
{
  const api = previewApi({
    get: async (path: string) =>
      path.endsWith("/context")
        ? { collection: { id: "col_test" }, assetCount: 3, assets: SAMPLE_ASSETS, documents: [], sourceAssets: SAMPLE_ASSETS, strategy: { brief: "x" } }
        : { ok: true },
  });
  const client = await connectWith(api);
  const result = await client.callTool({ name: "get_collection_context", arguments: {} });
  const payload = JSON.parse((result.content as Array<{ text: string }>)[0].text);
  assert.equal(payload.assets, undefined);
  assert.equal(payload.sourceAssets, undefined);
  assert.equal(payload.assetCount, 3);
  assert.deepEqual(payload.strategy, { brief: "x" });
  assert.match(payload.assetSummary.note, /list_collection_assets/);
  assert.doesNotMatch(JSON.stringify(payload), /Compass mark/);
}

console.log("ui tests ok");
