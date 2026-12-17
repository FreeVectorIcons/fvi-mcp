import { z } from "zod";
import type { FviApiClient, ToolDefinition } from "./types.js";

/**
 * Collection guards for write tools (SDA: blog/mcp-collection-isolation, components 3 to 5).
 *
 * Every write tool accepts two optional arguments and forwards them on each API call it makes:
 * - `expectedCollectionId`: the server refuses with COLLECTION_MISMATCH, and writes nothing, when this
 *   connection is bound to a different collection.
 * - `confirmPublicCollection`: required for writes to the showcase or a public collection, which fail with
 *   PUBLIC_COLLECTION_CONFIRM_REQUIRED without it.
 * Successful writes return `collection: { id, name, visibility }`.
 */
export const COLLECTION_GUARD_INPUTS = {
  expectedCollectionId: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Id of the collection you mean to write to, from get_collection_context (collection.id). If this connection is bound to a different collection the call fails with COLLECTION_MISMATCH and nothing is written.",
    ),
  confirmPublicCollection: z
    .boolean()
    .optional()
    .describe(
      "Set true only after the user confirms this file belongs in a showcase or public collection, where it may be shown publicly. Without it such writes fail with PUBLIC_COLLECTION_CONFIRM_REQUIRED.",
    ),
};

export const COLLECTION_GUARD_NOTE =
  " Before writing, call get_collection_context and confirm collection.name is the collection the user means; pass its id as expectedCollectionId. The result names the collection written to (collection.name): if it is not the expected one, stop and tell the user.";

export type CollectionGuards = { expectedCollectionId?: string; confirmPublicCollection?: boolean };

function guardFields(guards: CollectionGuards): Record<string, unknown> {
  return {
    ...(guards.expectedCollectionId ? { expectedCollectionId: guards.expectedCollectionId } : {}),
    ...(guards.confirmPublicCollection === true ? { confirmPublicCollection: true } : {}),
  };
}

function withQuery(path: string, fields: Record<string, unknown>): string {
  const entries = Object.entries(fields);
  if (entries.length === 0) return path;
  const params = new URLSearchParams(entries.map(([key, value]) => [key, String(value)]));
  return `${path}${path.includes("?") ? "&" : "?"}${params.toString()}`;
}

/** An API client that adds the guard fields to every write request body (or query, for DELETE). */
export function guardedApi(api: FviApiClient, guards: CollectionGuards): FviApiClient {
  const fields = guardFields(guards);
  if (Object.keys(fields).length === 0) return api;
  return {
    ...api,
    get: (path, label) => api.get(path, label),
    post: (path, body, label) => api.post(path, { ...body, ...fields }, label),
    put: (path, body, label) => api.put(path, { ...body, ...fields }, label),
    patch: (path, body, label) => api.patch(path, { ...body, ...fields }, label),
    delete: (path, label) => api.delete(withQuery(path, fields), label),
    upload: (target, body, label) => api.upload(target, body, label),
    collectionPath: (path) => api.collectionPath(path),
  };
}

/** Adds the guard arguments, description note and forwarding to a write tool. Read tools are returned as-is. */
export function withCollectionGuards(definition: ToolDefinition): ToolDefinition {
  if (definition.scope === "read") return definition;
  return {
    ...definition,
    description: `${definition.description}${COLLECTION_GUARD_NOTE}`,
    inputSchema: { ...definition.inputSchema, ...COLLECTION_GUARD_INPUTS },
    handler: async (host, args) => {
      const { expectedCollectionId, confirmPublicCollection, ...rest } = args as Record<string, unknown> & CollectionGuards;
      return definition.handler(
        { ...host, api: guardedApi(host.api, { expectedCollectionId, confirmPublicCollection }) },
        rest as never,
      );
    },
  };
}
