// invalidateQueries reuses a pending *first* fetch (no cached data). A change
// arriving after that request's snapshot needs a fresh generation even then.
export function invalidateDirectorySnapshot<Filters>(
  client: {
    cancelQueries(filters: {
      queryKey: readonly unknown[];
      predicate: (query: { state: { data: unknown; fetchStatus: string } }) => boolean;
    }): Promise<void>;
    invalidateQueries(filters: Filters): Promise<void>;
  },
  directoryPrefix: readonly unknown[],
  filters: Filters,
) {
  // TanStack marks the request cancelled synchronously, including when the
  // transport ignores abort. Do not await here and leave a gap before refetch.
  void client.cancelQueries({
    queryKey: directoryPrefix,
    predicate: ({ state }) => state.data === undefined && state.fetchStatus === "fetching",
  });
  return client.invalidateQueries(filters);
}
