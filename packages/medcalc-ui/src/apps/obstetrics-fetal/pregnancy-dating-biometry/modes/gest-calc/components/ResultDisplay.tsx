import * as React from "react";
import type {
  GestCalcCandidate,
  GestCalcResult,
} from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";
import { Baby, ArrowRight } from "lucide-react";
import { type CalculatorInputReviewItem } from "@pluma/medcalc-presentation";
import {
  CalculatorBadge,
  CalculatorMetricCard,
  CalculatorNote,
  CalculatorPanel,
  type CalculatorTone,
  CalculatorInputReview,
} from "../../../../../../shared/components/calculator/index";
import CopyButton from "../../../../../../shared/components/ui/CopyButton";
import { formatGestCalcCopy } from "../resultCopy";
import {
  METHOD_LABELS,
  formatCivilDate,
} from "@pluma/medcalc-presentation/instruments/gest-calc";

interface ResultDisplayProps {
  dumResult: GestCalcCandidate | null;
  usgResult: GestCalcCandidate | null;
  manualResult: GestCalcCandidate | null;
  datingResult: GestCalcResult | null;
  isLoading: boolean;
  error: string | null;
  inputs: readonly CalculatorInputReviewItem[];
  referenceDate: string;
  version: string;
  references: readonly string[];
}

function DatingResultCard({
  isPrimary,
  result,
  title,
  tone,
}: {
  isPrimary: boolean;
  result: GestCalcCandidate;
  title: string;
  tone: CalculatorTone;
}) {
  return (
    <CalculatorPanel
      title={title}
      tone={isPrimary ? tone : "neutral"}
      badge={`${result.trimester}${isPrimary ? " • base selecionada" : " • estimativa comparativa"}`}
      className="h-full"
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <CalculatorMetricCard
          label="Idade gestacional atual"
          value={`${result.gestationalAgeWeeks}s ${result.gestationalAgeDays}d`}
          tone={isPrimary ? tone : "neutral"}
        />
        <CalculatorMetricCard
          label="Data provável do parto"
          value={formatCivilDate(result.edd)}
          tone={isPrimary ? tone : "neutral"}
        />
      </div>
    </CalculatorPanel>
  );
}

const ResultDisplay: React.FC<ResultDisplayProps> = ({
  referenceDate,
  version,
  references,
  dumResult,
  usgResult,
  manualResult,
  datingResult,
  isLoading,
  error,
  inputs,
}) => {
  const copyText =
    datingResult && !error
      ? formatGestCalcCopy(datingResult, inputs, referenceDate, version, references)
      : "";
  const shouldShowDecisionAlert = Boolean(
    datingResult &&
    (datingResult.discrepancy?.hasDiscrepancy || datingResult.decision.requiresClinicalReview),
  );

  if (!dumResult && !usgResult && !manualResult) {
    return (
      <output
        aria-live="polite"
        aria-busy={isLoading}
        className="bg-(--clinical-surface) rounded-[1.5rem] h-full min-h-[120px] flex flex-col items-center justify-center p-4 text-center soft-shadow border border-(--clinical-border) transition-colors"
      >
        <div className="w-10 h-10 bg-clinical-bg rounded-2xl flex items-center justify-center mb-2">
          <Baby className="w-5 h-5 text-clinical-muted" />
        </div>
        <h3 className="text-sm font-bold text-clinical-text mb-0.5">
          {isLoading ? "Calculando…" : "Aguardando Dados"}
        </h3>
        <p className="text-xs text-clinical-muted max-w-[180px] mx-auto leading-relaxed">
          Escolha a base e preencha os campos para estimar IG e DPP.
        </p>
        {error ? (
          <CalculatorNote role="alert" tone="warning" className="mt-3 max-w-md text-left">
            {error}
          </CalculatorNote>
        ) : null}
      </output>
    );
  }

  return (
    <CalculatorPanel
      title="Resultado da idade gestacional"
      actions={
        copyText ? (
          <CopyButton text={copyText} feedbackKey={copyText} label="Copiar datação gestacional" />
        ) : undefined
      }
      data-calculator-result={datingResult ? "current" : "incomplete"}
      tabIndex={-1}
      aria-label="Resultado da idade gestacional"
      className="space-y-1.5 h-full flex flex-col"
      aria-live="polite"
      aria-atomic="false"
    >
      {error ? (
        <CalculatorNote role="alert" tone="warning">
          {error}
        </CalculatorNote>
      ) : null}
      {manualResult && (
        <DatingResultCard
          title="Baseado na IG Manual"
          result={manualResult}
          tone="rose"
          isPrimary={datingResult?.selectedMethod === "IG_MANUAL"}
        />
      )}

      {shouldShowDecisionAlert && datingResult && (
        <CalculatorNote
          tone="warning"
          title={
            datingResult.decision.requiresClinicalReview
              ? "Revisão Clínica Necessária"
              : "Divergência Clínica"
          }
        >
          <p>{datingResult.decision.message}</p>
          <CalculatorBadge tone="rose" className="mt-2">
            <ArrowRight className="w-2.5 h-2.5" /> Base selecionada:{" "}
            {METHOD_LABELS[datingResult.selectedMethod]}
          </CalculatorBadge>
        </CalculatorNote>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 flex-1">
        {dumResult && (
          <DatingResultCard
            title="Baseado na DUM"
            result={dumResult}
            tone="sage"
            isPrimary={datingResult?.selectedMethod === "DUM"}
          />
        )}
        {usgResult && (
          <DatingResultCard
            title="Baseado no USG"
            result={usgResult}
            tone="periwinkle"
            isPrimary={datingResult?.selectedMethod === "USG"}
          />
        )}
      </div>
      {datingResult ? <CalculatorInputReview items={inputs} /> : null}
    </CalculatorPanel>
  );
};

export default ResultDisplay;
