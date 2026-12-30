import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CalculatorActionButton } from "./CalculatorActionButton";
import { CalculatorCheckItem } from "./CalculatorCheckItem";
import { CalculatorField } from "./CalculatorField";
import { CalculatorNote } from "./CalculatorNote";
import { focusCalculatorInput } from "./calculatorFocus";
import { CalculatorStack } from "./CalculatorStack";
import { collectPatientInputs, reviewPatientTransfer } from "./patientInputs";
import { createPatientTransferStore, type PatientTransferReceipt } from "./patientTransfer";
import { SuiteContext, type SuiteContextValue, TransferContext } from "./patientTransferContext";
import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import type { SimpleFormState } from "@pluma/medcalc-presentation";
import { calculatorSelectClassName } from "./styles";

type PatientTransferProviderProps = {
  suite: string;
  caseId: string;
  children: ReactNode;
  onApplied?: () => void;
  activeTool?: string | undefined;
};

export function PatientTransferProvider(props: PatientTransferProviderProps) {
  return <PatientTransferScope key={`${props.suite}/${props.caseId}`} {...props} />;
}

function PatientTransferScope({
  suite,
  caseId,
  children,
  onApplied,
  activeTool,
}: PatientTransferProviderProps) {
  const [store] = useState(createPatientTransferStore);
  const [receipt, setReceipt] = useState<PatientTransferReceipt | null>(null);
  const [previousTool, setPreviousTool] = useState(activeTool);
  if (previousTool !== activeTool) {
    setPreviousTool(activeTool);
    setReceipt(null);
  }
  const reportReceipt = useCallback(
    (receiptLocal: PatientTransferReceipt) => {
      setReceipt(receiptLocal);
      onApplied?.();
    },
    [onApplied],
  );
  const clearReceipt = useCallback(() => setReceipt(null), []);
  const value = useMemo(
    () => ({ suite, caseId, store, reportReceipt, clearReceipt }),
    [suite, caseId, store, reportReceipt, clearReceipt],
  );
  useEffect(() => () => store.cancel(), [store]);
  return (
    <TransferContext value={value}>
      {receipt ? <ArrivalReceipt receipt={receipt} onDismiss={() => setReceipt(null)} /> : null}
      {children}
    </TransferContext>
  );
}

function ArrivalReceipt({
  receipt,
  onDismiss,
}: {
  receipt: PatientTransferReceipt;
  onDismiss: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section
      data-patient-transfer
      aria-labelledby="transfer-receipt"
      className="mx-auto mb-3 max-w-6xl"
    >
      <CalculatorNote tone="info">
        <h2 id="transfer-receipt" tabIndex={-1} ref={heading}>
          Dados transferidos de {receipt.sourceLabel}
        </h2>
        <ul className="mt-1 list-inside list-disc">
          {receipt.appliedFields.map(({ label, displayValue }) => (
            <li key={label}>
              {label}: {displayValue}
            </li>
          ))}
        </ul>
        <CalculatorActionButton
          size="sm"
          onClick={(event) => {
            const container = event.currentTarget.closest<HTMLElement>("[data-calculator-ready]");
            if (!container || !focusCalculatorInput(container))
              document.getElementById("calculator-title")?.focus();
            onDismiss();
          }}
        >
          Dispensar resumo
        </CalculatorActionButton>
      </CalculatorNote>
    </section>
  );
}

export function PatientTransferSuite({
  target,
  tools,
  targets,
  navigate,
  children,
}: SuiteContextValue & { children: ReactNode }) {
  const value = useMemo(
    () => ({ target, tools, targets, navigate }),
    [target, tools, targets, navigate],
  );
  return <SuiteContext value={value}>{children}</SuiteContext>;
}

