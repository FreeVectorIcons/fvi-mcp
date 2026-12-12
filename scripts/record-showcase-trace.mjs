#!/usr/bin/env node
/**
 * Records the "MCP in action" trace shown on /showcase.
 *
 * LOCAL ONLY. It starts the real stdio connector (dist/mcp-server.mjs) against a LOCAL API and a LOCAL copy of the
 * Nimberlow collection, makes the calls below, scrubs the results and writes static JSON into the frontend.
 * It refuses any API URL that is not localhost, and it never prints or stores the token.
 *
 * Usage (after `pnpm --filter @freevectoricons/mcp build`):
 *   FVI_API_URL=http://localhost:5004/api FVI_TOKEN_FILE=~/.p5-run/token node scripts/record-showcase-trace.mjs
 *
 * Use a freshly seeded copy of the collection (see scripts/src/seed-showcase-local.ts, SHOWCASE_SEED_COLLECTION_ID),
 * not the one /showcase serves: step 3 saves a new asset back. The assistant's part is played by this script:
 * the SVG in step 3 is written by hand below, it is not model output. The page says so.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
const OUT = resolve(here, "../../../artifacts/freevectoricons/src/lib/showcase-mcp-trace.json");

const apiUrl = process.env.FVI_API_URL ?? "http://localhost:5004/api";
const host = new URL(apiUrl).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error("Refusing to record: FVI_API_URL must be a local address.");
  process.exit(1);
}
const tokenFile = (process.env.FVI_TOKEN_FILE ?? "").replace(/^~/, homedir());
if (!tokenFile) {
  console.error("Set FVI_TOKEN_FILE to a file holding a local collection token.");
  process.exit(1);
}
const token = readFileSync(tokenFile, "utf8").trim();

const BIVVY_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="96" height="96" fill="none" stroke="#1F2A24" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="Bivvy tent">
  <path d="M3 19.5L12 5l9 14.5z"/><path d="M12 5v14.5"/><path d="M9.4 19.5L12 14l2.6 5.5"/>
</svg>
`;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(here, "..", "dist", "mcp-server.mjs")],
  env: { PATH: process.env.PATH ?? "", FVI_API_URL: apiUrl, FVI_TOKEN: token, FVI_LOG_LEVEL: "error" },
  stderr: "pipe",
});
const client = new Client({ name: "fvi-showcase-recorder", version: "1.0.0" });
await client.connect(transport);

const idLabels = new Map(); // real id -> readable label
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const DROP_KEYS = new Set(["ownerUserId", "userId", "uploadUrl", "upload", "token", "secret", "url", "headers", "storageKey", "bucket", "checksumSha256", "storageBucket", "collectionId"]);
// Housekeeping fields that say nothing about what the tool did. Removed to keep the page readable; the page says so.
const HOUSEKEEPING_KEYS = new Set(["itemType", "source", "uploadStatus", "downloadable", "assetKind", "createdAt", "role", "sourceType", "contentType", "alreadyCompleted"]);

function learn(value) {
  if (Array.isArray(value)) return value.forEach(learn);
  if (!value || typeof value !== "object") return;
  if (typeof value.name === "string") {
    if (typeof value.assetId === "string") idLabels.set(value.assetId, `<id of ${value.name}>`);
    if (typeof value.collectionItemId === "string") idLabels.set(value.collectionItemId, `<item id of ${value.name}>`);
  }
  Object.values(value).forEach(learn);
}

function scrubString(text) {
  let out = text;
  for (const [id, label] of idLabels) out = out.split(id).join(label);
  return out.replace(UUID, "<id>").split(token).join("<token>");
}

/** Drops ids' owners, signed URLs, nulls and empty containers; swaps real ids for readable labels. */
function scrub(value, path = []) {
  if (typeof value === "string") return scrubString(value);
  if (Array.isArray(value)) return value.map((v) => scrub(v, path)).filter((v) => v !== undefined);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, inner] of Object.entries(value)) {
      // contentType is kept inside "content", where it says what came back.
      if (DROP_KEYS.has(key) || inner === null) continue;
      if (path[0] !== "arguments" && HOUSEKEEPING_KEYS.has(key) && !(key === "contentType" && path.at(-1) === "content")) continue;
      const cleaned = scrub(inner, [...path, key]);
      if (cleaned && typeof cleaned === "object" && Object.keys(cleaned).length === 0) continue;
      out[key] = cleaned;
    }
    return out;
  }
  return value;
}

