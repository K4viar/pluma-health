import { describe, expect, mock, test } from "bun:test";
import {
  clearClinicalFormDraft,
  persistClinicalFormDraft,
  type ClinicalFormPersistence,
  type DraftStatus,
  type FormDraftSnapshot,
} from "../src/features/patient-detail/clinical-form-persistence";

function snapshot(note: string): FormDraftSnapshot {
  const payload = { note };
  return { payload, serialized: JSON.stringify(payload) };
}

const savedDraft = {
  consultationId: "encounter-fixture",
  patientId: "patient-fixture",
  authorUserId: "clinician",
  formType: "prescription" as const,
  revision: "00000000-0000-4000-8000-000000000008",
  payload: snapshot("texto em edição").payload,
  updatedAt: "2026-05-01T12:00:00Z",
};

function fixture() {
  const statuses: DraftStatus[] = [];
  const errors: (string | null)[] = [];
  const saveDraft = mock(async () => ({ draft: savedDraft }));
  const deleteDraft = mock(async () => undefined);
  const cacheDraft = mock<ClinicalFormPersistence["cacheDraft"]>(() => undefined);
  const input: ClinicalFormPersistence = {
    enabled: true,
    consultationId: "encounter-fixture",
    formType: "prescription",
    hydratedRef: { current: true },
    latestRef: { current: snapshot("texto em edição") },
    savedRef: { current: snapshot("texto anterior").serialized },
    pendingRef: { current: null },
    revisionRef: { current: "00000000-0000-4000-8000-000000000007" },
    generationRef: { current: 0 },
    clearingRef: { current: null },
    pendingClearRef: { current: null },
    setStatus: (status) => {
      statuses.push(status);
    },
    setError: (error) => {
      errors.push(error);
    },
    setSavedSerialized: () => undefined,
    saveDraft,
    deleteDraft,
    cacheDraft,
  };
  return { input, statuses, errors, saveDraft, deleteDraft, cacheDraft };
}

