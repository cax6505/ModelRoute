import { ownerRoute } from "@/lib/api/http";
import { getStore } from "@/lib/store";

const PAGE = 50;

export const GET = ownerRoute(async (request) => {
  const query = new URL(request.url).searchParams;
  const pick = (name: string) => query.get(name)?.slice(0, 100) || undefined;
  const store = await getStore();
  const rows = await store.listRequests({
    limit: PAGE + 1,
    before: Number(query.get("before")) || undefined,
    provider: pick("provider"),
    taskType: pick("task"),
    status: pick("status"),
    search: pick("q"),
  });
  const requests = rows.slice(0, PAGE);
  return Response.json({
    requests,
    nextBefore: rows.length > PAGE ? requests[requests.length - 1].createdAt : null,
  });
});
