import type { ClinicalFormDraft, ClinicalFormDraftType } from "@pluma/contracts/consultation";
import type { JsonValue } from "@pluma/contracts/shared";

export type DraftStatus = "loading" | "saved" | "unsaved" | "saving" | "recovered" | "error";
export type FormDraftSnapshot = { payload: Record<string, JsonValue>; serialized: string };
type DraftRef<T> = { current: T };

export type PendingDraftClear = {
  target: FormDraftSnapshot;
  discardedSerialized: string;
  failure?: unknown;
};

export type ClinicalFormPersistence = {
  enabled: boolean;
  consultationId: string | null;
  formType: ClinicalFormDraftType;
  hydratedRef: DraftRef<boolean>;
  latestRef: DraftRef<FormDraftSnapshot>;
  savedRef: DraftRef<string>;
  pendingRef: DraftRef<Promise<void> | null>;
  revisionRef: DraftRef<string | null>;
  generationRef: DraftRef<number>;
  clearingRef: DraftRef<Promise<void> | null>;
  pendingClearRef: DraftRef<PendingDraftClear | null>;
  setStatus: (status: DraftStatus) => void;
  setError: (error: string | null) => void;
  setSavedSerialized: (serialized: string) => void;
  saveDraft: (
    consultationId: string,
    formType: ClinicalFormDraftType,
    input: { payload: Record<string, JsonValue>; expectedRevision: string | null },
  ) => Promise<{ draft: ClinicalFormDraft | null }>;
  deleteDraft: (
    consultationId: string,
    formType: ClinicalFormDraftType,
    expectedRevision: string | null,
  ) => Promise<unknown>;
  cacheDraft: (draft: ClinicalFormDraft | null) => void;
};

export async function persistClinicalFormDraft(input: ClinicalFormPersistence): Promise<void> {
  const {
    enabled,
    consultationId,
    formType,
    hydratedRef,
    latestRef,
    savedRef,
    pendingRef,
    revisionRef,
    generationRef,
    clearingRef,
    pendingClearRef,
    setStatus,
    setError,
    setSavedSerialized,
    saveDraft,
  } = input;
  if (!enabled || !consultationId || !hydratedRef.current) return;
  if (pendingClearRef.current) {
    if (clearingRef.current) {
      await clearingRef.current;
      await persistClinicalFormDraft(input);
    } else
      throw (
        pendingClearRef.current.failure ??
        new Error("Não foi possível limpar o rascunho emitido. Tente novamente.")
      );
    return;
  }
  if (latestRef.current.serialized === savedRef.current) return;
  const generation = generationRef.current;
  if (pendingRef.current) {
    await pendingRef.current;
    if (generation === generationRef.current) await persistClinicalFormDraft(input);
    return;
  }
  const captured = latestRef.current;
  setStatus("saving");
  setError(null);
  const request = saveDraft(consultationId, formType, {
    payload: captured.payload,
    expectedRevision: revisionRef.current,
  }).then((result) => {
    if (!result.draft) throw new Error("O servidor não devolveu o rascunho salvo.");
    revisionRef.current = result.draft.revision;
    if (generation === generationRef.current) {
      input.cacheDraft(result.draft);
      savedRef.current = captured.serialized;
      setSavedSerialized(captured.serialized);
    }
    return undefined;
  });
  pendingRef.current = request;
  try {
    await request;
    if (generation === generationRef.current)
      setStatus(latestRef.current.serialized === captured.serialized ? "saved" : "unsaved");
  } catch (cause) {
    if (generation === generationRef.current) {
      setStatus("error");
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível proteger este formulário no banco criptografado.",
      );
    }
    throw cause;
  } finally {
    if (pendingRef.current === request) pendingRef.current = null;
  }
  if (generation === generationRef.current && latestRef.current.serialized !== savedRef.current)
    await persistClinicalFormDraft(input);
}

export function clearClinicalFormDraft(
  input: ClinicalFormPersistence,
  target: FormDraftSnapshot,
): Promise<void> {
  const { enabled, consultationId, formType, generationRef, clearingRef, pendingClearRef } = input;
  if (!enabled || !consultationId) return Promise.resolve();
  const generation = ++generationRef.current;
  const previousClear = clearingRef.current;
  const pendingSave = input.pendingRef.current;
  const previousTarget = pendingClearRef.current;
  const clear: PendingDraftClear = {
    target,
    discardedSerialized:
      previousTarget?.target.serialized === target.serialized
        ? previousTarget.discardedSerialized
        : input.latestRef.current.serialized,
  };
  pendingClearRef.current = clear;
  input.setStatus("saving");
  input.setError(null);
  const run = async (): Promise<void> => {
    try {
      await previousClear?.catch(() => undefined);
      await pendingSave?.catch(() => undefined);
      await input.deleteDraft(consultationId, formType, input.revisionRef.current);
      if (generation !== generationRef.current) return;
      input.revisionRef.current = null;
      input.savedRef.current = target.serialized;
      if (input.latestRef.current.serialized === clear.discardedSerialized)
        input.latestRef.current = target;
      input.setSavedSerialized(target.serialized);
      input.setStatus(
        input.latestRef.current.serialized === target.serialized ? "saved" : "unsaved",
      );
      input.setError(null);
      input.cacheDraft(null);
      pendingClearRef.current = null;
    } catch (cause) {
      if (generation === generationRef.current) {
        clear.failure = cause;
        input.setStatus("error");
        input.setError(
          cause instanceof Error
            ? cause.message
            : "Não foi possível limpar o rascunho emitido. Tente novamente.",
        );
      }
      throw cause;
    } finally {
      if (clearingRef.current === request) clearingRef.current = null;
    }
  };
  const request = run();
  clearingRef.current = request;
  return request;
}
