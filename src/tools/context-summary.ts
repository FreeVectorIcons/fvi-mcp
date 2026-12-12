/**
 * The agent-facing shape of `get_collection_context`.
 *
 * The API returns every asset three times: `assets`, `documents` (the brand documents) and `sourceAssets`
 * (everything else). A host that already holds the full list answers "list the assets" itself and draws
 * its own table, so the interactive browser (`list_collection_assets`) never runs. This keeps the brand
 * documents, the strategy and the DESIGN.md context, and replaces the two full asset lists with counts and
 * a pointer. The API response is unchanged; other clients of it are unaffected.
 */

type JsonRecord = Record<string, unknown>;

export const ASSET_LIST_TOOL = "list_collection_assets";
export const ASSET_SEARCH_TOOL = "search_collection_assets";

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function countByKind(assets: unknown[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const asset of assets) {
    const kind = isRecord(asset) && typeof asset.assetKind === "string" && asset.assetKind ? asset.assetKind : "other";
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

/** Returns the context with `assets` and `sourceAssets` replaced by counts and a pointer. Other shapes pass through. */
export function summariseCollectionContext(context: unknown): unknown {
  if (!isRecord(context) || !Array.isArray(context.assets)) return context;
  const { assets, sourceAssets, ...rest } = context;
  const total = typeof rest.assetCount === "number" ? rest.assetCount : assets.length;
  const documents = Array.isArray(rest.documents) ? rest.documents.length : 0;
  return {
    ...rest,
    assetCount: total,
    assetSummary: {
      total,
      documents,
      sourceAssets: Array.isArray(sourceAssets) ? sourceAssets.length : Math.max(0, total - documents),
      byKind: countByKind(assets),
      note: `The asset list is not included here. To show the user the assets, call ${ASSET_LIST_TOOL} (it opens an interactive browser). To find specific assets, call ${ASSET_SEARCH_TOOL}. The brand documents are listed in "documents".`,
    },
  };
}