export function PatientTransferActions({
  form,
  fields,
  source,
}: {
  form: SimpleFormState;
  fields: readonly SimpleCalculatorField[];
  source: string;
}) {
  const transfer = useContext(TransferContext);
  const suite = useContext(SuiteContext);
  const destinationId = useId();
  const [destination, setDestination] = useState("");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [isNavigating, setNavigating] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const navigationInFlight = useRef(false);
  if (!transfer || !suite) return null;
  const current = collectPatientInputs(form, fields);
  const available = suite.tools.flatMap((tool) => {
    const fieldsLocal = suite.targets[tool.id];
    if (tool.id === suite.target || !fieldsLocal) return [];
    const review = reviewPatientTransfer(fieldsLocal, current);
    return review.length ? [{ ...tool, review }] : [];
  });
  const review = available.find((tool) => tool.id === destination)?.review;
  const selected = review?.filter(({ name }) => !excluded.includes(name)) ?? [];
  if (!available.length) return null;
  if (!expanded)
    return (
      <CalculatorStack space="compact" data-patient-transfer className="print:hidden">
        <CalculatorActionButton onClick={() => setExpanded(true)}>
          Transferir valores para outra ferramenta
        </CalculatorActionButton>
        <output aria-live="polite">{message}</output>
      </CalculatorStack>
    );
  return (
    <CalculatorStack space="compact" data-patient-transfer className="print:hidden">
      <CalculatorNote tone="info">
        Transferir para outra ferramenta do mesmo paciente. Confira os valores e o contexto antes de
        confirmar; apenas campos vazios serão preenchidos.
      </CalculatorNote>
      <CalculatorField label="Destino" htmlFor={destinationId}>
        <select
          id={destinationId}
          className={calculatorSelectClassName}
          value={destination}
          disabled={isNavigating}
          onChange={(event) => {
            transfer.store.cancel();
            setDestination(event.target.value);
            setExcluded([]);
            setMessage("");
          }}
        >
          <option value="">Selecione uma ferramenta</option>
          {available.map((tool) => (
            <option key={tool.id} value={tool.id}>
              {tool.name}
            </option>
          ))}
        </select>
      </CalculatorField>
      {review ? (
        <fieldset disabled={isNavigating}>
          <legend>Valores de {source} para revisar</legend>
          {review.map(({ name, label, displayValue }) => (
            <CalculatorCheckItem
              key={name}
              checked={!excluded.includes(name)}
              onCheckedChange={(checked) =>
                setExcluded((previous) =>
                  checked ? previous.filter((field) => field !== name) : [...previous, name],
                )
              }
              label={`${label}: ${displayValue}`}
              description={`Origem: ${source}`}
            />
          ))}
        </fieldset>
      ) : null}
      <CalculatorActionButton
        disabled={isNavigating || !selected.length}
        onClick={() => {
          if (navigationInFlight.current || !selected.length) return;
          navigationInFlight.current = true;
          setNavigating(true);
          const target = destination;
          void transfer.store
            .navigate(
              {
                suite: transfer.suite,
                caseId: transfer.caseId,
                target,
                source,
                inputs: selected,
              },
              async () => {
                return (await suite.navigate(target)) !== false;
              },
            )
            .then((success) => {
              navigationInFlight.current = false;
              setNavigating(false);
              if (!success)
                setMessage("Não foi possível abrir a ferramenta. Nenhum valor foi transferido.");
              return success;
            });
        }}
      >
        Confirmar e abrir
      </CalculatorActionButton>
      {destination ? (
        <CalculatorActionButton
          disabled={isNavigating}
          onClick={() => {
            transfer.store.cancel();
            setDestination("");
            setExcluded([]);
            setExpanded(false);
            setMessage("Transferência cancelada.");
          }}
        >
          Cancelar
        </CalculatorActionButton>
      ) : (
        <CalculatorActionButton disabled={isNavigating} onClick={() => setExpanded(false)}>
          Recolher transferência
        </CalculatorActionButton>
      )}
      <output aria-live="polite">{message}</output>
    </CalculatorStack>
  );
}
