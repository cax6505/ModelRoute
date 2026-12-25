import { openAIErrorResponse, requireCaller } from "@/lib/api/http";
import { providerRegistry } from "@/lib/providers/registry";

/** GET /v1/models: the free models available right now, plus the auto modes. */
export async function GET(request: Request) {
  try {
    await requireCaller(request);
    const models = await providerRegistry.availableModels();
    const created = 1_798_156_800;
    return Response.json({
      object: "list",
      data: [
        ...["auto", "auto:quality", "auto:fast", "auto:cheap"].map((id) => ({
          id,
          object: "model",
          created,
          owned_by: "modelroute",
        })),
        ...models.map((model) => ({
          id: `${model.provider}/${model.id}`,
          object: "model",
          created,
          owned_by: model.provider,
          context_window: model.contextWindow,
        })),
      ],
    });
  } catch (error) {
    return openAIErrorResponse(error);
  }
}
