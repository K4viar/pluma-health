import {
  invalidateDirectorySnapshot,
  invalidateDraftSnapshot,
} from "@pluma/client-runtime/operations";
import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { settleAssistantDetail } from "@pluma/client-runtime/assistant";
import type { AssistantSnapshot } from "@pluma/contracts/ai/assistant";

const base: AssistantSnapshot = {
  id: crypto.randomUUID(),
  ownerUserId: "fixture",
  patientId: null,
  consultationId: null,
  title: "base",
  messages: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  revision: crypto.randomUUID(),
};
const userMessage: AssistantSnapshot["messages"][number] = {
  id: crypto.randomUUID(),
  role: "user",
  content: "synthetic question",
  effort: "low",
  quickAction: "general",
  attachments: [],
  citations: [],
  createdAt: base.createdAt,
};
const saved = {
  ...base,
  revision: crypto.randomUUID(),
  messages: [
    userMessage,
    {
      ...userMessage,
      id: crypto.randomUUID(),
      role: "assistant" as const,
      content: "synthetic answer",
    },
  ],
};
const later = { ...saved, revision: crypto.randomUUID(), title: "later edit on another device" };
const assistantKey = ["private", 12, "assistantThread", base.id];
const active = () => true;
const turn = { base, saved };

function setup(empty = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  if (!empty) client.setQueryData(assistantKey, base);
  const reads: PromiseWithResolvers<AssistantSnapshot>[] = [];
  const replacement = Promise.withResolvers<void>();
  const query = new QueryObserver(client, {
    queryKey: assistantKey,
    queryFn: () => {
      // The previous snapshot can arrive even when the transport ignores the AbortSignal.
      const read = Promise.withResolvers<AssistantSnapshot>();
      reads.push(read);
      if (reads.length === 2) replacement.resolve();
      return read.promise;
    },
  });
  const close = query.subscribe(() => {});
  return {
    client,
    reads,
    query,
    replacement: replacement.promise,
    close: () => {
      close();
      client.clear();
    },
  };
}

test("a late assistant GET cannot revert a committed turn", async () => {
  const { client, reads, query, replacement, close } = setup();
  try {
    const old = query.refetch();
    expect(reads).toHaveLength(1);
    const settling = settleAssistantDetail(client, assistantKey, active, turn);
    await replacement;
    expect(reads).toHaveLength(2);
    expect(client.getQueryData(assistantKey)).toEqual(base);
    reads[1]!.resolve(later);
    await settling;
    reads[0]!.resolve(base);
    await old;
    expect(client.getQueryData(assistantKey)).toEqual(later);
    expect(reads).toHaveLength(2);
  } finally {
    close();
  }
});
test("a matching assistant receipt applies locally and a later rename refreshes it", async () => {
  const { client, reads, query, close } = setup();
  try {
    const read = query.refetch();
    reads[0]!.resolve(base);
    await read;
    const done = settleAssistantDetail(client, assistantKey, active, turn);
    expect(client.getQueryData(assistantKey)).toEqual(saved);
    await done;
    expect(reads).toHaveLength(1);
    const rename = settleAssistantDetail(client, assistantKey, active);
    expect(client.getQueryData(assistantKey)).toEqual(saved);
    reads[1]!.resolve(later);
    await rename;
    expect(client.getQueryData(assistantKey)).toEqual(later);
  } finally {
    close();
  }
});

test("an independent assistant revision supersedes a stale receipt", async () => {
  const { client, reads, query, close } = setup();
  try {
    const other = query.refetch();
    reads[0]!.resolve(later);
    await other;
    const done = settleAssistantDetail(client, assistantKey, active, turn);
    expect(client.getQueryData(assistantKey)).toEqual(later);
    reads[1]!.resolve(later);
    await done;
    expect(client.getQueryData(assistantKey)).toEqual(later);
  } finally {
    close();
  }
});

test("assistant refresh cannot repopulate the cache after access is removed", async () => {
  const { client, reads, replacement, close } = setup(true);
  try {
    expect(client.getQueryData(assistantKey)).toBeUndefined();
    const done = settleAssistantDetail(client, assistantKey, active, turn);
    await replacement;
    expect(reads).toHaveLength(2);
    reads[0]!.resolve(base);
    reads[1]!.resolve(saved);
    await done;
    expect(client.getQueryData(assistantKey)).toEqual(saved);
    const pending = client.invalidateQueries({ queryKey: assistantKey, exact: true });
    let epoch = 12;
    const late = settleAssistantDetail(client, assistantKey, () => epoch === 12, turn);
    epoch++;
    client.removeQueries({ queryKey: assistantKey, exact: true });
    reads[2]!.resolve(base);
    await Promise.all([pending, late]);
    expect(client.getQueryState(assistantKey)).toBeUndefined();
    expect(reads).toHaveLength(3);
    await settleAssistantDetail(client, assistantKey, active, turn);
    expect(client.getQueryState(assistantKey)).toBeUndefined();
  } finally {
    close();
  }
});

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

const directorySnapshot = (count: number) => ({ total: count, completeness: { email: count } });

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
        }).then(directorySnapshot),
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
      expect(client.getQueryData(key)).toEqual(directorySnapshot(11));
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
