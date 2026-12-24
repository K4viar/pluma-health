import type { ClinicalFormDraftType } from "@pluma/contracts/consultation";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { stableJsonStringify } from "@pluma/shared/json";
import { Schema } from "effect";
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Action, Message } from "../../ui";
import type { PatientPanelProps } from "./types";

const payloadSchema = Schema.Record(Schema.String, jsonValueSchema);
const unavailable = () => null;
const noSubscribe = () => () => {};
export function usePrivateForm<A>(
  props: PatientPanelProps,
  formType: ClinicalFormDraftType,
  schema: Schema.Decoder<A>,
) {
  const { hub, encounterContext, user, patient, canWrite, assertEncounterCurrent } = props;
  const consultationId = encounterContext?.kind === "active" ? encounterContext.encounter.id : null;
  const epoch = encounterContext?.patientId === patient.id ? encounterContext.accessEpoch : null;
  const handle = useMemo(
    () =>
      canWrite && epoch != null && epoch === hub.http.accessEpoch()
        ? hub.formDrafts.form({
            patientId: patient.id,
            consultationId,
            formType,
            authorUserId: user.id,
            accessEpoch: epoch,
          })
        : null,
    [canWrite, epoch, hub, patient.id, consultationId, formType, user.id],
  );
  const state = useSyncExternalStore(
    handle?.subscribe ?? noSubscribe,
    handle?.snapshot ?? unavailable,
  );
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!handle) return undefined;
    let live = true;
    const current = () => {
      if (!live) return false;
      if (!assertEncounterCurrent) return true;
      try {
        assertEncounterCurrent();
        return true;
      } catch {
        return false;
      }
    };
    void handle.synchronize(false, current).catch(() => undefined);
    const unsubscribe = hub.observeChanges((event) => {
      if (
        consultationId &&
        event.type === "record.changed" &&
        event.entityId === consultationId &&
        event.draft?.kind === "clinicalFormDraft" &&
        event.draft.formType === formType &&
        event.draft.authorUserId === user.id
      )
        void handle.synchronize(false, current).catch(() => undefined);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [handle, hub, consultationId, formType, user.id, assertEncounterCurrent]);
  const decoded = state?.payload ? Schema.decodeUnknownOption(schema)(state.payload) : null;
  const incompatible = decoded?._tag === "None";
  const assertCurrent = () => {
    assertEncounterCurrent?.();
    if (!mounted.current || !handle || epoch !== hub.http.accessEpoch())
      throw new Error("O contexto do formulário mudou.");
    return handle;
  };
  const token = stableJsonStringify(state?.payload ?? null);
  const confirmed = async (reviewedToken: string = token) => {
    const entry = assertCurrent();
    if (
      incompatible ||
      !state?.payload ||
      stableJsonStringify(entry.snapshot().payload) !== reviewedToken
    )
      throw new Error("Revise a versão atual do formulário.");
    const expectedRevision = await entry.flush();
    assertCurrent();
    if (stableJsonStringify(entry.snapshot().payload) !== reviewedToken)
      throw new Error("Revise a versão atual do formulário.");
    return expectedRevision;
  };
  return {
    value: decoded?._tag === "Some" ? decoded.value : null,
    ready:
      !!handle &&
      !!state &&
      !incompatible &&
      (state.phase === "ready" || state.phase === "pending" || state.phase === "saving"),
    edit: (value: A) => assertCurrent().edit(Schema.decodeUnknownSync(payloadSchema)(value)),
    token,
    confirmed,
    clear: () => assertCurrent().discard(state?.payload ?? null),
    consumed: () => assertCurrent().consumed(state?.payload ?? null),
    assertCurrent,
    notice:
      handle && state ? (
        <>
          {incompatible ? (
            <Message error>
              Este rascunho tem um formato não reconhecido. Não foi alterado; revise-o no cliente
              que o criou.
            </Message>
          ) : null}
          {state.phase === "loading" ? (
            <Message activity="load">Recuperando rascunho privado…</Message>
          ) : null}
          {!consultationId && state.payload ? (
            <Message>
              Fora de atendimento: rascunho temporário apenas nesta sessão. Sair ou desconectar
              apaga a cópia não emitida.
            </Message>
          ) : null}
          {consultationId && (state.phase === "pending" || state.phase === "saving") ? (
            <Message>
              Alterações pendentes de confirmação no cofre. Bloquear, sair ou perder a conexão apaga
              a cópia temporária.
            </Message>
          ) : null}
          {consultationId && state.payload && state.phase === "ready" ? (
            <Message muted>Rascunho privado confirmado no cofre.</Message>
          ) : null}
          {state.error ? <Message error>{state.error}</Message> : null}
          {state.phase === "error" || state.phase === "conflict" ? (
            <>
              <Action
                secondary
                label="Verificar versão e tentar novamente"
                onPress={() => {
                  void handle.synchronize().catch(() => undefined);
                }}
              />
              {state.phase === "conflict" ? (
                <Action
                  secondary
                  label="Descartar edição local e carregar versão do cofre"
                  onPress={() => {
                    void handle.synchronize(true).catch(() => undefined);
                  }}
                />
              ) : null}
            </>
          ) : null}
        </>
      ) : null,
  };
}

export function InterruptedPrivateDraftNotice({ props }: { props: PatientPanelProps }) {
  const { hub, user, patient, encounterContext } = props;
  const interrupted = useSyncExternalStore(
    hub.formDrafts.subscribe,
    () =>
      !!encounterContext &&
      hub.formDrafts.hasUnconfirmedOutside({
        accessEpoch: encounterContext.accessEpoch,
        patientId: patient.id,
        authorUserId: user.id,
        consultationId: encounterContext.kind === "active" ? encounterContext.encounter.id : null,
      }),
    () => false,
  );
  if (!interrupted) return null;
  return (
    <Message error>
      Há edição temporária de outro contexto deste prontuário sem confirmação do cofre. Confira seus
      rascunhos confirmados. Sair ou desconectar apaga a cópia temporária.
    </Message>
  );
}
