import type {
  CareCourse,
  CareCourseInput,
  CarePlanCommand,
  CarePlanView,
} from "@pluma/contracts/clinical/care-plan";
import type { PatientExtendedProfile } from "@pluma/contracts/clinical/workspace-ops";
import { clinicDate } from "@pluma/clinical-domain/clinic-calendar";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";

export function requireUnconflicted(context: ClinicalContext, streamId: string) {
  if (context.vault.readStreamConflict(streamId))
    throw new AppError(
      "Há versões divergentes deste registro. Resolva o conflito antes de continuar.",
      409,
    );
}

export function confirmedCourse(
  context: ClinicalContext,
  patientId: string,
  course: CareCourseInput,
  status: string,
  reason: string,
  now: string,
): CareCourse {
  const { effectiveStartDate: start, effectiveEndDate: end, source } = course;
  if (start && end && end < start) throw new AppError("O término não pode anteceder o início.");
  if ((start && start > clinicDate(now)) || (end && end > clinicDate(now)))
    throw new AppError(
      "Uma data efetiva não pode estar no futuro. Use o prazo para datas planejadas.",
    );
  if (end && ["active", "planned", "in_progress"].includes(status))
    throw new AppError("Um item ativo ou planejado não pode ter data efetiva de término.");
  if (source.kind === "encounter") {
    const encounter = context.require("consultation", source.consultationId);
    if (encounter.entity.patientId !== patientId)
      throw new AppError("A origem não pertence ao paciente.", 409);
    requireUnconflicted(context, encounter.streamId);
    context.expected(encounter.revision.head, source.sourceHead);
  }
  return { ...course, confirmedBy: context.actor.id, confirmedAt: now, reason };
}
export function carePlanView(
  profile: PatientExtendedProfile,
  head: string | null,
  conflicted: boolean,
): CarePlanView {
  return {
    patientId: profile.patientId,
    profileUpdatedAt: profile.updatedAt,
    profileHead: head,
    conflicted,
    goals: conflicted ? [] : profile.careGoals,
    interventions: conflicted ? [] : (profile.careInterventions ?? []),
  };
}
export function updateCarePlan(
  context: ClinicalContext,
  profile: PatientExtendedProfile,
  command: CarePlanCommand,
) {
  const patientId = profile.patientId;
  const intent = { operation: "reviewCarePlan", patientId, ...command };
  const replay = context.replay("patientExtended", command.requestId, intent);
  if (replay)
    return carePlanView(
      replay.entity,
      context.vault.readRequest(command.requestId)!.fact.contentHash,
      false,
    );
  const record = context.find("patientExtended", patientId);
  if (record) requireUnconflicted(context, record.streamId);
  context.expected(record?.revision.head ?? null, command.expectedProfileHead);
  context.expected(profile.updatedAt, command.expectedProfileUpdatedAt);
  const now = context.now(profile.updatedAt);
  const goals = new Map(profile.careGoals.map((row) => [row.id, row]));
  const interventions = new Map((profile.careInterventions ?? []).map((row) => [row.id, row]));
  const ids = [...profile.careGoals, ...(profile.careInterventions ?? [])].map((item) => item.id);
  if (new Set(ids).size !== ids.length)
    throw new AppError(
      "Este perfil possui identificadores clínicos duplicados. O histórico foi preservado; a edição está bloqueada até a revisão.",
      409,
    );
  const seen = new Set<string>();
  for (const change of command.changes) {
    const { kind, item, operation, reason } = change;
    const exists = kind === "goal" ? goals.has(item.id) : interventions.has(item.id);
    if (
      seen.has(item.id) ||
      exists !== (operation === "update") ||
      (kind === "goal" ? interventions : goals).has(item.id)
    )
      throw new AppError("Identidade do item incompatível com a alteração confirmada.", 409);
    seen.add(item.id);
    const course = confirmedCourse(context, patientId, item.course, item.status, reason, now);
    if (change.kind === "goal") goals.set(change.item.id, { ...change.item, course });
    else {
      if (change.item.problemId) {
        const problem = context.require("patientSafety", change.item.problemId);
        if (problem.entity.category !== "problem" || problem.entity.patientId !== patientId)
          throw new AppError("O problema vinculado não pertence a este plano.", 409);
        requireUnconflicted(context, problem.streamId);
      }
      interventions.set(change.item.id, { ...change.item, course });
    }
  }
  for (const intervention of interventions.values()) {
    if (intervention.goalId && !goals.has(intervention.goalId))
      throw new AppError("A meta vinculada não pertence a este plano.", 409);
  }
  const saved = context.save(
    "patientExtended",
    patientId,
    {
      ...profile,
      updatedAt: now,
      careGoals: [...goals.values()],
      careInterventions: [...interventions.values()],
    },
    intent,
    { requestId: command.requestId, reason: "Plano longitudinal confirmado" },
  );
  return carePlanView(saved, context.require("patientExtended", patientId).revision.head, false);
}