async function call(tool, args, shorten) {
  const response = await client.callTool({ name: tool, arguments: args });
  if (response.isError) throw new Error(`${tool} failed`);
  const parsed = JSON.parse(response.content[0].text);
  learn(parsed);
  // Arguments are shown as sent: only ids and secrets are replaced, nothing is trimmed.
  const scrubbedArgs = scrub(args, ["arguments"]);
  let result = scrub(parsed);
  let shortened = false;
  if (shorten) {
    const before = JSON.stringify(result);
    result = shorten(result);
    shortened = JSON.stringify(result) !== before;
  }
  return { parsed, entry: { tool, arguments: scrubbedArgs, result, shortened } };
}

const idOf = (parsed, name) => {
  const asset = (parsed.assets ?? []).find((a) => a.name === name) ?? parsed.asset;
  if (!asset?.assetId) throw new Error(`no asset id for ${name}`);
  return asset.assetId;
};

function withLabelledIds(args, labels) {
  // Arguments are shown with the label of the id that was used, never the id.
  return { args, labelled: scrub(args) && Object.fromEntries(Object.entries(args).map(([k, v]) => [k, labels[v] ?? scrubString(String(v))])) };
}

const steps = [];

// 1. Search, then preview what it found.
const search = await call("search_collection_assets", { query: "compass" });
const compassId = idOf(search.parsed, "icon-compass.svg");
const dropMetadata = (result) => ({ ...result, asset: Object.fromEntries(Object.entries(result.asset ?? {}).filter(([key]) => key !== "metadata")) });
const compass = await call("get_asset_content", { assetId: compassId }, dropMetadata);
const compassSvg = compass.parsed.content.text;
compass.entry.arguments = withLabelledIds({ assetId: compassId }, {}).labelled;
steps.push({
  id: "search",
  title: "Search, then preview",
  promptIndex: 0,
  summary: "The assistant finds the compass icon by name, then reads the SVG so it can show you a preview.",
  calls: [search.entry, { ...compass.entry, previewSvg: compassSvg }],
});

// 2. Read DESIGN.md and pick out the colour tokens.
const designFind = await call("search_collection_assets", { query: "DESIGN" });
const designId = idOf(designFind.parsed, "DESIGN.md");
const design = await call("get_asset_content", { assetId: designId }, (result) => {
  const text = result.content?.text ?? "";
  const end = text.indexOf("### Typography");
  return { ...result, content: { ...result.content, text: `${(end > 0 ? text.slice(0, end) : text).trimEnd()}\n…` } };
});
design.entry.arguments = { assetId: scrubString(designId) };
steps.push({
  id: "tokens",
  title: "Read the design system",
  promptIndex: 1,
  summary: "The assistant finds DESIGN.md, reads it, and lists the colour tokens from its table.",
  calls: [designFind.entry, design.entry],
});

// 3. Draft a new icon, save it back, then read it to confirm.
const saved = await call("park_asset", { name: "icon-bivvy.svg", contentType: "image/svg+xml", textContent: BIVVY_SVG, tags: ["trail", "icon"] });
const savedItemId = saved.parsed.collectionItemId ?? saved.parsed.asset?.collectionItemId;
if (!savedItemId) throw new Error("park_asset did not return an item id");
// get_asset accepts an asset id or a collection item id; the save returns the item id.
const confirm = await call("get_asset_content", { assetId: savedItemId }, dropMetadata);
idLabels.set(savedItemId, "<id of icon-bivvy.svg>");
for (const key of ["assetId", "collectionItemId"]) if (confirm.parsed.asset?.[key]) idLabels.set(confirm.parsed.asset[key], "<id of icon-bivvy.svg>");
confirm.entry.arguments = { assetId: scrubString(savedItemId) };
// Re-scrub now that the saved asset's ids are known, so they show as labels, not <id>.
saved.entry.result = scrub(saved.parsed);
confirm.entry.result = dropMetadata(scrub(confirm.parsed));
steps.push({
  id: "generate",
  title: "Draft an icon and save it back",
  promptIndex: 2,
  summary: "The assistant draws a new icon on the same grid and stroke as the compass, saves it into the collection, then reads it back to check.",
  calls: [saved.entry, { ...confirm.entry, previewSvg: confirm.parsed.content.text }],
});

await client.close();

const trace = {
  recordedWith: { package: pkg.name, version: pkg.version, transport: "stdio", target: "local stack, local copy of the Nimberlow collection" },
  recordedOn: new Date().toISOString().slice(0, 10),
  steps,
};
const json = `${JSON.stringify(trace, null, 2)}\n`;
if (json.includes(token)) throw new Error("token leaked into trace; refusing to write");
writeFileSync(OUT, json);
console.log(`Wrote ${OUT} (${steps.length} steps, ${steps.reduce((n, s) => n + s.calls.length, 0)} calls)`);
