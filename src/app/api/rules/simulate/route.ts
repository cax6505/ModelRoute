import { viewerRoute, readBody } from "@/lib/api/http";
import { circuitBreaker } from "@/lib/core/circuit-breaker";
import { classifyWithRules } from "@/lib/core/classifier";
import { estimateTokens, loadRoutingState } from "@/lib/core/gateway";
import { rankModels } from "@/lib/core/router";
import { SimulationSchema } from "@/lib/schemas";
import { getStore } from "@/lib/store";

/** Show how a prompt would be routed without calling any model. */
export const POST = viewerRoute(async (request) => {
  const { prompt, priority } = await readBody(request, SimulationSchema);
  const decision = rankModels({
    ...(await loadRoutingState(await getStore())),
    classification: classifyWithRules(prompt),
    priority,
    estimatedTokens: estimateTokens({ messages: [{ role: "user", content: prompt }] }),
    isProviderDown: (provider) => circuitBreaker.getStatus(provider).state === "OPEN",
  });
  return Response.json({ decision });
});
