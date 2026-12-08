import { fieldSchemas, missingInputs } from "@medsuite/medcalc-core/calculator-fields";
import { Option, Schema, Struct } from "effect";
import { heartScoreInputSchema } from "@medsuite/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/schema";
import { chadsVascInputSchema } from "@medsuite/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/schema";
import { curb65InputSchema } from "@medsuite/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/schema";
import type { ComputableScoreCard, ScoreProposalCard } from "@medsuite/contracts";
import { DotCircle } from "@medsuite/ui";
import { useMemo, useRef, useState } from "react";
import { lazyCalculators } from "./registry/calculators";
import { CATALOG, CATALOG_BY_KEY } from "./registry/catalog";
import { ScoreFieldInputs, useScoreFieldMetadata } from "./score-card-fields";
import {
  recalculateScore,
  updateScoreInput,
  type FieldValue,
  type ScoreInputs,
} from "./score-card-model";
import { CalculatorActionButton } from "./shared/components/calculator/CalculatorActionButton";
import { CalculatorCanvas } from "./shared/components/calculator/CalculatorCanvas";
import { CalculatorPanel } from "./shared/components/calculator/CalculatorPanel";
import { ProposalInputContext } from "./shared/components/calculator/proposalInputContext";

type Props = { card: ScoreProposalCard; initialValues: ScoreInputs };
type ScoreCalculation =
  | { kind: "pending"; previous: ComputableScoreCard | undefined }
  | { kind: "complete"; result: ComputableScoreCard }
  | { kind: "error"; message: string };

const prefillSchemas = new Map<string, Schema.Decoder<unknown>>([
  ["heart-score", heartScoreInputSchema.mapFields(Struct.map(Schema.optional))],
  ["chads-vasc", chadsVascInputSchema.mapFields(Struct.map(Schema.optional))],
  ["curb-65", curb65InputSchema.mapFields(Struct.map(Schema.optional))],
]);

export default function FullCalculator({ card, initialValues }: Props) {
  const proposal = useMemo(
    () => ({ calculatorId: card.calculatorId, values: initialValues }),
    [card.calculatorId, initialValues],
  );
  const schema = prefillSchemas.get(card.calculatorId);
  const curbModeSupported =
    card.calculatorId !== "curb-65" ||
    (initialValues.mode === "curb-65" && initialValues.urea !== undefined) ||
    (initialValues.mode === "crb-65" && initialValues.urea === undefined);
  if (
    !schema ||
    !curbModeSupported ||
    Option.isNone(Schema.decodeUnknownOption(schema, { onExcessProperty: "error" })(initialValues))
  )
    return <SchemaCalculator card={card} initialValues={initialValues} />;
  const toolId =
    card.calculatorId === "curb-65" && initialValues.mode === "crb-65"
      ? "crb-65"
      : card.calculatorId;
  const entry = CATALOG_BY_KEY.get(toolId) ?? CATALOG.find(({ tool }) => tool?.id === toolId);
  if (!entry) return <SchemaCalculator card={card} initialValues={initialValues} />;
  const App = lazyCalculators[entry.calculator.id];
  if (!App) return <SchemaCalculator card={card} initialValues={initialValues} />;
  return (
    <ProposalInputContext.Provider value={proposal}>
      <App meta={entry.calculator} tool={entry.tool} />
    </ProposalInputContext.Provider>
  );
}

function SchemaCalculator({ card, initialValues }: Props) {
  const metadata = useScoreFieldMetadata(card.calculatorId);
  const [values, setValues] = useState(initialValues);
  const [calculation, setCalculation] = useState<ScoreCalculation>();
  const revision = useRef(0);
  const result =
    calculation?.kind === "complete"
      ? calculation.result
      : calculation?.kind === "pending"
        ? calculation.previous
        : undefined;

  function update(id: string, value: FieldValue | undefined) {
    revision.current += 1;
    setCalculation(undefined);
    setValues((previous) => updateScoreInput(previous, id, value));
  }

  async function calculate(input: ScoreInputs) {
    const request = ++revision.current;
    setCalculation({ kind: "pending", previous: result });
    try {
      const evaluated = await recalculateScore(card, input, card.fields);
      if (request === revision.current) setCalculation({ kind: "complete", result: evaluated });
    } catch (error) {
      if (request === revision.current) {
        setCalculation({
          kind: "error",
          message: error instanceof Error ? error.message : "Não foi possível calcular o escore.",
        });
      }
    }
  }

  if (metadata === null) return <p role="alert">Os campos da calculadora estão indisponíveis.</p>;
  if (!metadata) {
    return (
      <output className="inline-flex items-center gap-2 text-sm text-clinical-muted">
        <DotCircle animation="load" size={18} decorative className="text-clinical-primary" />
        <span>Carregando campos…</span>
      </output>
    );
  }
  const ids = new Set(fieldSchemas(metadata.schema, values).map(([id]) => id));
  const input = Object.fromEntries(Object.entries(values).filter(([id]) => ids.has(id)));
  const missing = missingInputs(metadata.schema, input);
  return (
    <CalculatorCanvas>
      <CalculatorPanel title="Entradas">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!missing.length) void calculate(input);
          }}
        >
          <ScoreFieldInputs
            metadata={metadata.fields}
            ids={[...ids]}
            values={values}
            onChange={update}
          />
          <CalculatorActionButton
            type="submit"
            disabled={missing.length > 0}
            variant="primary"
            tone="sage"
            loading={calculation?.kind === "pending"}
          >
            Calcular
          </CalculatorActionButton>
        </form>
      </CalculatorPanel>
      {calculation?.kind === "error" ? <p role="alert">{calculation.message}</p> : null}
      {result ? (
        <output className="block">
          <strong>{result.scoreDisplay}</strong>
          <span className="block">{result.interpretation}</span>
        </output>
      ) : null}
    </CalculatorCanvas>
  );
}
