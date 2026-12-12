import assert from "node:assert/strict";
import { PREVIEW_LIMITS, PreviewBudget, clearPackSampleCache, loadPackSamples, mapWithDeadline, publicSiteOrigin, PUBLIC_SITE_ORIGIN, sanitizeSvg, svgHasOwnColour, svgIconStyle } from "./preview.js";

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16v16H4z"/></svg>';

// Plain drawing passes through unchanged in meaning.
{
  const clean = sanitizeSvg(ICON);
  assert.ok(clean);
  assert.match(clean, /^<svg\b/);
  assert.match(clean, /<path d="M4 4h16v16H4z"\/>/);
}

// An XML prolog, a doctype and comments are removed; the root gets a viewBox from width and height and loses its fixed size.
{
  const clean = sanitizeSvg(
    '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><!-- made by a tool --><svg width="32" height="16" xmlns="http://www.w3.org/2000/svg"><rect width="32" height="16"/></svg>',
  );
  assert.ok(clean);
  assert.match(clean, /viewBox="0 0 32 16"/);
  assert.doesNotMatch(clean, /^<svg[^>]*\swidth=/);
  assert.doesNotMatch(clean, /<\?|<!/);
}

// Scripts, handlers, foreignObject, styles, animation, embedded content and external links are all stripped.
{
  const dirty =
    '<svg viewBox="0 0 24 24" onload="steal()"><script>alert(1)</script><style>@import url(https://evil.invalid/x.css)</style>' +
    '<foreignObject><div onclick="x()">hi</div></foreignObject><a href="https://evil.invalid/"><path d="M0 0h24v24H0z" onclick="x()"/></a>' +
    '<image href="https://evil.invalid/a.png"/><use xlink:href="https://evil.invalid/s.svg#a"/><animate attributeName="x"/>' +
    '<rect style="fill:url(https://evil.invalid/p)" width="4" height="4"/><circle fill="url(#g)" r="2"/></svg>';
  const clean = sanitizeSvg(dirty);
  assert.ok(clean);
  assert.doesNotMatch(clean, /script|onload|onclick|foreignObject|<style|evil\.invalid|<image|<use|<animate|javascript:/i);
  assert.match(clean, /<path d="M0 0h24v24H0z"/);
  assert.match(clean, /fill="url\(#g\)"/, "fragment references stay");
}

// Markup rebuilt from the pieces that a removal leaves behind is removed too.
{
  const clean = sanitizeSvg('<svg viewBox="0 0 1 1"><scr<script></script>ipt>alert(1)</scr<script></script>ipt><path d="M0 0"/></svg>');
  // Leftover text is inert; what matters is that no script element survives.
  assert.ok(clean === null || !/<\s*script|<\s*\/\s*script/i.test(clean));
}

// Not an SVG, too large, or not text at all: dropped, never truncated.
assert.equal(sanitizeSvg("<div>no</div>"), null);
assert.equal(sanitizeSvg(null), null);
assert.equal(sanitizeSvg(42), null);
assert.equal(sanitizeSvg(`<svg viewBox="0 0 1 1"><path d="${"M0 0".repeat(PREVIEW_LIMITS.maxSvgChars)}"/></svg>`), null);
assert.equal(sanitizeSvg(ICON, 20), null);
assert.equal(sanitizeSvg(`<svg viewBox="0 0 1 1">${"x".repeat(PREVIEW_LIMITS.maxSourceChars)}</svg>`), null);

// Icon style: strokes on a transparent root are outline; plain fills are filled.
assert.equal(svgIconStyle(ICON), "outline");
assert.equal(svgIconStyle('<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>'), "filled");
assert.equal(svgIconStyle('<svg viewBox="0 0 24 24"><path stroke="currentColor" d="M0 0h24"/></svg>'), "outline");
assert.equal(svgIconStyle('<svg viewBox="0 0 24 24"><path fill="#000" d="M0 0h24v24H0z"/></svg>'), "filled");

// The total budget counts characters across drawings.
{
  const budget = new PreviewBudget(10);
  assert.equal(budget.take("12345"), true);
  assert.equal(budget.take("123456"), false);
  assert.equal(budget.take("12345"), true);
  assert.equal(budget.take("1"), false);
}

