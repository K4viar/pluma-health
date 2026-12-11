import { createContext, useContext, useEffect, useEffectEvent } from "react";
import type {
  createPatientTransferStore,
  PatientTransfer,
  PatientTransferReceipt,
} from "./patientTransfer";
import { applyPatientTransfer } from "./patientInputs";
import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import type { SimpleFormState } from "@pluma/medcalc-presentation";
import type { CalculatorAppProps } from "../../../registry/contracts";

export type TransferContextValue = {
  suite: string;
  caseId: string;
  store: ReturnType<typeof createPatientTransferStore>;
  reportReceipt: (receipt: PatientTransferReceipt) => void;
  clearReceipt: () => void;
};

export const TransferContext = createContext<TransferContextValue | null>(null);

export type CalculatorCaseStateValue = {
  markEdited: () => void;
  clearEdited: () => void;
};

export const CalculatorCaseContext = createContext<CalculatorCaseStateValue | null>(null);

export type SuiteContextValue = {
  target: string;
  tools: readonly { id: string; name: string }[];
  targets: Readonly<Record<string, readonly SimpleCalculatorField[]>>;
  navigate: NonNullable<CalculatorAppProps["onToolChange"]>;
};

export const SuiteContext = createContext<SuiteContextValue | null>(null);

export function useCancelPatientTransfer() {
  const transfer = useContext(TransferContext);
  return transfer?.store.cancel;
}

export function useClearPatientTransferReceipt() {
  const transfer = useContext(TransferContext);
  return transfer?.clearReceipt;
}

export function useCalculatorCaseState() {
  return useContext(CalculatorCaseContext);
}

export function usePatientTransfer(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
  onReuse: (inputs: SimpleFormState) => void,
) {
  const transfer = useContext(TransferContext);
  const suite = useContext(SuiteContext);
  const target = suite?.target;
  const targetFields = target ? suite?.targets[target] : undefined;
  const applyTransfer = useEffectEvent(
    (request: PatientTransfer, destinationFields: readonly SimpleCalculatorField[]) => {
      const eligibleFields = fields.filter((field) =>
        destinationFields.some(({ name }) => name === field.name),
      );
      const { updates, appliedFields } = applyPatientTransfer(form, eligibleFields, request.inputs);
      if (!appliedFields.length) return undefined;
      onReuse(updates);
      return { sourceLabel: request.source, appliedFields };
    },
  );
  useEffect(() => {
    if (!transfer || !target) return;
    const request = transfer.store.consume({
      suite: transfer.suite,
      caseId: transfer.caseId,
      target,
    });
    if (!request || !targetFields) return;
    const receipt = applyTransfer(request, targetFields);
    if (receipt) transfer.reportReceipt(receipt);
  }, [transfer, target, targetFields]);
}
