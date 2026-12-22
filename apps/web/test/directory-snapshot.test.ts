import { expect, test } from "bun:test";
import { invalidateDirectorySnapshot } from "@pluma/client-runtime/operations";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

const snapshot = (count: number) => ({ total: count, completeness: { email: count } });

for (const prefix of [
  ["patients", "directory"],
  ["private", 3, "workspace", "directory"],
]) {
  test(`in-flight ${prefix[0]} directory cannot supersede a changed or cleared snapshot`, async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = [...prefix, "synthetic-term"];
    const reads: { resolve(total: number): void; signal: AbortSignal }[] = [];
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: ({ signal }) =>
        new Promise<number>((resolve) => {
          reads.push({ resolve, signal });
        }).then(snapshot),
    });
    const off = observer.subscribe(() => undefined);
    try {
      expect(reads).toHaveLength(1);
      const refreshed = invalidateDirectorySnapshot(client, prefix, { queryKey: prefix });
      expect(reads[0]?.signal.aborted).toBe(true);
      expect(reads).toHaveLength(2);
      reads[1]?.resolve(11);
      await refreshed;
      reads[0]?.resolve(10); // Simulates a server/transport too late to honour cancellation.
      await Promise.resolve();
      expect(client.getQueryData(key)).toEqual(snapshot(11));
      expect(client.getQueryCache().getAll()).toHaveLength(1);
      const pending = observer.refetch();
      client.clear();
      expect(reads[2]?.signal.aborted).toBe(true);
      reads[2]?.resolve(12);
      await pending;
      expect(client.getQueryCache().getAll()).toHaveLength(0);
    } finally {
      off();
      client.clear();
    }
  });
}
