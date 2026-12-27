import { expect, test } from "bun:test";
import { auditTypeLabel } from "../src/audit-labels";

test("known audit event types use pt-BR labels, never the raw internal name", () => {
  expect(auditTypeLabel("ExamOrderItemStarted.v1")).toBe("Acompanhamento de exame iniciado");
  expect(auditTypeLabel("ExamOrderItemUpdated.v1")).toBe("Acompanhamento de exame atualizado");
  expect(auditTypeLabel("ScribeGenerated.v1")).toBe("Proposta do Scribe gerada");
  expect(auditTypeLabel("ScribeDecisionReviewed.v1")).toBe(
    "Revisão do Scribe confirmada no rascunho",
  );
  expect(auditTypeLabel("ScribeDecisionRecorded.v1")).toBe(
    "Conteúdo revisado do Scribe gravado no prontuário",
  );
  expect(auditTypeLabel("JobFailed.v1")).toBe("Falha na tarefa");
  expect(auditTypeLabel("VaultUnlocked.v2")).toBe("Cofre desbloqueado");
});

test("unknown audit event types fall back to readable words without the version suffix", () => {
  expect(auditTypeLabel("FutureClinicalThingHappened.v3")).toBe("Future clinical thing happened");
  expect(auditTypeLabel("some.newEvent")).toBe("Some new event");
  expect(auditTypeLabel("")).toBe("Evento registrado");
});
