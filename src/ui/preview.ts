/**
 * Inline previews for the MCP App views (SDA: fvi-surface-agnostic-widgets-phase-2, "Claude polish").
 *
 * The view's page can load only `https:` images and a host sandbox is stricter again, so a tile's drawing
 * travels inside the view data as inline SVG. Everything here is bounded: only the first few tiles are
 * enriched, each drawing and the total are size-capped, every read has a short deadline, and any failure
 * leaves the tile on its placeholder. The renderer checks the markup again before drawing it.
 */

export const PREVIEW_LIMITS = {
  /** Largest cleaned SVG, in characters, for one drawing. Bigger drawings are dropped, not truncated. */
  maxSvgChars: 6_000,
  /** Largest SVG read from the API or the public site before cleaning. */
  maxSourceChars: 60_000,
  /** Total cleaned SVG one view may carry. */
  maxTotalChars: 96_000,
  /** Collection tiles that get a read for their drawing. */
  maxAssetReads: 12,
  /** Community packs that get sample icons, and how many samples each. */
  maxPacks: 12,
  samplesPerPack: 4,
  /** Reads in flight at once, and the deadline for all of them together. */
  concurrency: 6,
  deadlineMs: 5_000,
} as const;

/** Public pages the pack samples are read from. A fixed origin, never taken from tool output. */
export const PUBLIC_SITE_ORIGIN = "https://freevectoricons.com";

/**
 * The origin pack samples are read from. Only the local host preview may move it, with
 * `FVI_PREVIEW_SITE_ORIGIN`, and only to a loopback address; any other value is ignored.
 */
export function publicSiteOrigin(env: Record<string, string | undefined> = typeof process === "undefined" ? {} : process.env): string {
  const override = env.FVI_PREVIEW_SITE_ORIGIN;
  return override && /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(override) ? override : PUBLIC_SITE_ORIGIN;
}

const REMOVED_ELEMENTS = [
  "script",
  "foreignObject",
  "iframe",
  "object",
  "embed",
  "style",
  "animate",
  "animateTransform",
  "animateMotion",
  "set",
  "image",
  "use",
  "audio",
  "video",
  "canvas",
  "link",
  "meta",
];