// The deadline stops the wait, keeps finished results, and ignores late ones. A throwing task leaves a gap.
{
  const results = await mapWithDeadline(
    [1, 2, 3, 4],
    async (value) => {
      if (value === 2) throw new Error("boom");
      if (value === 4) await new Promise((resolve) => setTimeout(resolve, 200));
      return value * 10;
    },
    { concurrency: 4, deadlineMs: 50 },
  );
  assert.deepEqual(results, [10, undefined, 30, undefined]);
}

// Concurrency is bounded.
{
  let open = 0;
  let peak = 0;
  await mapWithDeadline(
    Array.from({ length: 10 }, (_, index) => index),
    async () => {
      open += 1;
      peak = Math.max(peak, open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open -= 1;
    },
    { concurrency: 3, deadlineMs: 2000 },
  );
  assert.ok(peak <= 3, `peak ${peak}`);
}

// Pack samples come from the fixed public origin only, are cleaned and capped, and are cached.
{
  clearPackSampleCache();
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/items?")) {
      return Response.json({
        items: [
          { catalogIcon: { svg: ICON } },
          { catalogIcon: { svg: '<svg onload="x()" viewBox="0 0 1 1"><path d="M0 0"/></svg>' } },
          { uploadedAsset: { id: "ast_1", contentType: "image/svg+xml" } },
          { uploadedAsset: { id: "ast_png", contentType: "image/png" } },
          { catalogIcon: { svg: ICON } },
          { catalogIcon: { svg: ICON } },
          { catalogIcon: { svg: ICON } },
          { catalogIcon: { svg: ICON } },
        ],
      });
    }
    return new Response(ICON, { headers: { "content-type": "image/svg+xml" } });
  }) as typeof fetch;
  try {
    const signal = new AbortController().signal;
    const samples = await loadPackSamples("shr_token-1", signal);
    assert.equal(samples.length, PREVIEW_LIMITS.samplesPerPack);
    assert.ok(samples.every((svg) => !/onload/.test(svg)));
    assert.ok(urls.every((url) => url.startsWith("https://freevectoricons.com/api/share/shr_token-1/")), urls.join("\n"));
    const calls = urls.length;
    assert.deepEqual(await loadPackSamples("shr_token-1", signal), samples);
    assert.equal(urls.length, calls, "second call is served from the cache");
    // Anything that is not a plain token is never fetched.
    assert.deepEqual(await loadPackSamples("../../admin", signal), []);
    assert.deepEqual(await loadPackSamples("a/b", signal), []);
    assert.deepEqual(await loadPackSamples(undefined, signal), []);
    assert.equal(urls.length, calls);
  } finally {
    globalThis.fetch = original;
    clearPackSampleCache();
  }
}
console.log("preview tests ok");

// Own colours: brand artwork is detected; monochrome drawings (none, currentColor, black, white, gradients by url) are not.
{
  assert.equal(svgHasOwnColour(ICON), false);
  assert.equal(svgHasOwnColour('<svg viewBox="0 0 1 1" fill="currentColor"><path d="M0 0"/></svg>'), false);
  assert.equal(svgHasOwnColour('<svg viewBox="0 0 1 1"><path fill="#000000" d="M0 0"/><path fill="#FFF" d="M1 1"/><path fill="black" d="M2 2"/></svg>'), false);
  assert.equal(svgHasOwnColour('<svg viewBox="0 0 1 1"><circle fill="#0f9d8a" r="2"/></svg>'), true);
  assert.equal(svgHasOwnColour('<svg viewBox="0 0 1 1"><circle style="fill: rgb(10, 200, 30)" r="2"/></svg>'), true);
  assert.equal(svgHasOwnColour('<svg viewBox="0 0 1 1"><path stroke="hsl(210 80% 40%)" d="M0 0"/></svg>'), true);
}

// Only a loopback address may move the public site origin, and only from the preview's own environment variable.
{
  assert.equal(publicSiteOrigin({}), PUBLIC_SITE_ORIGIN);
  assert.equal(publicSiteOrigin({ FVI_PREVIEW_SITE_ORIGIN: "http://127.0.0.1:4310" }), "http://127.0.0.1:4310");
  for (const bad of ["https://evil.invalid", "http://localhost:4310", "http://127.0.0.1:4310/x", "http://127.0.0.1.evil.invalid:80", "http://10.0.0.1:80"]) {
    assert.equal(publicSiteOrigin({ FVI_PREVIEW_SITE_ORIGIN: bad }), PUBLIC_SITE_ORIGIN, bad);
  }
}
