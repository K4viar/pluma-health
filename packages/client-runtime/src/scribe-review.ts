import { TransportError } from "@pluma/contracts/errors";
import { scribeInsertionAllowed } from "@pluma/contracts/ai/scribe-decision";
import type { EncounterTranscript } from "@pluma/contracts/realtime/encounter-api";
import type {
  ScribeClaim,
  ScribeClaimEvidence,
  ScribeDraftProposal,
} from "@pluma/contracts/ai/scribe";
import type {
  ScribeDecisionInput,
  ScribeDecisionList,
  ScribeDecisionReceipt,
  ScribeDecisionResult,
} from "@pluma/contracts/ai/scribe-decision";

export type DecisionResult = typeof ScribeDecisionResult.Type;
export type ScribeDecision = ScribeDecisionInput["decisions"][number];
export type ReviewDestination = {
  /** The current editor, clinical access and note content must still match after network I/O. */
  current: () => boolean;
  insert: (result: DecisionResult) => boolean;
};
export function claimCanInsert(draft: ScribeDraftProposal, claim: ScribeClaim) {
  return scribeInsertionAllowed(draft, claim);
}

export function claimSupportLabel(claim: ScribeClaim) {
  if (claim.status === "documented") return "Já consta no prontuário. Não será copiado.";
  if (claim.status === "supported")
    return claim.basis === "literal"
      ? "Trecho literal da fonte"
      : "Paráfrase sustentada pela fonte";
  return (
    {
      no_citation: "Sem fonte citada",
      insufficient_support: "O trecho não sustenta a afirmação",
      acoustic_uncertainty: "Áudio incerto",
      manual_precedence: "Prevalece o texto manual",
      unverified_field: "Campo sem confirmação",
      transcript_fallback: "Transcrição sem verificação semântica",
      input_limit: "Fonte incompleta",
    }[claim.reason] + ". Não inserir."
  );
}
export function claimEvidenceLabel(ref: ScribeClaimEvidence) {
  const kind = {
    manual_note: "Nota manual",
    structured_chart: "Prontuário estruturado",
    audio_transcript: "Transcrição",
    lab_result: "Resultado de exame",
    vital_sign: "Sinal vital",
    clinician_input: "Entrada do profissional",
  }[ref.sourceKind];
  const speaker =
    ref.sourceKind === "audio_transcript"
      ? {
          clinician: "profissional",
          patient: "paciente",
          companion: "acompanhante",
          other: "outro",
          unknown: "não identificado",
        }[ref.speaker ?? "unknown"]
      : undefined;
  const seconds = ref.timestampMs === undefined ? undefined : Math.floor(ref.timestampMs / 1000);
  const time =
    seconds === undefined
      ? ref.observedAt
      : Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  return [kind, speaker && "Falante: " + speaker, time, ref.page && "p. " + ref.page]
    .filter(Boolean)
    .join(" · ");
}
export function scribeReceiptLabel(receipt: ScribeDecisionReceipt) {
  if (receipt.status === "recorded" && receipt.recordedRevision)
    return "Texto confirmado na evolução gravada.";
  if (receipt.status === "reviewed_only")
    return "Decisão registrada. Nenhum texto autorizado para inserção.";
  return "Decisão registrada. Gravação do conteúdo na evolução não confirmada.";
}

/** Show only durable facts belonging to this chart and encounter; a generated draft is not a saved note. */
export function scribeReviewHistory(
  history: typeof ScribeDecisionList.Type,
  patientId: string,
  consultationId: string,
) {
  const scoped = (r: { patientId: string; consultationId: string }) =>
    r.patientId === patientId && r.consultationId === consultationId;
  const decisions = history.receipts.filter(scoped);
  const decided = new Set(decisions.map((r) => r.proposalId));
  return [
    ...decisions.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      generation: r.generation,
      configuredModel: r.configuredModel,
      decision: {
        status: scribeReceiptLabel(r),
        accepted: r.items.filter((i) => i.action === "accept").length,
        edited: r.items.filter((i) => i.action === "edit").length,
        rejected: r.items.filter((i) => i.action === "reject").length,
        recordedAt: r.recordedRevision?.recordedAt,
      },
    })),
    ...history.generations
      .filter((g) => scoped(g) && !decided.has(g.id))
      .map((g) => ({
        id: g.id,
        createdAt: g.createdAt,
        generation: g.generation,
        configuredModel: g.configuredModel,
        decision: null,
      })),
  ].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}