/** The same patterns the design system's renderer refuses (lib/design-system/widgets/safety.mjs). */
const UNSAFE_AFTER_CLEANING = [
  /<\s*script/i,
  /<\s*foreignObject/i,
  /<\s*iframe/i,
  /<\s*object/i,
  /<\s*embed/i,
  /<\s*style/i,
  /<\s*image/i,
  /<\s*use\b/i,
  /<\s*animate/i,
  /<\s*set\b/i,
  /<!/,
  /\son[a-z]+\s*=/i,
  /(?:java|vb)script\s*:/i,
  /data\s*:\s*text\/html/i,
  /\b(?:href|src)\s*=\s*(?!["']?#)/i,
];

function stripElements(markup: string): string {
  let current = markup;
  // Repeat so that markup rebuilt by a removal ("<scr<script></script>ipt>") is removed too.
  for (let pass = 0; pass < 5; pass += 1) {
    let next = current;
    for (const tag of REMOVED_ELEMENTS) {
      next = next.replace(new RegExp(`<\\s*(${tag})\\b[^>]*>[\\s\\S]*?<\\s*/\\s*\\1\\s*>`, "gi"), "");
      next = next.replace(new RegExp(`<\\s*/?\\s*${tag}\\b[^>]*>`, "gi"), "");
    }
    if (next === current) return next;
    current = next;
  }
  return current;
}

function stripAttributes(markup: string): string {
  return (
    markup
      // Event handlers.
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      // Links and sources other than a same-document fragment (gradients and masks keep theirs).
      .replace(/\s+(?:xlink:)?(?:href|src)\s*=\s*(?:"(?!#)[^"]*"|'(?!#)[^']*'|(?!["']?#)[^\s>]+)/gi, "")
      // Styles that reach outside the document.
      .replace(/\s+style\s*=\s*(?:"[^"]*(?:url\(\s*["']?(?!#)|expression|javascript:)[^"]*"|'[^']*(?:url\(\s*["']?(?!#)|expression|javascript:)[^']*')/gi, "")
      // Any remaining value that is a script or data URL.
      .replace(/\s+[a-z:-]+\s*=\s*(?:"\s*(?:java|vb)script:[^"]*"|'\s*(?:java|vb)script:[^']*'|"\s*data:[^"]*"|'\s*data:[^']*')/gi, "")
  );
}

/** Gives the root `<svg>` a `viewBox` when it only has a width and height, and drops its fixed size. */
function normaliseRoot(markup: string): string {
  const match = /^<svg\b([^>]*)>/i.exec(markup);
  if (!match) return markup;
  let attrs = match[1];
  const number = (name: string) => {
    const found = new RegExp(`\\s${name}\\s*=\\s*["']?\\s*([0-9.]+)(?:px)?\\s*["']?(?=\\s|/|$)`, "i").exec(attrs);
    return found ? Number(found[1]) : null;
  };
  if (!/\sviewBox\s*=/i.test(attrs)) {
    const width = number("width");
    const height = number("height");
    if (width && height) attrs += ` viewBox="0 0 ${width} ${height}"`;
  }
  attrs = attrs.replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>/]+)/gi, "");
  return `<svg${attrs}>${markup.slice(match[0].length)}`;
}

/**
 * Cleans SVG markup for inline use: removes scripts, event handlers, `foreignObject`, styles, animation,
 * embedded content and every link that is not a same-document fragment, and gives the root a `viewBox`.
 * Returns `null` when the markup is not an SVG, is too large, or still looks unsafe after cleaning.
 */
export function sanitizeSvg(markup: unknown, maxChars: number = PREVIEW_LIMITS.maxSvgChars): string | null {
  if (typeof markup !== "string") return null;
  if (markup.length === 0 || markup.length > PREVIEW_LIMITS.maxSourceChars) return null;
  let svg = markup
    .replace(/^\uFEFF/, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>/gi, "")
    .trim();
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>$/i.test(svg)) return null;
  svg = stripAttributes(stripElements(svg));
  svg = normaliseRoot(svg);
  if (svg.length > maxChars) return null;
  if (!/^<svg[\s>]/i.test(svg) || !/<\/svg>$/i.test(svg)) return null;
  return UNSAFE_AFTER_CLEANING.some((pattern) => pattern.test(svg)) ? null : svg;
}

/** `outline` when strokes carry the drawing (`fill="none"` on the root), otherwise `filled`. */
export function svgIconStyle(svg: string): "outline" | "filled" {
  const root = /^<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
  if (/\sfill\s*=\s*["']none["']/i.test(root)) return "outline";
  const hasStroke = /\sstroke\s*=\s*["'](?!none)/i.test(svg);
  const hasFill = /\sfill\s*=\s*["'](?!none)/i.test(svg);
  return hasStroke && !hasFill ? "outline" : "filled";
}

const NEUTRAL_PAINT = /^(?:none|currentcolor|inherit|transparent|context-fill|context-stroke|url\(.*\)|black|white|#0{3}(?:0{3})?|#f{3}(?:f{3})?|rgba?\(\s*0\s*,\s*0\s*,\s*0\b.*|rgba?\(\s*255\s*,\s*255\s*,\s*255\b.*)$/i

/**
 * True when cleaned SVG carries its own colours (a brand mark), as opposed to a monochrome drawing that
 * should take the host text colour. Black, white, `none` and `currentColor` count as monochrome.
 */
export function svgHasOwnColour(svg: string): boolean {
  for (const match of svg.matchAll(/\s(?:fill|stroke|stop-color|flood-color)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const value = (match[1] ?? match[2] ?? "").trim();
    if (value !== "" && !NEUTRAL_PAINT.test(value)) return true;
  }
  for (const match of svg.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    for (const part of (match[1] ?? match[2] ?? "").matchAll(/(?:^|;)\s*(?:fill|stroke|stop-color|flood-color)\s*:\s*([^;]+)/gi)) {
      if (!NEUTRAL_PAINT.test(part[1].trim())) return true;
    }
  }
  return false;
}

/** Counts cleaned SVG against the view's total allowance. */
export class PreviewBudget {
  private remaining: number;

  constructor(total: number = PREVIEW_LIMITS.maxTotalChars) {
    this.remaining = total;
  }

  /** True, and spends the characters, when `svg` still fits. */
  take(svg: string): boolean {
    if (svg.length > this.remaining) return false;
    this.remaining -= svg.length;
    return true;
  }
}

/**
 * Runs `task` for each item with at most `concurrency` in flight, and stops waiting at the deadline.
 * Results that finish after the deadline are ignored. A task that throws leaves its slot `undefined`.
 */
export async function mapWithDeadline<T, R>(
  items: readonly T[],
  task: (item: T, index: number) => Promise<R>,
  options: { concurrency?: number; deadlineMs?: number } = {},
): Promise<Array<R | undefined>> {
  const concurrency = options.concurrency ?? PREVIEW_LIMITS.concurrency;
  const results: Array<R | undefined> = new Array(items.length).fill(undefined);
  let open = true;
  let next = 0;
  const worker = async () => {
    while (open && next < items.length) {
      const index = next;
      next += 1;
      try {
        const value = await task(items[index], index);
        if (open) results[index] = value;
      } catch {
        // The tile keeps its placeholder.
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, options.deadlineMs ?? PREVIEW_LIMITS.deadlineMs);
  });
  try {
    await Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker)), deadline]);
  } finally {
    open = false;
    if (timer) clearTimeout(timer);
  }
  return results;
}

/** Runs `fn` with a signal that aborts at the deadline, so reads in flight stop with the wait. */
export async function withDeadlineSignal<T>(fn: (signal: AbortSignal) => Promise<T>, deadlineMs: number = PREVIEW_LIMITS.deadlineMs): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Share tokens are opaque slugs; anything else is not fetched. */
const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,160}$/;

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function fetchPublicJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(`${publicSiteOrigin()}${path}`, { signal, redirect: "error", headers: { Accept: "application/json" } });
  if (!response.ok) return null;
  return response.json();
}

async function fetchPublicSvg(path: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(`${publicSiteOrigin()}${path}`, { signal, redirect: "error" });
  if (!response.ok) return null;
  const type = response.headers.get("content-type") ?? "";
  if (!/svg|xml|text\/plain/i.test(type)) return null;
  const text = await response.text();
  return text.length <= PREVIEW_LIMITS.maxSourceChars ? text : null;
}

/** Sample icons per public share token, kept for a few minutes: a pack's gallery changes rarely. */
const PACK_SAMPLE_TTL_MS = 10 * 60_000;
const PACK_SAMPLE_CACHE_MAX = 64;
const packSampleCache = new Map<string, { at: number; samples: string[] }>();

export function clearPackSampleCache(): void {
  packSampleCache.clear();
}

/**
 * Up to `samplesPerPack` cleaned SVGs from a pack's public gallery, or an empty list. Reads only
 * `/api/share/:token/items` and the content of its assets from the fixed public origin.
 */
export async function loadPackSamples(shareToken: unknown, signal: AbortSignal): Promise<string[]> {
  if (typeof shareToken !== "string" || !SAFE_SEGMENT.test(shareToken)) return [];
  const cached = packSampleCache.get(shareToken);
  if (cached && Date.now() - cached.at < PACK_SAMPLE_TTL_MS) return cached.samples;

  const wanted = PREVIEW_LIMITS.samplesPerPack;
  // A few extra, in case an item is not an SVG or does not clean.
  const listing = await fetchPublicJson(`/api/share/${shareToken}/items?limit=${wanted + 4}&offset=0`, signal);
  if (listing === null) return [];
  const items = isRecord(listing) && Array.isArray(listing.items) ? listing.items.filter(isRecord) : [];
  const samples: string[] = [];
  for (const item of items) {
    if (samples.length >= wanted) break;
    const catalog = isRecord(item.catalogIcon) ? item.catalogIcon : null;
    const uploaded = isRecord(item.uploadedAsset) ? item.uploadedAsset : null;
    let source: string | null = null;
    if (catalog && typeof catalog.svg === "string") {
      source = catalog.svg;
    } else if (uploaded && uploaded.contentType === "image/svg+xml" && typeof uploaded.id === "string" && SAFE_SEGMENT.test(uploaded.id)) {
      source = await fetchPublicSvg(`/api/share/${shareToken}/assets/${uploaded.id}/content`, signal);
    }
    const clean = sanitizeSvg(source, PREVIEW_LIMITS.maxSvgChars / 2);
    if (clean) samples.push(clean);
  }
  if (signal.aborted) return samples;
  if (packSampleCache.size >= PACK_SAMPLE_CACHE_MAX) packSampleCache.delete(packSampleCache.keys().next().value as string);
  packSampleCache.set(shareToken, { at: Date.now(), samples });
  return samples;
}