describe("clinical form draft persistence", () => {
  test("clears an in-flight save after it settles and never restores the emitted payload", async () => {
    const state = fixture();
    const pending = Promise.withResolvers<{ draft: typeof savedDraft }>();
    state.saveDraft.mockImplementationOnce(() => pending.promise);
    const saving = persistClinicalFormDraft(state.input);
    const queuedSaving = persistClinicalFormDraft(state.input);
    const empty = snapshot("");
    const clearing = clearClinicalFormDraft(state.input, empty);
    expect(state.deleteDraft).not.toHaveBeenCalled();
    pending.resolve({ draft: savedDraft });
    await Promise.all([saving, queuedSaving, clearing]);
    await persistClinicalFormDraft(state.input);
    expect(state.saveDraft).toHaveBeenCalledTimes(1);
    expect(state.deleteDraft).toHaveBeenCalledTimes(1);
    expect(state.deleteDraft).toHaveBeenCalledWith(
      "encounter-fixture",
      "prescription",
      savedDraft.revision,
    );
    expect(state.input.latestRef.current).toEqual(empty);
    expect(state.input.savedRef.current).toBe(empty.serialized);
    expect(state.input.revisionRef.current).toBeNull();
    expect(state.input.pendingRef.current).toBeNull();
    expect(state.input.pendingClearRef.current).toBeNull();
    expect(state.cacheDraft.mock.calls).toEqual([[null]]);
  });

  test("still removes the emitted draft when the old save fails its revision check", async () => {
    const state = fixture();
    const pending = Promise.withResolvers<{ draft: typeof savedDraft }>();
    state.saveDraft.mockImplementationOnce(() => pending.promise);
    const staleRevision = new Error("Revisão emitida já removida");
    const saving = persistClinicalFormDraft(state.input);
    const savingResult = saving.catch((cause: unknown) => cause);
    const clearing = clearClinicalFormDraft(state.input, snapshot(""));
    pending.reject(staleRevision);
    await clearing;
    expect(await savingResult).toBe(staleRevision);
    expect(state.deleteDraft).toHaveBeenCalledTimes(1);
    expect(state.saveDraft).toHaveBeenCalledTimes(1);
    expect(state.statuses.at(-1)).toBe("saved");
    expect(state.errors.at(-1)).toBeNull();
  });

  test("retains a failed delete for explicit retry without autosaving the old form", async () => {
    const state = fixture();
    const failedDelete = new Error("Falha real de exclusão");
    state.deleteDraft.mockRejectedValueOnce(failedDelete);
    const empty = snapshot("");
    await expect(clearClinicalFormDraft(state.input, empty)).rejects.toBe(failedDelete);
    expect(state.statuses.at(-1)).toBe("error");
    expect(state.errors.at(-1)).toBe(failedDelete.message);
    expect(state.cacheDraft).not.toHaveBeenCalled();
    await expect(persistClinicalFormDraft(state.input)).rejects.toBe(failedDelete);
    expect(state.saveDraft).not.toHaveBeenCalled();
    await clearClinicalFormDraft(state.input, empty);
    expect(state.deleteDraft).toHaveBeenCalledTimes(2);
    expect(state.input.pendingClearRef.current).toBeNull();
    expect(state.input.savedRef.current).toBe(empty.serialized);
    expect(state.cacheDraft.mock.calls).toEqual([[null]]);
  });

  test("a flush waits for an intermediate PATCH even after reverting to the last confirmed payload", async () => {
    const state = fixture();
    const original = snapshot("texto anterior");
    const intermediateAck = Promise.withResolvers<{ draft: typeof savedDraft }>();
    const revertedAck = Promise.withResolvers<{ draft: typeof savedDraft }>();
    const revertedStarted = Promise.withResolvers<void>();
    const revertedDraft = {
      ...savedDraft,
      payload: original.payload,
      revision: "00000000-0000-4000-8000-000000000009",
    };
    state.saveDraft.mockImplementationOnce(() => intermediateAck.promise);
    state.saveDraft.mockImplementationOnce(() => {
      revertedStarted.resolve();
      return revertedAck.promise;
    });
    const saving = persistClinicalFormDraft(state.input);
    state.input.latestRef.current = original;
    let flushSettled = false;
    const flushing = persistClinicalFormDraft(state.input).then(() => {
      flushSettled = true;
      return undefined;
    });
    try {
      await Promise.resolve();
      expect(flushSettled).toBe(false);
      intermediateAck.resolve({ draft: savedDraft });
      await revertedStarted.promise;
      expect(state.saveDraft).toHaveBeenCalledTimes(2);
      expect(state.saveDraft).toHaveBeenLastCalledWith("encounter-fixture", "prescription", {
        payload: original.payload,
        expectedRevision: savedDraft.revision,
      });
      expect(flushSettled).toBe(false);
      revertedAck.resolve({ draft: revertedDraft });
      await Promise.all([saving, flushing]);
      expect(state.input.savedRef.current).toBe(original.serialized);
      expect(state.input.revisionRef.current).toBe(revertedDraft.revision);
      expect(state.input.pendingRef.current).toBeNull();
      expect(flushSettled).toBe(true);
    } finally {
      intermediateAck.resolve({ draft: savedDraft });
      revertedAck.resolve({ draft: revertedDraft });
      await Promise.all([saving, flushing]);
    }
  });

  test("flushes new edits made during cleanup before pending navigation can proceed", async () => {
    const state = fixture();
    const pendingDelete = Promise.withResolvers<undefined>();
    const pendingSave = Promise.withResolvers<{ draft: typeof savedDraft }>();
    state.deleteDraft.mockImplementationOnce(() => pendingDelete.promise);
    state.saveDraft.mockImplementationOnce(() => pendingSave.promise);
    const clearing = clearClinicalFormDraft(state.input, snapshot(""));
    const next = snapshot("nova receita em elaboração");
    state.input.latestRef.current = next;
    let persistenceSettled = false;
    const queuedSaving = persistClinicalFormDraft(state.input).then(() => {
      persistenceSettled = true;
      return undefined;
    });
    pendingDelete.resolve(undefined);
    await clearing;
    expect(state.input.latestRef.current).toEqual(next);
    expect(persistenceSettled).toBe(false);
    expect(state.saveDraft).toHaveBeenCalledWith("encounter-fixture", "prescription", {
      payload: next.payload,
      expectedRevision: null,
    });
    pendingSave.resolve({
      draft: {
        ...savedDraft,
        revision: "00000000-0000-4000-8000-000000000001",
        payload: next.payload,
      },
    });
    await queuedSaving;
    expect(persistenceSettled).toBe(true);
    expect(state.statuses.at(-1)).toBe("saved");
    expect(state.input.savedRef.current).toBe(next.serialized);
    expect(state.cacheDraft.mock.calls).toEqual([
      [null],
      [{ ...savedDraft, revision: "00000000-0000-4000-8000-000000000001", payload: next.payload }],
    ]);
  });
});