export function generationLabel(row: ReturnType<typeof scribeReviewHistory>[number]) {
  return row.generation === "sources"
    ? "Organizado a partir das fontes, sem modelo"
    : row.configuredModel
      ? "Modelo configurado: " + row.configuredModel
      : "Modelo não identificado";
}
export function decisionCounts(
  row: NonNullable<ReturnType<typeof scribeReviewHistory>[number]["decision"]>,
) {
  return `Aceitas: ${row.accepted} · Editadas: ${row.edited} · Rejeitadas: ${row.rejected}`;
}

export const scribeSourceChangedMessage =
  "Os falantes ou a transcrição foram alterados após a geração desta proposta. Nenhum texto inserido; gere uma nova proposta.";

export function transcriptSpeakerStamp(
  turns: readonly {
    readonly turnId: string;
    readonly speaker: EncounterTranscript["speaker"];
    readonly diarizationReconciled: boolean;
    readonly text: string;
  }[],
): string {
  return turns
    .map((t) => `${t.turnId}:${t.speaker}:${t.diarizationReconciled ? 1 : 0}:${t.text}`)
    .toSorted()
    .join("\n");
}

export function scribeClaimsMatchTranscripts(
  draft: ScribeDraftProposal,
  turns: readonly { readonly turnId: string; readonly speaker: EncounterTranscript["speaker"] }[],
): boolean {
  const byId = new Map(turns.map((turn) => [turn.turnId, turn]));
  for (const claim of draft.grounding?.claims ?? []) {
    for (const ref of claim.evidence) {
      if (ref.sourceKind !== "audio_transcript" || ref.speaker === undefined) continue;
      const turn = byId.get(ref.sourceId);
      if (!turn || turn.speaker !== ref.speaker) return false;
    }
  }
  return true;
}

export function withheldScribeReceiptIds(
  submitted: readonly string[],
  recorded: readonly string[] | undefined,
): string[] {
  if (!submitted.length || recorded === undefined) return [];
  const kept = new Set(recorded);
  return [...new Set(submitted)].filter((id) => !kept.has(id));
}

export function withheldScribeReceiptsNotice(count: number): string {
  return count === 1
    ? "Atendimento salvo, mas 1 revisão do Scribe permaneceu sem confirmação de gravação (somente rascunho) porque o texto ou as fontes foram alterados."
    : `Atendimento salvo, mas ${count} revisões do Scribe permaneceram sem confirmação de gravação (somente rascunho) porque o texto ou as fontes foram alterados.`;
}

type ReviewState =
  | { kind: "choose"; choices: readonly ScribeDecision[] }
  | { kind: "stale"; message: string }
  | { kind: "sending" | "retry"; command: ScribeDecisionInput; message: string }
  | { kind: "receipt"; receipt: ScribeDecisionReceipt; message: string };

