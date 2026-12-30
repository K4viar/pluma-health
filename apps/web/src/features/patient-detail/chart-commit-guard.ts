import { createContext, useContext } from "react";
export type ClinicalFormTarget = {
  patientId: string;
  consultationId?: string | null | undefined;
  authorUserId?: string;
};
export const ChartCommitGuard = createContext<(target?: ClinicalFormTarget) => void>(() => {
  throw new Error("O contexto do prontuário não está disponível.");
});
export const useChartCommitGuard = () => useContext(ChartCommitGuard);
