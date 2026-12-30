import type { CareCourse, CarePlanView } from "@pluma/contracts/clinical/care-plan";
import type { ReturnChange, ReturnReview } from "@pluma/contracts/clinical/return-review";
import type { PendingItem } from "@pluma/contracts/clinical/workspace-ops";
import { parseClinicalEntity, type ClinicalRecord } from "@pluma/clinical-facts/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { decodeClinicalRecord } from "@pluma/projections/record";
import type { Projection } from "@pluma/vault-store";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "./context";
import { safetyChart } from "./safety-chart";
import { requireUnconflicted } from "./care-plan";

type Summary = NonNullable<ReturnChange["after"]>;
type Entry = {
  linkIdentity: string;
  recordedRow: unknown;
  id: string;
  kind: ReturnChange["kind"];
  summary: Summary;
  reason: string;
};
function courseDetails(course: CareCourse | undefined) {
  return course
    ? [
        course.purpose && "Finalidade: " + course.purpose,
        course.source.kind === "manual"
          ? "Origem: " +
            (
              {
                clinician_observation: "observação profissional",
                patient_report: "relato do paciente",
                reviewed_history: "histórico revisado",
                not_specified: "não especificada",
              } as const
            )[course.source.basis]
          : "Origem: revisão vinculada do atendimento",
        course.plan && "Plano: " + course.plan,
        course.effectiveStartDate && "Início: " + course.effectiveStartDate,
        course.effectiveEndDate && "Término: " + course.effectiveEndDate,
      ].filter((s): s is string => !!s)
    : [];
}
function rows(record: ClinicalRecord | null): Entry[] {
  if (!record || record.deleted) return [];
  if (record.kind === "patientSafety") {
    const e = parseClinicalEntity("patientSafety", record.entity);
    if (e.category !== "problem" && e.category !== "medication") return [];
    return [
      {
        id: e.id,
        recordedRow: e,
        kind: e.category,
        linkIdentity: JSON.stringify(e.course?.source ?? null),
        summary: {
          title: e.label,
          status: e.status,
          details: [
            e.details,
            ...courseDetails(e.course),
            ...(!e.course && e.onsetDate ? ["Início: " + e.onsetDate] : []),
          ].filter(Boolean),
        },
        reason: record.reason,
      },
    ];
  }
  const profile = parseClinicalEntity("patientExtended", record.entity);
  const goalNames = new Map(profile.careGoals.map((goal) => [goal.id, goal.title]));
  return [
    ...profile.careGoals.map((e) => ({
      id: e.id,
      recordedRow: e,
      kind: "goal" as const,
      linkIdentity: JSON.stringify(e.course?.source ?? null),
      summary: {
        title: e.title,
        status: e.status,
        details: [
          e.notes,
          e.targetDate && "Prazo: " + e.targetDate,
          ...courseDetails(e.course),
        ].filter((s): s is string => !!s),
      },
      reason: e.course?.reason ?? record.reason,
    })),
    ...(profile.careInterventions ?? []).map((e) => ({
      id: e.id,
      recordedRow: e,
      kind: "intervention" as const,
      linkIdentity: JSON.stringify([e.course.source, e.goalId, e.problemId]),
      summary: {
        title: e.title,
        status: e.status,
        details: [
          e.notes,
          e.goalId && "Meta vinculada: " + (goalNames.get(e.goalId) ?? "registro indisponível"),
          e.problemId && "Vinculada a um problema registrado",
          e.targetDate && "Prazo: " + e.targetDate,
          ...courseDetails(e.course),
        ].filter((s): s is string => !!s),
      },
      reason: e.course.reason,
    })),
  ];
}
function changesSince(
  context: ClinicalContext,
  record: ClinicalRecord,
  cutoff: string,
): ReturnChange[] {
  requireUnconflicted(context, record.streamId);
  if (Date.parse(record.recordedAt) < Date.parse(cutoff)) return [];
  const facts = context.vault.readStream(record.streamId);
  const chain = new Map<string, { projection: Projection; prior: string | null }>();
  let priorHead: string | null = null;
  for (const fact of facts) {
    const parent =
      fact.header.previousStreamHash === undefined ? priorHead : fact.header.previousStreamHash;
    const prior = parent === null ? null : chain.get(parent);
    if (prior === undefined) throw new AppError("Histórico clínico incompleto.", 409);
    const projection = nativeVaultReducer.reduce(prior?.projection ?? null, fact);
    chain.set(fact.contentHash, { projection, prior: parent });
    priorHead = fact.contentHash;
  }
  const changes: ReturnChange[] = [];
  let head: string | null = record.revision.head;
  while (head) {
    const node = chain.get(head);
    if (!node) throw new AppError("Versão clínica não encontrada.", 409);
    const row = decodeClinicalRecord(node.projection.value);
    head = node.prior;
    if (Date.parse(row.recordedAt) <= Date.parse(cutoff)) continue;
    const older = node.prior ? decodeClinicalRecord(chain.get(node.prior)!.projection.value) : null;
    const after = rows(row),
      before = rows(older);
    const key = (r: Entry) => r.kind + ":" + r.id;
    const from = new Map(before.map((r) => [key(r), r])),
      to = new Map(after.map((r) => [key(r), r]));
    for (const k of new Set([...from.keys(), ...to.keys()])) {
      const old = from.get(k),
        next = to.get(k),
        item = next ?? old!;
      const sameDisplay = JSON.stringify(old?.summary) === JSON.stringify(next?.summary);
      if (sameDisplay && old?.linkIdentity === next?.linkIdentity) continue;
      // A renamed goal changes its display label on linked interventions, not those interventions' clinical history.
      if (
        old &&
        next &&
        old.linkIdentity === next.linkIdentity &&
        JSON.stringify(old.recordedRow) === JSON.stringify(next.recordedRow)
      )
        continue;
      changes.push({
        kind: item.kind,
        id: item.id,
        state: old ? "updated" : "created",
        before: old?.summary ?? null,
        after: next
          ? sameDisplay
            ? {
                ...next.summary,
                details: [...next.summary.details, "Vínculo ou revisão de origem alterado"],
              }
            : next.summary
          : null,
        reason: next?.reason ?? row.reason,
        actorUserId: row.actor.id,
        recordedAt: row.recordedAt,
        sourceHead: row.revision.head,
      });
    }
  }
  return changes;
}
export function buildReturnReview(
  context: ClinicalContext,
  patientId: string,
  consultationId: string,
  carePlan: CarePlanView,
  pending: PendingItem[],
): ReturnReview {
  const current = context.require("consultation", consultationId);
  if (current.entity.patientId !== patientId || current.entity.status !== "in_progress")
    throw new AppError("Selecione um atendimento em andamento deste paciente.", 409);
  const visits = context.list("consultation", patientId);
  for (const visit of visits) requireUnconflicted(context, visit.streamId);
  const previous = visits
    .filter(
      (v) =>
        v.entityId !== consultationId &&
        v.entity.status === "completed" &&
        v.entity.completedAt &&
        v.entity.completedAt <= current.entity.startedAt,
    )
    .toSorted(
      (a, b) =>
        b.entity.completedAt!.localeCompare(a.entity.completedAt!) ||
        a.entityId.localeCompare(b.entityId),
    )[0];
  const cutoff = previous?.entity.completedAt;
  const safety = safetyChart(context, patientId);
  if (carePlan.conflicted || safety.reviews.some((r) => r.conflicted))
    throw new AppError(
      "Resolva a divergência no plano ou nos itens de segurança para comparar o retorno.",
      409,
    );
  const records: ClinicalRecord[] = context.list("patientSafety", patientId);
  const profile = context.find("patientExtended", patientId);
  if (profile) records.push(profile);
  return {
    patientId,
    consultationId,
    consultationSourceHead: current.revision.head,
    previous:
      previous && cutoff
        ? {
            consultationId: previous.entity.id,
            sourceHead: previous.revision.head,
            completedAt: cutoff,
            plan: previous.entity.plan,
          }
        : null,
    safety,
    carePlan,
    pending,
    changes: cutoff
      ? records
          .flatMap((r) => changesSince(context, r, cutoff))
          .toSorted((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id))
      : [],
  };
}
