import { HttpError, ownerRoute, readBody } from "@/lib/api/http";
import { generateApiKey } from "@/lib/middleware/auth";
import { CreateApiKeySchema } from "@/lib/schemas";
import { getStore, type ApiKeyRecord } from "@/lib/store";

const visible = ({ keyHash: _hash, ...key }: ApiKeyRecord) => {
  void _hash;
  return key;
};

export type VisibleKey = ReturnType<typeof visible>;

export const GET = ownerRoute(async () => {
  const store = await getStore();
  return Response.json({ keys: (await store.listKeys()).map(visible) });
});

/** The full key is returned once and never stored. */
export const POST = ownerRoute(async (request) => {
  const { name, rateLimitRpm } = await readBody(request, CreateApiKeySchema);
  const { rawKey, keyHash, keyPrefix } = generateApiKey();
  const key: ApiKeyRecord = {
    id: crypto.randomUUID(),
    name,
    keyHash,
    keyPrefix,
    rateLimitRpm,
    revoked: false,
    lastUsedAt: null,
    createdAt: Date.now(),
  };
  await (await getStore()).createKey(key);
  return Response.json({ rawKey, key: visible(key) }, { status: 201 });
});

export const DELETE = ownerRoute(async (request) => {
  const id = new URL(request.url).searchParams.get("id");
  if (!id) throw new HttpError(400, "invalid_request", "Say which key to revoke.");
  if (!(await (await getStore()).revokeKey(id))) {
    throw new HttpError(404, "not_found", "That key was not found.");
  }
  return Response.json({ revoked: true, id });
});
