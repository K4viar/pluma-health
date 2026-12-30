// Invalidate only the authoritative draft query. Never advance an editor's
// expectedRevision or replace its unsaved contents from a WebSocket message.
export async function invalidateDraftSnapshot(
  client: {
    getQueryState(
      key: readonly unknown[],
    ): { data: unknown; fetchStatus: string; isInvalidated: boolean } | undefined;
    cancelQueries(filters: { queryKey: readonly unknown[]; exact: true }): Promise<void>;
    invalidateQueries(filters: { queryKey: readonly unknown[]; exact: true }): Promise<void>;
  },
  queryKey: readonly unknown[],
  revision: string | null,
) {
  const state = client.getQueryState(queryKey);
  if (!state) return;
  const data = state.data;
  if (
    state.fetchStatus === "idle" &&
    !state.isInvalidated &&
    data &&
    typeof data === "object" &&
    "draft" in data
  ) {
    const draft = data.draft;
    if (
      draft === null
        ? revision === null
        : draft && typeof draft === "object" && "revision" in draft && draft.revision === revision
    )
      return;
  }
  const filters = { queryKey, exact: true } as const;
  if (state.fetchStatus !== "idle") void client.cancelQueries(filters);
  await client.invalidateQueries(filters);
}
