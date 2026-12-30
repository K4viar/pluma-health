import type { ReactNode } from "react";
import { Fragment } from "react";
import {
  chartEncounterKey,
  requirePatientChartList,
  type ChartEncounter,
  type VerifiedChartEncounter,
} from "@pluma/client-runtime/chart-encounter";
import type { Hub } from "../../hub";
export function androidChartConsultations(hub: Hub, patientId: string, accessEpoch: number | null) {
  return {
    queryKey: ["chart", patientId, "consultations", accessEpoch] as const,
    queryFn: async () =>
      requirePatientChartList(patientId, await hub.consultations.listConsultations(patientId)),
    refetchOnMount: "always" as const,
  };
}
export function ChartEncounterForms({
  context,
  children,
}: {
  context: ChartEncounter;
  children: (verified: VerifiedChartEncounter) => ReactNode;
}) {
  return context.kind === "unresolved" ? null : (
    <Fragment key={chartEncounterKey(context)}>{children(context)}</Fragment>
  );
}
