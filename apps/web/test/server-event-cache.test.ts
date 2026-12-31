import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, test } from "bun:test";
import { createQueryKeys } from "../../../packages/client-runtime/src/state/query-keys";
import { applyServerEvent } from "../../../packages/client-runtime/src/state/server-events";

const keys = createQueryKeys(() => ({
  epoch: 7,
  blocked: false,
  endpoint: "synthetic",
  identity: "author",
  vaultId: "synthetic",
  environmentId: null,
}));

test("personal draft notices never fan out to clinical pages; clinical edits still do", () => {
  const normal: (readonly unknown[])[] = [];
  const drafts: unknown[] = [];
  const cache = {
    invalidate: (key: readonly unknown[]) => normal.push(key),
    invalidateDraft: (key: readonly unknown[], revision: string | null) =>
      drafts.push({ key, revision }),
    setSession() {},
    clearPrivate() {},
    updateJob() {},
  };
  const changed = {
    type: "record.changed",
    entityType: "consultation",
    entityId: "encounter",
    patientId: "patient",
  } as const;
  const owner = { authorUserId: "author", revision: "synthetic" };
  applyServerEvent(
    { ...changed, draft: { ...owner, kind: "encounterDraft" } },
    keys,
    cache,
    () => {},
  );
  applyServerEvent(
    {
      ...changed,
      draft: { ...owner, kind: "clinicalFormDraft", formType: "prescription", revision: null },
    },
    keys,
    cache,
    () => {},
  );
  expect(normal).toEqual([]);
  expect(drafts).toEqual([
    { key: keys.encounterDraft("encounter"), revision: "synthetic" },
    { key: keys.clinicalFormDraft("encounter", "prescription"), revision: null },
  ]);
  applyServerEvent(changed, keys, cache, () => {});
  expect(normal).toContainEqual(keys.consultations("patient"));
  expect(normal).toContainEqual(keys.consultationAiChoice("encounter"));
  expect(normal).toContainEqual(keys.timeline("patient"));
  expect(normal).toContainEqual(keys.dashboard);
});

test("exam tracking and source document changes refresh the open return-review queue for that patient only", () => {
  for (const entityType of ["examOrderItem", "patientDocument"] as const) {
    const invalidations: (readonly unknown[])[] = [];
    applyServerEvent(
      { type: "record.changed", entityType, entityId: "synthetic-record", patientId: "first" },
      keys,
      {
        invalidate: (key) => invalidations.push(key),
        invalidateDraft() {},
        setSession() {},
        updateJob() {},
        clearPrivate() {},
      },
      () => {},
    );
    expect(invalidations).toContainEqual([...keys.workspaceRoot, "overview-version", "first"]);
    expect(invalidations).not.toContainEqual([...keys.workspaceRoot, "overview-version", "other"]);
    expect(invalidations).toContainEqual([...keys.workspaceRoot, "return-review", "first"]);
    expect(invalidations).not.toContainEqual([...keys.workspaceRoot, "return-review", "other"]);
    expect(invalidations).not.toContainEqual([...keys.workspaceRoot, "return-review"]);
  }
});

test("a profile archive refreshes patient/search/pending/trash without reading unrelated panels or patients", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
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
  }
});
