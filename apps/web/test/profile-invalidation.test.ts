import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { makeClientRuntime } from "@pluma/client-runtime";
import { applyServerEvent } from "../../../packages/client-runtime/src/state/server-events";

test("a profile archive refreshes patient/search/pending/trash without reading unrelated panels or patients", async () => {
  const runtime = makeClientRuntime();
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const keys = runtime.queryKeys;
  const root = keys.workspaceRoot;
  const observed = [
    keys.patient("matched"),
    keys.patient("other"),
    [...root, "profile", "matched"],
    [...root, "profile", "other"],
    [...keys.patientsRoot, "search"],
    [...root, "directory", "filter"],
    [...root, "pending", "mine"],
    [...root, "trash", "filter"],
    [...root, "groups"],
    [...root, "calendar"],
    [...root, "keys"],
  ];
  const reads: string[] = [];
  const off = observed.map((queryKey) =>
    new QueryObserver(client, {
      queryKey,
      initialData: 0,
      queryFn: async () => {
        reads.push(JSON.stringify(queryKey));
        return 1;
      },
    }).subscribe(() => {}),
  );
  const pending: Promise<void>[] = [];
  const cache = {
    invalidate: (queryKey: readonly unknown[]) =>
      pending.push(client.invalidateQueries({ queryKey })),
    invalidateDraft() {},
    setSession() {},
    updateJob() {},
    clearPrivate() {},
  };
  try {
    for (const patientId of ["matched", null]) {
      reads.length = 0;
      applyServerEvent(
        { type: "record.changed", entityType: "patientExtended", entityId: "synthetic", patientId },
        keys,
        cache,
        () => {},
      );
      await Promise.all(pending.splice(0));
      expect(reads.toSorted()).toEqual(
        [
          ...(patientId ? [keys.patient("matched")] : [[...root, "profile", "other"]]),
          [...root, "profile", "matched"],
          [...keys.patientsRoot, "search"],
          [...root, "directory", "filter"],
          [...root, "pending", "mine"],
          [...root, "trash", "filter"],
        ]
          .map((x) => JSON.stringify(x))
          .toSorted(),
      );
    }
  } finally {
    off.forEach((stop) => stop());
    client.clear();
    await runtime.dispose();
  }
});
