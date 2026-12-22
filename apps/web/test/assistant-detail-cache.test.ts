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
const active = () => true;
const turn = { base, saved };

function setup(key: readonly unknown[], empty = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
  });
  if (!empty) client.setQueryData(key, base);
  const reads: PromiseWithResolvers<AssistantSnapshot>[] = [];
  const replacement = Promise.withResolvers<void>();
  const query = new QueryObserver(client, {
    queryKey: key,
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

for (const [platform, key] of [
  ["Web", ["private", 12, "assistantThread", base.id]],
  ["Android", ["thread", base.id]],
] as const) {
  for (const staleArrivesLast of [true, false]) {
    test(
      platform +
        ": overlapping GET cannot revert the committed turn; stale last=" +
        staleArrivesLast,
      async () => {
        const { client, reads, query, replacement, close } = setup(key);
        try {
          const old = query.refetch();
          expect(reads).toHaveLength(1);
          const settling = settleAssistantDetail(client, key, active, turn);
          await replacement;
          expect(reads).toHaveLength(2);
          expect(client.getQueryData(key)).toEqual(base);
          if (!staleArrivesLast) reads[0]!.resolve(base);
          reads[1]!.resolve(later);
          await settling;
          if (staleArrivesLast) reads[0]!.resolve(base);
          await old;
          expect(client.getQueryData(key)).toEqual(later);
          expect(reads).toHaveLength(2);
        } finally {
          close();
        }
      },
    );
  }

  test(
    platform +
      ": completed base GET permits synchronous receipt; a later PATCH completion only re-reads",
    async () => {
      const { client, reads, query, close } = setup(key);
      try {
        const read = query.refetch();
        reads[0]!.resolve(base);
        await read;
        const done = settleAssistantDetail(client, key, active, turn);
        expect(client.getQueryData(key)).toEqual(saved);
        await done;
        expect(reads).toHaveLength(1);
        const rename = settleAssistantDetail(client, key, active);
        expect(client.getQueryData(key)).toEqual(saved);
        reads[1]!.resolve(later);
        await rename;
        expect(client.getQueryData(key)).toEqual(later);
      } finally {
        close();
      }
    },
  );

  test(platform + ": a completed independent revision beats a stale receipt", async () => {
    const { client, reads, query, close } = setup(key);
    try {
      const other = query.refetch();
      reads[0]!.resolve(later);
      await other;
      const done = settleAssistantDetail(client, key, active, turn);
      expect(client.getQueryData(key)).toEqual(later);
      reads[1]!.resolve(later);
      await done;
      expect(client.getQueryData(key)).toEqual(later);
    } finally {
      close();
    }
  });

  test(
    platform +
      ": receipt with an initial empty GET restarts it; removing access during cancel never repopulates",
    async () => {
      const { client, reads, replacement, close } = setup(key, true);
      try {
        expect(client.getQueryData(key)).toBeUndefined();
        const done = settleAssistantDetail(client, key, active, turn);
        await replacement;
        expect(reads).toHaveLength(2);
        reads[0]!.resolve(base);
        reads[1]!.resolve(saved);
        await done;
        expect(client.getQueryData(key)).toEqual(saved);
        const pending = client.invalidateQueries({ queryKey: key, exact: true });
        let epoch = 12;
        const late = settleAssistantDetail(client, key, () => epoch === 12, turn);
        epoch++;
        client.removeQueries({ queryKey: key, exact: true });
        reads[2]!.resolve(base);
        await Promise.all([pending, late]);
        expect(client.getQueryState(key)).toBeUndefined();
        expect(reads).toHaveLength(3);
        await settleAssistantDetail(client, key, active, turn);
        expect(client.getQueryState(key)).toBeUndefined();
      } finally {
        close();
      }
    },
  );
}
