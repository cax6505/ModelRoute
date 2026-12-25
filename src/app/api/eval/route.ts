import { viewerRoute } from "@/lib/api/http";
import { runClassifierBenchmark } from "@/lib/core/benchmark";

/** Score the prompt classifier against its labelled test set. */
export const POST = viewerRoute(async () => Response.json(runClassifierBenchmark()));
