import { useState } from "react";
import { firstBhutaniSample } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/adapters";
import type { BilirubinMeasurement } from "@pluma/medcalc-presentation/resultCharts";
import { MEASURE_TYPE_LABELS } from "@pluma/medcalc-presentation/instruments/neonatal-bilirubin";
import { Action, ActionRow, Dialog, Field, Message, Section, SegmentedControl } from "../../ui";
import type { Draft } from "./form";
import { validateTrendDraft, type MeasurementRecord, type TrendDraft } from "./measurement-history";

export function MeasurementRecords({
  records,
  current,
  bhutani,
  saveTrend,
  add,
  edit,
  remove,
  next,
}: {
  records: readonly MeasurementRecord[];
  current: BilirubinMeasurement;
  bhutani: boolean;
  saveTrend: (sample: BilirubinMeasurement) => void;
  add: () => void;
  edit: (draft: Draft, id: string) => void;
  remove: (id: string) => void;
  next: () => void;
}) {
  const [trend, setTrend] = useState<TrendDraft | null>(null);
  const validatedTrend = validateTrendDraft(trend);
  const sample = validatedTrend.sample;
  const earlier = bhutani && sample !== null && firstBhutaniSample([current, sample]) === sample;
  const recorded = records.some(
    (record) =>
      record.sample.ageHours === current.ageHours &&
      record.sample.type === current.type &&
      record.sample.value === current.value,
  );
  return (
    <Section title="Registro de medições">
      <Message>
        As medições ficam apenas nesta avaliação. Use Nova avaliação para iniciar outro caso.
      </Message>
      <Action
        secondary
        label={recorded ? "Medição registrada" : "Registrar esta medição na curva"}
        disabled={recorded}
        onPress={add}
      />
      <Action
        secondary
        label="Adicionar outra medição"
        onPress={() => {
          if (!bhutani) {
            next();
            return;
          }
          if (!recorded) add();
          setTrend({ id: "", age: "", value: "", type: null });
        }}
      />
      {trend && (
        <Dialog title="Medição de acompanhamento" onClose={() => setTrend(null)}>
          <Field
            label="Idade na coleta (horas)"
            inputMode="decimal"
            value={trend.age}
            error={validatedTrend.errors.age}
            onChangeText={(text) => setTrend({ ...trend, age: text })}
          />
          <Field
            label="Bilirrubina (mg/dL)"
            inputMode="decimal"
            value={trend.value}
            error={validatedTrend.errors.value}
            onChangeText={(text) => setTrend({ ...trend, value: text })}
          />
          <SegmentedControl
            label="Método de medida"
            options={[
              ["bst", "BST"],
              ["btc", "BTc"],
            ]}
            value={trend.type ?? ""}
            onChange={(type) => {
              if (type) setTrend({ ...trend, type });
            }}
          />
          {earlier && (
            <Message error>
              Esta BST antecede a amostra de triagem. Edite os dados da avaliação e confirme a
              primeira BST pré-alta.
            </Message>
          )}
          <Action
            label="Salvar na curva"
            disabled={!sample || earlier}
            onPress={() => {
              if (!sample || earlier) return;
              saveTrend(sample);
              setTrend(null);
            }}
          />
        </Dialog>
      )}
      {records.map((record) => (
        <Section
          key={record.sample.id}
          title={`${record.sample.ageHours.toLocaleString("pt-BR")} horas · ${MEASURE_TYPE_LABELS[record.sample.type]}`}
          subtle
        >
          <Message>
            {record.sample.value.toLocaleString("pt-BR")} {record.sample.unit}
          </Message>
          <ActionRow>
            <Action
              secondary
              label="Editar medição"
              onPress={() => {
                if (record.draft) edit(record.draft, record.sample.id);
                else
                  setTrend({
                    id: record.sample.id,
                    age: String(record.sample.ageHours),
                    value: String(record.sample.value),
                    type: record.sample.type,
                  });
              }}
            />
            <Action
              variant="ghost"
              label="Remover medição"
              onPress={() => remove(record.sample.id)}
            />
          </ActionRow>
        </Section>
      ))}
    </Section>
  );
}