export function createScribeClaimReview(draft: ScribeDraftProposal) {
  let state: ReviewState = { kind: "choose", choices: [] };
  let lease = 0;
  const listeners = new Set<() => void>();
  const set = (next: ReviewState) => {
    state = next;
    for (const fn of listeners) fn();
  };
  const claims = new Map(draft.grounding?.claims.map((c) => [c.id, c]));
  return {
    getSnapshot: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    cancel() {
      lease++;
    },
    choose(id: string, decision: ScribeDecision | undefined) {
      const claim = claims.get(id);
      if (
        !claim ||
        state.kind !== "choose" ||
        (decision &&
          (id !== decision.claimId ||
            (decision.action !== "reject" && !claimCanInsert(draft, claim))))
      )
        return;
      set({
        kind: "choose",
        choices: [
          ...state.choices.filter((c) => c.claimId !== id),
          ...(decision ? [decision] : []),
        ],
      });
    },
    async submit(options: {
      newId: () => string;
      destination: ReviewDestination;
      authorize: () => Promise<boolean>;
      decide: (command: ScribeDecisionInput) => Promise<DecisionResult>;
    }) {
      if (!draft.grounding || (state.kind !== "choose" && state.kind !== "retry")) return;
      const prepared = state.kind === "retry" ? state.command : undefined;
      const choices = state.kind === "choose" ? state.choices : [];
      const [first, ...others] = choices;
      if (
        !prepared &&
        (!first ||
          choices.some(
            (c) =>
              c.action === "edit" &&
              (!c.text.trim() || c.text.trim() === claims.get(c.claimId)?.text.trim()),
          ))
      )
        return;
      const command: ScribeDecisionInput = prepared ?? {
        requestId: options.newId(),
        proposalId: draft.proposalId,
        decisions: [first!, ...others],
      };
      const active = lease;
      const live = () => active === lease && options.destination.current();
      set({ kind: "sending", command, message: "Confirmando no prontuário…" });
      let result: DecisionResult;
      try {
        if (!live() || !(await options.authorize()) || !live())
          throw new Error("O atendimento mudou. Confira a consulta antes de continuar.");
        result = await options.decide(command);
      } catch (error) {
        if (active !== lease) return;
        if (error instanceof TransportError && error.status === 409) {
          set({
            kind: "stale",
            message:
              error.message === scribeSourceChangedMessage
                ? error.message
                : "A proposta mudou ou já foi revisada. Consulte o histórico. Para revisar as fontes atuais, gere um novo rascunho clínico.",
          });
        } else
          set({
            kind: "retry",
            command,
            message:
              error instanceof Error ? error.message : "Não foi possível confirmar a decisão.",
          });
        return;
      }
      if (active !== lease) return;
      const { receipt } = result;
      const expected = command.decisions.filter((item) => item.action !== "reject");
      const scoped =
        receipt.patientId === draft.patientId &&
        receipt.consultationId === draft.encounterId &&
        receipt.proposalId === draft.proposalId;
      if (!scoped || !live()) {
        set({
          kind: "retry",
          command,
          message: "O contexto mudou. Nenhum texto inserido. Confira o histórico da decisão.",
        });
        return;
      }
      const matches =
        expected.length === result.insertions.length &&
        expected.every((d) => {
          const claim = claims.get(d.claimId);
          const exact = result.insertions.filter((i) => i.claimId === d.claimId);
          return (
            claim &&
            claimCanInsert(draft, claim) &&
            exact.length === 1 &&
            exact[0]?.section === claim.section &&
            exact[0].text === (d.action === "edit" ? d.text.trim() : claim.text)
          );
        });
      let message = result.replayed
        ? "Decisão anterior recuperada. O texto não foi reaplicado."
        : expected.length && result.insertions.length === 0
          ? "O texto já consta na evolução atual ou não foi autorizado para inserção. Nenhuma duplicação foi realizada."
          : "Nenhum texto inserido.";
      if (!result.replayed && expected.length && matches) {
        let denialReason: string | undefined;
        const allowed = await options.authorize().catch((error: unknown) => {
          if (error instanceof Error && error.message) denialReason = error.message;
          return false;
        });
        if (active !== lease) return;
        if (allowed && live() && options.destination.insert(result))
          message = "Texto inserido no rascunho desta consulta.";
        else
          message =
            denialReason ?? "A nota ou o acesso mudou. Nenhum texto inserido; revise a evolução.";
      }
      set({ kind: "receipt", receipt, message });
    },
  };
}

export {
  collectPendingScribeReceiptIds,
  finishNoteReceipts,
  insertScribeDecision,
  noteReceiptIds,
  scribeNoteVersion,
  syncedReceiptIds,
} from "./scribe-note";
