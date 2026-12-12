import { UI_WIDGET_DOCUMENTS } from "./generated.js";
import type { ToolHost, ToolUiBinding } from "../tools/types.js";
import { PREVIEW_LIMITS, PreviewBudget, loadPackSamples, mapWithDeadline, sanitizeSvg, svgHasOwnColour, svgIconStyle, withDeadlineSignal } from "./preview.js";

/** MIME type for MCP App views. Hosts render it in a sandboxed frame. */
export const UI_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";

/** The `ui://` URI for a widget document name. */
export function uiResourceUri(name: string): string {
  return `ui://freevectoricons/widgets/${name}`;
}

/** Widget tiles stop at this many, the same cap the design system applies to `forEach`. */
const MAX_TILES = 100;

const ASSET_KINDS = ["svg", "image", "pdf", "markdown", "spreadsheet", "code", "other"] as const;
type AssetKind = (typeof ASSET_KINDS)[number];

const KIND_LABEL: Record<AssetKind, string> = {
  svg: "SVG",
  image: "Image",
  pdf: "PDF",
  markdown: "Markdown",
  spreadsheet: "Spreadsheet",
  code: "Code",
  other: "File",
};

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listOf(payload: unknown, key: string): Json[] {
  const value = isRecord(payload) ? payload[key] : undefined;
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function countLabel(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

/** The media type without parameters, lower-cased: `image/svg+xml; charset=utf-8` becomes `image/svg+xml`. */
function baseMediaType(value: unknown): string {
  return typeof value === "string" ? (value.split(";")[0] ?? "").trim().toLowerCase() : "";
}

function kindFromMediaType(type: string, name: string): AssetKind | null {
  if (type === "image/svg+xml" || (type === "" && /\.svg$/i.test(name))) return "svg";
  if (type.startsWith("image/")) return "image";
  if (type === "application/pdf") return "pdf";
  if (type === "text/markdown" || type === "text/x-markdown") return "markdown";
  if (type === "text/csv" || type === "application/vnd.ms-excel" || type.includes("spreadsheetml")) return "spreadsheet";
  return null;
}

/**
 * The tile kind for an asset. The API's `assetKind` is an explicit metadata value when one was set ("Logo",
 * "SVG", "brand-mark"), so it is matched case-insensitively and, when it is not one of ours, the media type
 * (parameters ignored) and then the file name decide. An SVG upload is never lost to an unfamiliar label.
 */
function kindOf(asset: Json): AssetKind {
  const declared = text(asset.assetKind).toLowerCase();
  const fromType = kindFromMediaType(baseMediaType(asset.contentType), text(asset.name));
  if (fromType === "svg") return "svg";
  if ((ASSET_KINDS as readonly string[]).includes(declared)) return declared as AssetKind;
  return fromType ?? "other";
}

function collectionAssets(payload: unknown): Record<string, unknown> {
  const assets = listOf(payload, "assets");
  const shown = assets.slice(0, MAX_TILES);
  const summary =
    assets.length === 0
      ? "No assets in this collection yet."
      : `${countLabel(assets.length, "asset")}${assets.length > shown.length ? `, showing the first ${shown.length}` : ""}`;
  return {
    title: "Collection assets",
    summary,
    assets: shown.map((asset) => {
      const kind = kindOf(asset);
      return {
        title: text(asset.name) || text(asset.assetId) || "Untitled asset",
        kind,
        meta: [text(asset.category), KIND_LABEL[kind]].filter(Boolean).join(" · "),
      };
    }),
  };
}

function communityPacks(payload: unknown): Record<string, unknown> {
  const packs = listOf(payload, "packs");
  const shown = packs.slice(0, MAX_TILES);
  return {
    title: "Community packs",
    summary: packs.length === 0 ? "No community packs are published yet." : `${countLabel(packs.length, "pack")} in the public catalog`,
    packs: shown.map((pack) => {
      const gallery = isRecord(pack.gallery) ? pack.gallery : {};
      const icons = typeof gallery.itemCount === "number" ? gallery.itemCount : null;
      return {
        title: text(pack.name) || text(pack.slug) || "Untitled pack",
        meta: icons === null ? "" : countLabel(icons, "icon"),
      };
    }),
  };
}

/** The drawing of each SVG tile, read with the tool's own token. A tile that cannot be read keeps its placeholder. */
async function enrichCollectionAssets(structured: Record<string, unknown>, payload: unknown, host: ToolHost): Promise<Record<string, unknown>> {
  const tiles = Array.isArray(structured.assets) ? (structured.assets as Json[]) : [];
  const source = listOf(payload, "assets").slice(0, tiles.length);
  const wanted = source
    .map((asset, index) => ({ index, assetId: text(asset.assetId), kind: tiles[index]?.kind }))
    .filter((entry) => entry.kind === "svg" && entry.assetId !== "")
    .slice(0, PREVIEW_LIMITS.maxAssetReads);
  if (wanted.length === 0) return structured;

  const drawings = await mapWithDeadline(wanted, async ({ assetId }) => {
    const path = `${await host.api.collectionPath(`/assets/${encodeURIComponent(assetId)}/content`)}`;
    const result = await host.api.get<unknown>(path, "list_collection_assets preview");
    const content = isRecord(result) && isRecord(result.content) ? result.content : null;
    // The type can carry parameters (`image/svg+xml; charset=utf-8`); the cleaner checks the markup itself.
    const type = content ? baseMediaType(content.contentType) : "";
    const readable = type === "" || type === "image/svg+xml" || type === "text/xml" || type === "application/xml" || type === "text/plain";
    return content && readable ? sanitizeSvg(content.text) : null;
  });

  const budget = new PreviewBudget();
  const assets = tiles.map((tile) => ({ ...tile }));
  wanted.forEach(({ index }, position) => {
    const svg = drawings[position];
    if (svg && budget.take(svg)) {
      assets[index].svg = svg;
      // Brand artwork keeps its own colours; monochrome drawings follow the host text colour.
      assets[index].iconStyle = svgHasOwnColour(svg) ? "original" : svgIconStyle(svg);
    }
  });
  return { ...structured, assets };
}

/** Up to four sample icons per pack, from the pack's public gallery. Packs past the first few keep the placeholder. */
async function enrichCommunityPacks(structured: Record<string, unknown>, payload: unknown): Promise<Record<string, unknown>> {
  const tiles = Array.isArray(structured.packs) ? (structured.packs as Json[]) : [];
  const source = listOf(payload, "packs").slice(0, tiles.length);
  const wanted = source
    .map((pack, index) => ({ index, shareToken: isRecord(pack.gallery) ? pack.gallery.shareToken : undefined }))
    .filter((entry) => typeof entry.shareToken === "string")
    .slice(0, PREVIEW_LIMITS.maxPacks);
  if (wanted.length === 0) return structured;

  const samples = await withDeadlineSignal((signal) =>
    mapWithDeadline(wanted, ({ shareToken }) => loadPackSamples(shareToken, signal)),
  );

  const budget = new PreviewBudget();
  const packs = tiles.map((tile) => ({ ...tile }));
  wanted.forEach(({ index }, position) => {
    const fitted = (samples[position] ?? []).filter((svg) => budget.take(svg));
    if (fitted.length > 0) {
      packs[index].svgs = fitted;
      packs[index].iconStyle = svgIconStyle(fitted[0]);
    }
  });
  return { ...structured, packs };
}

/** Tools that return an MCP App view, on the local stdio server and the hosted endpoint, keyed by tool name. */
export const UI_TOOL_BINDINGS: Readonly<Record<string, ToolUiBinding>> = {
  list_collection_assets: { resourceUri: uiResourceUri("collection-assets"), toStructured: collectionAssets, enrich: enrichCollectionAssets },
  list_community_packs: { resourceUri: uiResourceUri("community-packs"), toStructured: communityPacks, enrich: enrichCommunityPacks },
};

/** Every MCP App document, registered as a `ui://` resource. */
export const UI_RESOURCES = Object.entries(UI_WIDGET_DOCUMENTS).map(([name, html]) => ({
  name: `widget-${name}`,
  uri: uiResourceUri(name),
  html,
}));
