import { HttpError, ownerRoute, readBody } from "@/lib/api/http";
import type { ProviderName, TaskType } from "@/lib/core/types";
import { FeedbackSchema } from "@/lib/schemas";
import { getStore } from "@/lib/store";

/** Thumbs up or down on one answer. Counts as evidence for its model. */
export const POST = ownerRoute(async (request) => {
  const { id, good } = await readBody(request, FeedbackSchema);
  const store = await getStore();
  const record = await store.getRequest(id);
  if (!record || record.status === "error") {
    throw new HttpError(404, "not_found", "That request was not found.");
  }
  if (await store.setFeedback(id, good)) {
    await store.addEvidence({
      taskType: record.taskType as TaskType,
      provider: record.provider as ProviderName,
      model: record.model,
      source: "feedback",
      passed: good,
      latencyMs: record.latencyMs,
    });
  }
  return Response.json({ saved: true });
});
