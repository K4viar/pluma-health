import type { VerifiedChartEncounter } from "@pluma/client-runtime/chart-encounter";
import type { Consultation } from "@pluma/contracts/consultation";
import type { ScreenProps } from "../../navigation";

export type PatientPanelProps = ScreenProps & {
  patient: Awaited<ReturnType<ScreenProps["hub"]["patients"]["getPatient"]>>["patient"];
  encounter: Consultation | undefined;
  canWrite: boolean;
  encounterContext?: VerifiedChartEncounter;
  assertEncounterCurrent?: () => void;
};
