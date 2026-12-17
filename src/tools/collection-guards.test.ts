import assert from "node:assert/strict";
import { DEFAULT_TOOL_LIMITS } from "../limits.js";
import { COLLECTION_GUARD_NOTE, guardedApi } from "./collection-guards.js";
import { TOOL_DEFINITIONS } from "./definitions.js";
import type { FviApiClient } from "./types.js";

type Call = { method: string; path: string; body?: unknown };

function fakeApi(calls: Call[]): FviApiClient {
  const respond = async <T>(call: Call): Promise<T> => {
    calls.push(call);
    if (call.path.endsWith("/assets/uploads")) {
      return { asset: { id: "ast_1" }, collectionItemId: "itm_1", versionId: "ver_1", upload: { url: "/upload", method: "PUT" } } as T;
    }
    return { ok: true, collection: { id: "col_test", name: "Test", visibility: "private" } } as T;
  };
  return {
    get: (path) => respond({ method: "GET", path }),
    post: (path, body) => respond({ method: "POST", path, body }),
    put: (path, body) => respond({ method: "PUT", path, body }),
    patch: (path, body) => respond({ method: "PATCH", path, body }),
    delete: (path) => respond({ method: "DELETE", path }),
    upload: async () => {},
    collectionPath: async (path) => `/mcp/collections/col_test${path}`,
  };
}

// Every write tool takes the guard arguments and carries the note; read tools do not.
for (const definition of TOOL_DEFINITIONS) {
  const keys = Object.keys(definition.inputSchema);
  if (definition.scope === "read") {
    assert.ok(!keys.includes("expectedCollectionId"), definition.name);
    assert.ok(!definition.description.includes(COLLECTION_GUARD_NOTE), definition.name);
  } else {
    assert.ok(keys.includes("expectedCollectionId"), definition.name);
    assert.ok(keys.includes("confirmPublicCollection"), definition.name);
    assert.ok(definition.description.endsWith(COLLECTION_GUARD_NOTE), definition.name);
  }
}
const context = TOOL_DEFINITIONS.find((definition) => definition.name === "get_collection_context")!;
assert.match(context.description, /expectedCollectionId/);

// Guards travel in write bodies and DELETE queries, never on reads, and never reach the tool as arguments.
{
  const calls: Call[] = [];
  const update = TOOL_DEFINITIONS.find((definition) => definition.name === "update_asset")!;
  await update.handler(
    { api: fakeApi(calls), limits: DEFAULT_TOOL_LIMITS },
    { assetId: "ast_1", name: "New name", expectedCollectionId: "col_test", confirmPublicCollection: true } as never,
  );
  const patch = calls.find((call) => call.method === "PATCH")!;
  assert.deepEqual(
    { expectedCollectionId: (patch.body as Record<string, unknown>).expectedCollectionId, confirm: (patch.body as Record<string, unknown>).confirmPublicCollection },
    { expectedCollectionId: "col_test", confirm: true },
  );
}
{
  const calls: Call[] = [];
  const api = guardedApi(fakeApi(calls), { expectedCollectionId: "col a" });
  await api.delete("/mcp/collections/col_test/items/itm_1", "x");
  await api.get("/mcp/collections/col_test/context", "x");
  await api.post("/p", { a: 1 }, "x");
  assert.equal(calls[0].path, "/mcp/collections/col_test/items/itm_1?expectedCollectionId=col+a");
  assert.equal(calls[1].path, "/mcp/collections/col_test/context");
  assert.deepEqual(calls[2].body, { a: 1, expectedCollectionId: "col a" });
}
{
  // Without guards the client is passed through unchanged, and confirm=false is never sent.
  const calls: Call[] = [];
  const base = fakeApi(calls);
  assert.equal(guardedApi(base, {}), base);
  await guardedApi(base, { confirmPublicCollection: false }).post("/p", { a: 1 }, "x");
  assert.deepEqual(calls[0].body, { a: 1 });
}

console.log("collection-guards tests passed");
