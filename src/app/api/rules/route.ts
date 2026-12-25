import { HttpError, ownerRoute, readBody, viewerRoute } from "@/lib/api/http";
import { isFreeModel } from "@/lib/providers/catalog";
import { PolicySchema } from "@/lib/schemas";
import { getStore } from "@/lib/store";

export const GET = viewerRoute(async () =>
  Response.json({ policies: await (await getStore()).listPolicies() }),
);

export const PUT = ownerRoute(async (request) => {
  const policy = await readBody(request, PolicySchema);
  const paid = policy.candidates.find(
    (candidate) => !isFreeModel(candidate.provider, candidate.model),
  );
  if (paid) {
    throw new HttpError(400, "not_free", `${paid.provider}/${paid.model} is not on the free list.`);
  }
  await (await getStore()).savePolicy(policy);
  return Response.json({ policy });
});

/** Go back to ranking by evidence. */
export const DELETE = ownerRoute(async (request) => {
  const query = new URL(request.url).searchParams;
  await (await getStore()).deletePolicy(
    query.get("taskType") ?? "",
    query.get("priority") ?? "",
  );
  return Response.json({ deleted: true });
});
