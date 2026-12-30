import { useToast } from "@pluma/ui";
import { type ClinicalFormTarget, useChartCommitGuard } from "./chart-commit-guard";
import { useConfirmDialog } from "../../components/confirm-dialog";
import { clientRuntime } from "../../connection/runtime";
import type { EditorScope } from "@pluma/contracts/clinical/document-review";
import type { ClinicalFormDraftType } from "@pluma/contracts/consultation";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import { Schema } from "effect";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState, useLayoutEffect, useMemo } from "react";
import {
  deleteClinicalFormDraft,
  getClinicalFormDraft,
  type listConsultations,
  queryKeys,
  saveClinicalFormDraft,
} from "../../lib/api";
import { getAccessEpoch } from "../../lib/access-scope";
import { webPendingWrites } from "../../lib/pending-writes";
import { stableJsonStringify } from "@pluma/shared/json";

import {
  clearClinicalFormDraft,
  persistClinicalFormDraft,
  type ClinicalFormPersistence,
  type DraftStatus,
  type PendingDraftClear,
} from "./clinical-form-persistence";

function draftContextError(
  verify: ReturnType<typeof useChartCommitGuard>,
  draft: Awaited<ReturnType<typeof getClinicalFormDraft>>["draft"],
  formType: ClinicalFormDraftType,
): string | null {
  if (draft && draft.formType !== formType) return "O rascunho pertence a outro formulário.";
  try {
    verify(draft ?? undefined);
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : "Confira o contexto do rascunho.";
  }
}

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
  const assertCurrent = useChartCommitGuard();
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const guard = useCallback(
    (target?: ClinicalFormTarget) => {
      if (!live.current) throw new Error("O formulário foi fechado.");
      assertCurrent(target);
    },
    [assertCurrent],
  );
  const enabled = Boolean(consultationId);
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<DraftStatus>(enabled ? "loading" : "saved");
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(!enabled);
  const [savedSerialized, setSavedSerialized] = useState("");
  const payload = toJsonObject(value);
  const serialized = stableJsonStringify(payload);
  const [outsideBaseline, setOutsideBaseline] = useState(serialized);
  const outsideBaselineRef = useRef(outsideBaseline);
  const approvedDiscardRef = useRef<string | null>(null);
  const { toast } = useToast();
  const scopeEpoch = getAccessEpoch();
  const { confirm, dialog: discardDialog } = useConfirmDialog();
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
    outsideBaselineRef.current = outsideBaseline;
  }, [payload, serialized, onRestore, outsideBaseline]);
  useEffect(
    () => () => {
      if (scopeEpoch === null || scopeEpoch !== getAccessEpoch()) return;
      const unconfirmed = enabled
        ? hydratedRef.current &&
          (latestRef.current.serialized !== savedRef.current ||
            pendingRef.current !== null ||
            pendingClearRef.current !== null)
        : latestRef.current.serialized !== outsideBaselineRef.current &&
          latestRef.current.serialized !== approvedDiscardRef.current;
      if (unconfirmed)
        toast({
          title: "Edição interrompida sem confirmação",
          description: enabled
            ? "A versão mais recente pode não estar no cofre. Confira seus rascunhos confirmados antes de registrar novamente."
            : "A edição fora de atendimento não teve confirmação. Confira antes de registrar novamente.",
          tone: "warning",
          action: { label: "Entendi", onClick: () => undefined },
        });
    },
    [enabled, scopeEpoch, toast],
  );
  const draftQuery = useQuery({
    queryKey: queryKeys.clinicalFormDraft(consultationId ?? "none", formType),
    queryFn: () => getClinicalFormDraft(consultationId ?? "", formType),
    enabled,
  });
  const hydrate = useCallback(
    (draft: Awaited<ReturnType<typeof getClinicalFormDraft>>["draft"]) => {
      const contextError = draftContextError(guard, draft, formType);
      if (contextError) {
        setReady(false);
        setStatus("error");
        setError(contextError);
        return;
      }
      if (draft) {
        try {
          onRestoreRef.current(draft.payload);
        } catch (cause) {
          hydratedRef.current = false;
          setReady(false);
          setStatus("error");
          setError(
            cause instanceof Error ? cause.message : "Não foi possível interpretar o rascunho.",
          );
          return;
        }
      }
      revisionRef.current = draft?.revision ?? null;
      savedRef.current = draft ? stableJsonStringify(draft.payload) : latestRef.current.serialized;
      setSavedSerialized(savedRef.current);
      hydratedRef.current = true;
      setReady(true);
      setStatus(draft ? "recovered" : "saved");
      setError(null);
    },
    [guard, formType],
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
      saveDraft: async (...args) => {
        guard();
        const result = await webPendingWrites.trackInFlight(
          saveClinicalFormDraft(...args).catch((cause: unknown) => {
            if (cause && typeof cause === "object" && "status" in cause && cause.status === 0) {
              webPendingWrites.markInterrupted(
                1,
                clientRuntime.authorization.getAccessScope().identity,
              );
            }
            throw cause;
          }),
        );
        const mismatch = draftContextError(guard, result.draft, formType);
        if (mismatch) throw new Error(mismatch);
        return result;
      },
      deleteDraft: async (...args) => {
        guard();
        const result = await webPendingWrites.trackInFlight(
          deleteClinicalFormDraft(...args).catch((cause: unknown) => {
            if (cause && typeof cause === "object" && "status" in cause && cause.status === 0) {
              webPendingWrites.markInterrupted(
                1,
                clientRuntime.authorization.getAccessScope().identity,
              );
            }
            throw cause;
          }),
        );
        guard();
        return result;
      },
      cacheDraft: (draft) => {
        if (getAccessEpoch() !== key[1]) return;
        void queryClient.cancelQueries({ queryKey: key, exact: true });
        queryClient.setQueryData(key, { draft });
      },
    };
  }, [consultationId, enabled, formType, guard, queryClient]);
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
    (latestRef.current.serialized !== savedRef.current ||
      pendingRef.current !== null ||
      pendingClearRef.current !== null);
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      if (next.pathname === "/login" || clientRuntime.authorization.getAccessScope().blocked)
        return false;
      if (
        current.pathname === next.pathname &&
        JSON.stringify(current.search) === JSON.stringify(next.search)
      )
        return false;
      if (!enabled && latestRef.current.serialized !== outsideBaseline) {
        const reviewed = latestRef.current.serialized;
        const discard = await confirm({
          title: "Descartar edição fora de atendimento?",
          description:
            "Este formulário ainda não foi emitido nem salvo no cofre. Sair descarta o que você digitou.",
          confirmLabel: "Descartar e sair",
          cancelLabel: "Continuar editando",
          tone: "danger",
        });
        if (discard && reviewed === latestRef.current.serialized) {
          approvedDiscardRef.current = reviewed;
          return false;
        }
        return true;
      }
      if (!hasUnsavedChanges()) return false;
      try {
        await persist();
        return hasUnsavedChanges();
      } catch {
        return true;
      }
    },
    enableBeforeUnload: () =>
      hasUnsavedChanges() || (!enabled && latestRef.current.serialized !== outsideBaseline),
  });
  const clear = useCallback(
    (nextValue: unknown) => {
      const nextPayload = toJsonObject(nextValue);
      guard();
      if (!enabled) {
        approvedDiscardRef.current = latestRef.current.serialized;
        setOutsideBaseline(stableJsonStringify(nextPayload));
      }
      return clearClinicalFormDraft(persistence, {
        payload: nextPayload,
        serialized: stableJsonStringify(nextPayload),
      });
    },
    [enabled, guard, persistence],
  );
  const reload = async () => {
    setReady(false);
    hydratedRef.current = false;
    revisionRef.current = null;
    const result = await draftQuery.refetch();
    if (result.isSuccess) hydrate(result.data.draft);
    return result;
  };
  const assertVersion = (target: ClinicalFormTarget, reviewedToken: string) => {
    guard(target);
    if ((enabled && !hydratedRef.current) || latestRef.current.serialized !== reviewedToken)
      throw new Error("O formulário mudou. Confira os dados novamente.");
  };
  const currentReviewScope = (target: {
    patientId: string;
    consultationId: string | null;
  }): EditorScope => {
    if (target.consultationId === null) return { kind: "outside", ...target, consultationId: null };
    const cached = queryClient.getQueryState<Awaited<ReturnType<typeof listConsultations>>>(
      queryKeys.consultations(target.patientId),
    );
    const encounter =
      cached?.status === "success" && !cached.isInvalidated
        ? cached.data?.consultations.find(
            (item) =>
              item.id === target.consultationId &&
              item.patientId === target.patientId &&
              item.status === "in_progress",
          )
        : undefined;
    if (!encounter) throw new Error("O atendimento atual não foi confirmado.");
    return {
      kind: "active",
      patientId: target.patientId,
      consultationId: encounter.id,
      expectedEncounterUpdatedAt: encounter.updatedAt,
      expectedDraftRevision: revisionRef.current,
    };
  };
  const assertPreparedReview = (
    target: { patientId: string; consultationId: string | null },
    reviewedToken: string,
    scope: EditorScope,
  ) => {
    assertVersion(target, reviewedToken);
    if (
      (enabled && savedRef.current !== reviewedToken) ||
      stableJsonStringify(currentReviewScope(target)) !== stableJsonStringify(scope)
    )
      throw new Error("O contexto ou a revisão do rascunho mudou. Revise novamente.");
  };
  const scopeForReview = async (
    target: { patientId: string; consultationId: string | null },
    reviewedToken: string,
  ): Promise<EditorScope> => {
    assertVersion(target, reviewedToken);
    await persist();
    assertVersion(target, reviewedToken);
    if (enabled && savedRef.current !== reviewedToken)
      throw new Error("O rascunho não foi confirmado.");
    return currentReviewScope(target);
  };
  const consumeReviewed = (
    nextValue: unknown,
    reviewedToken: string,
    expectedRevision: string | null,
  ) => {
    guard();
    if (
      latestRef.current.serialized !== reviewedToken ||
      revisionRef.current !== expectedRevision ||
      pendingRef.current !== null ||
      pendingClearRef.current !== null
    )
      return false;
    const nextPayload = toJsonObject(nextValue);
    const nextSerialized = stableJsonStringify(nextPayload);
    ++generationRef.current;
    revisionRef.current = null;
    latestRef.current = { payload: nextPayload, serialized: nextSerialized };
    savedRef.current = nextSerialized;
    setSavedSerialized(nextSerialized);
    setStatus("saved");
    setError(null);
    if (enabled) persistence.cacheDraft(null);
    else {
      approvedDiscardRef.current = reviewedToken;
      setOutsideBaseline(nextSerialized);
    }
    return true;
  };
  return {
    token: serialized,
    assertVersion,
    assertPreparedReview,
    scopeForReview,
    consumeReviewed,
    discardDialog,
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
    assertCurrent: guard,
    revisionForSave: async (target: ClinicalFormTarget) => {
      guard(target);
      if (enabled && !hydratedRef.current)
        throw new Error("Aguarde a recuperação do rascunho antes de registrar.");
      const reviewed = latestRef.current.serialized;
      await persist();
      guard(target);
      if (latestRef.current.serialized !== reviewed || (enabled && savedRef.current !== reviewed))
        throw new Error("O formulário mudou durante a gravação. Confira os dados novamente.");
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
