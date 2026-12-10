import type { LocalResourcesStatus } from "@medsuite/contracts/ai/local-resources";
import { queryOptions } from "@tanstack/react-query";
import { clinicalApi } from "../../lib/api";

export const localResourceQuery = queryOptions({
  queryKey: ["settings", "local-resources"],
  queryFn: clinicalApi.localResources,
});

export function workingResource(status: LocalResourcesStatus | undefined) {
  return status?.resources.find((item) => item.job && item.job.phase !== "failed");
}
