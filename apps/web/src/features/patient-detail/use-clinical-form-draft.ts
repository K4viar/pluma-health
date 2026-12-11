import type { ClinicalFormDraftType } from "@pluma/contracts/consultation";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import { Schema } from "effect";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, useLayoutEffect, useMemo } from "react";
import {
  deleteClinicalFormDraft,
  getClinicalFormDraft,
  queryKeys,
  saveClinicalFormDraft,
} from "../../lib/api";
import { getAccessEpoch } from "../../lib/access-scope";
import { stableJsonStringify } from "@pluma/shared/json";

import {
  clearClinicalFormDraft,
  persistClinicalFormDraft,
  type ClinicalFormPersistence,
  type DraftStatus,
  type PendingDraftClear,
} from "./clinical-form-persistence";

export function useClinicalFormDraft({
  consultationId,
  formType,
  value,
  onRestore,
}: {
  consultationId: string | null;
  formType: ClinicalFormDraftType;
  value: unknown;
  onRestore: (payload: Record<string, JsonValue>) => void;
}) {
  const enabled = Boolean(consultationId);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<DraftStatus>(enabled ? "loading" : "saved");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(!enabled);
  const [savedSerialized, setSavedSerialized] = useState("");
  const payload = toJsonObject(value);
  const serialized = stableJsonStringify(payload);
  const hydratedRef = useRef(!enabled);
  const revisionRef = useRef<string | null>(null);
  const savedRef = useRef("");
  const latestRef = useRef({ payload, serialized });
  const pendingRef = useRef<Promise<void> | null>(null);
  const generationRef = useRef(0);
  const clearingRef = useRef<Promise<void> | null>(null);
  const pendingClearRef = useRef<PendingDraftClear | null>(null);
  const onRestoreRef = useRef(onRestore);
  useLayoutEffect(() => {
    latestRef.current = { payload, serialized };
    onRestoreRef.current = onRestore;
  }, [payload, serialized, onRestore]);
  const draftQuery = useQuery({
    queryKey: queryKeys.clinicalFormDraft(consultationId ?? "none", formType),
    queryFn: () => getClinicalFormDraft(consultationId ?? "", formType),
    enabled,
  });
  const hydrate = useCallback(
    (draft: Awaited<ReturnType<typeof getClinicalFormDraft>>["draft"]) => {
      revisionRef.current = draft?.revision ?? null;
      savedRef.current = draft ? stableJsonStringify(draft.payload) : latestRef.current.serialized;
      setSavedSerialized(savedRef.current);
      if (draft) onRestoreRef.current(draft.payload);
      hydratedRef.current = true;
      setReady(true);
      setStatus(draft ? "recovered" : "saved");
      setError(null);
    },
    [],
  );
  useEffect(() => {
    if (!enabled || !consultationId) return undefined;
    let active = true;
    void queryClient
      .fetchQuery({
        queryKey: queryKeys.clinicalFormDraft(consultationId, formType),
        queryFn: () => getClinicalFormDraft(consultationId, formType),
      })
      .then(({ draft }) => {
        if (active && !hydratedRef.current) hydrate(draft);

        return undefined;
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [consultationId, enabled, formType, hydrate, queryClient]);
  const persistence = useMemo<ClinicalFormPersistence>(() => {
    const key = queryKeys.clinicalFormDraft(consultationId ?? "none", formType);
    return {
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
      saveDraft: saveClinicalFormDraft,
      deleteDraft: deleteClinicalFormDraft,
      cacheDraft: (draft) => {
        if (getAccessEpoch() !== key[1]) return;
        void queryClient.cancelQueries({ queryKey: key, exact: true });
        queryClient.setQueryData(key, { draft });
      },
    };
  }, [consultationId, enabled, formType, queryClient]);
  const persist = useCallback(() => persistClinicalFormDraft(persistence), [persistence]);
  const dirty = enabled && ready && serialized !== savedSerialized;
  const visibleStatus: DraftStatus =
    dirty && status !== "saving" && status !== "error" ? "unsaved" : status;
  useEffect(() => {
    if (!enabled || !ready || serialized === savedSerialized) return undefined;
    const timeout = window.setTimeout(() => void persist().catch(() => undefined), 600);
    return () => window.clearTimeout(timeout);
  }, [enabled, ready, persist, serialized, savedSerialized]);
  const hasUnsavedChanges = () =>
    enabled &&
    hydratedRef.current &&
    (latestRef.current.serialized !== savedRef.current || pendingClearRef.current !== null);
  useBlocker({
    shouldBlockFn: async () => {
      if (!hasUnsavedChanges()) return false;
      try {
        await persist();
        return hasUnsavedChanges();
      } catch {
        return true;
      }
    },
    enableBeforeUnload: hasUnsavedChanges,
  });
  const clear = useCallback(
    (nextValue: unknown) => {
      const nextPayload = toJsonObject(nextValue);
      return clearClinicalFormDraft(persistence, {
        payload: nextPayload,
        serialized: stableJsonStringify(nextPayload),
      });
    },
    [persistence],
  );
  const reload = async () => {
    setReady(false);
    hydratedRef.current = false;
    revisionRef.current = null;
    const result = await draftQuery.refetch();
    if (result.isSuccess) hydrate(result.data.draft);
    return result;
  };
  return {
    ready: !enabled || (draftQuery.isSuccess && ready),
    status: visibleStatus,
    error: draftQuery.isError
      ? "Não foi possível recuperar o rascunho criptografado deste formulário."
      : error,
    retry: () => {
      const pendingClear = pendingClearRef.current;
      if (pendingClear) return clearClinicalFormDraft(persistence, pendingClear.target);
      return hydratedRef.current ? persist() : reload();
    },
    reload,
    revisionForSave: async () => {
      await persist();
      return revisionRef.current;
    },
    persist,
    clear,
  };
}

function toJsonObject(value: unknown): Record<string, JsonValue> {
  const normalized = Schema.decodeUnknownSync(jsonValueSchema)(JSON.parse(JSON.stringify(value)));
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new Error("O rascunho do formulário precisa ser um objeto JSON.");
  }
  return normalized;
}

export function clinicalFormDraftLabel(status: DraftStatus): string {
  return {
    loading: "Recuperando rascunho criptografado...",
    saved: "Rascunho protegido no servidor criptografado",
    unsaved: "Alterações aguardando proteção...",
    saving: "Protegendo rascunho...",
    recovered: "Rascunho criptografado recuperado",
    error: "Rascunho ainda não protegido",
  }[status];
}
