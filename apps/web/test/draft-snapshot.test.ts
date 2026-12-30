import { expect, test } from "bun:test";
import { invalidateDraftSnapshot } from "@pluma/client-runtime/operations";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

test("TanStack draft invalidation skips matching acknowledgements and supersedes older fetches", async () => {
  const key = ["private", "synthetic-author", "encounterDraft", "encounter"];
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const reads: ((draft: { revision: string } | null) => void)[] = [];
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: () =>
      new Promise<{ draft: { revision: string } | null }>((resolve) => {
        reads.push((draft) => resolve({ draft }));
      }),
  });
  const off = observer.subscribe(() => undefined);
  try {
    const current = invalidateDraftSnapshot(client, key, "second");
    expect(reads).toHaveLength(2);
    reads[1]?.({ revision: "second" });
    await current;
    reads[0]?.({ revision: "first" });
    await Promise.resolve();
    await invalidateDraftSnapshot(client, key, "second");
    expect(reads).toHaveLength(2);
    expect(client.getQueryData(key)).toEqual({ draft: { revision: "second" } });
    const removed = invalidateDraftSnapshot(client, key, null);
    reads[2]?.(null);
    await removed;
    await invalidateDraftSnapshot(client, key, null);
    expect(reads).toHaveLength(3);
    expect(client.getQueryData(key)).toEqual({ draft: null });
    await invalidateDraftSnapshot(client, [...key, "not-observed"], "third");
    expect(client.getQueryCache().getAll()).toHaveLength(1);
  } finally {
    off();
    client.clear();
  }
});
