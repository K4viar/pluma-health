import { expect, test } from "bun:test";
import { createQueryKeys } from "../src/state/query-keys";
import { applyServerEvent } from "../src/state/server-events";

test("personal draft notices never fan out to clinical pages; clinical edits still do", () => {
  const keys = createQueryKeys(() => ({
    epoch: 7,
    blocked: false,
    endpoint: "synthetic",
    identity: "author",
    vaultId: "synthetic",
    environmentId: null,
  }));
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
  for (let i = 0; i < 5; i++)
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
    ...Array.from({ length: 5 }, () => ({
      key: keys.encounterDraft("encounter"),
      revision: "synthetic",
    })),
    { key: keys.clinicalFormDraft("encounter", "prescription"), revision: null },
  ]);
  applyServerEvent(changed, keys, cache, () => {});
  expect(normal).toContainEqual(keys.consultations("patient"));
  expect(normal).toContainEqual(keys.consultationAiChoice("encounter"));
  expect(normal).toContainEqual(keys.timeline("patient"));
  expect(normal).toContainEqual(keys.dashboard);
});
