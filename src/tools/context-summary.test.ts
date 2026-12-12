import assert from "node:assert/strict";
import { summariseCollectionContext } from "./context-summary.js";

const context = {
  collection: { id: "col_1", name: "Nimberlow" },
  assetCount: 4,
  assets: [
    { assetId: "a1", name: "Mark", assetKind: "svg" },
    { assetId: "a2", name: "Mark 2", assetKind: "svg" },
    { assetId: "a3", name: "Brand bible", assetKind: "markdown", documentType: "brand_bible" },
    { assetId: "a4", name: "Brief", assetKind: "pdf", documentType: "product_strategy" },
  ],
  documents: [{ assetId: "a3", documentType: "brand_bible" }, { assetId: "a4", documentType: "product_strategy" }],
  sourceAssets: [{ assetId: "a1" }, { assetId: "a2" }],
  strategy: { brief: "Calm and practical" },
  designSystem: { assetId: "a3", selection: "pinned" },
  instructions: { summary: "Read the brief first" },
};

const summary = summariseCollectionContext(context) as Record<string, unknown>;
assert.equal("assets" in summary, false, "the full asset list is gone");
assert.equal("sourceAssets" in summary, false);
assert.deepEqual(summary.documents, context.documents, "brand documents stay");
assert.deepEqual(summary.strategy, context.strategy);
assert.deepEqual(summary.designSystem, context.designSystem);
assert.deepEqual(summary.collection, context.collection);
assert.equal(summary.assetCount, 4);
const info = summary.assetSummary as { total: number; documents: number; sourceAssets: number; byKind: Record<string, number>; note: string };
assert.deepEqual({ total: info.total, documents: info.documents, sourceAssets: info.sourceAssets }, { total: 4, documents: 2, sourceAssets: 2 });
assert.deepEqual(info.byKind, { svg: 2, markdown: 1, pdf: 1 });
assert.match(info.note, /list_collection_assets/);
assert.match(info.note, /search_collection_assets/);
assert.doesNotMatch(JSON.stringify(summary), /Mark 2/, "no asset names leak through the summary");

// Shapes it does not recognise pass through untouched.
assert.deepEqual(summariseCollectionContext({ ok: true }), { ok: true });
assert.equal(summariseCollectionContext(null), null);
assert.deepEqual(summariseCollectionContext({ assets: "nope" }), { assets: "nope" });
console.log("context summary tests ok");
