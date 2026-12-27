import type { OverviewFollowUp } from "@pluma/contracts/ai/assistant";
import { examOrderStatusLabels } from "@pluma/contracts/clinical/exam-order-tracking";
import type { NativeClinicalRepository } from "../services/native-clinical";
import { examTrackingItems } from "./exam-order-tracking";

const goalStatus = {
  active: "Meta ativa",
  paused: "Meta pausada",
  achieved: "Meta alcançada",
  cancelled: "Meta cancelada",
};
const interventionStatus = {
  planned: "Intervenção planejada",
  in_progress: "Intervenção em andamento",
  completed: "Intervenção concluída",
  paused: "Intervenção pausada",
  cancelled: "Intervenção cancelada",
};

/** A status fact can be displayed without being an eligible next step. The model does not set either status. */
export function overviewFollowUps(repo: NativeClinicalRepository, patientId: string) {
  const items: OverviewFollowUp[] = [],
    facts: OverviewFollowUp[] = [];
  let omitted = 0;
  const take = <T>(rows: readonly T[], limit: number) => {
    omitted += Math.max(0, rows.length - limit);
    return rows.slice(0, limit);
  };
  const add = (item: OverviewFollowUp, eligible: boolean) => {
    facts.push(item);
    if (eligible) items.push(item);
  };
  for (const order of take(
    examTrackingItems(repo.context, patientId).toSorted(
      (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
    ),
    12,
  )) {
    // A superseded issue or a disputed source cannot establish which request to follow.
    if (order.priorIssue || order.conflict || order.trackingStatus === "needs_review") {
      omitted++;
      continue;
    }
    add(
      {
        kind: "exam",
        title: order.label,
        status: examOrderStatusLabels[order.trackingStatus],
        due: order.dueAt,
        origin: {
          kind: "examOrderItem",
          sourceId: order.id,
          sourceHead: order.sourceHead,
          field: "trackingStatus",
        },
        order: {
          id: order.orderId,
          issuedHead: order.issuedSourceHead,
          occurrence: order.occurrence,
          evidence: order.evidence,
        },
      },
      order.open && !order.cancellation,
    );
  }
  const plan = repo.workspaceOps.carePlan(patientId);
  if (plan.conflicted) return { items, facts, omitted: omitted + 1 };
  if (plan.profileHead) {
    for (const row of take(plan.goals, 6)) {
      add(
        {
          kind: "goal",
          title: row.title,
          status: goalStatus[row.status],
          due: row.targetDate,
          origin: {
            kind: "patientExtended",
            sourceId: patientId,
            sourceHead: plan.profileHead,
            field: "careGoals",
            rowId: row.id,
          },
        },
        row.status === "active" && !!row.course,
      );
    }
    for (const row of take(plan.interventions, 6)) {
      add(
        {
          kind: "intervention",
          title: row.title,
          status: interventionStatus[row.status],
          due: row.targetDate,
          origin: {
            kind: "patientExtended",
            sourceId: patientId,
            sourceHead: plan.profileHead,
            field: "careInterventions",
            rowId: row.id,
          },
        },
        row.status === "planned" || row.status === "in_progress",
      );
    }
  }
  return { items, facts, omitted };
}
