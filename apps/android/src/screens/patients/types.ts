import type { VerifiedChartEncounter } from "@pluma/client-runtime/chart-encounter";
import type { Consultation } from "@pluma/contracts/consultation";
import type { Patient } from "@pluma/contracts/patient";
import type { ScreenProps } from "../../navigation";

export type PatientPanelProps = ScreenProps & {
  patient: Patient;
  encounter: Consultation | undefined;
  canWrite: boolean;
  encounterContext?: VerifiedChartEncounter;
  assertEncounterCurrent?: () => void;
};
