import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  instrumentChartRequest,
  presentInstrumentChart,
  type BilirubinMeasurement,
  type ChartDisplayMode,
} from "@pluma/medcalc-presentation/resultCharts";
import type { CalculatorEngine } from "./engine";
import { Action, Message, Section } from "../../ui";
import { Choices } from "../controls";
import { Plot } from "./plot";
import { Skeleton } from "../../skeleton";
import { View } from "react-native";

type Payload = Readonly<Record<string, unknown>>;
const emptyMeasurements: readonly BilirubinMeasurement[] = [];

export function InstrumentChart({
  engine,
  id,
  input,
  value,
  version,
  measurements = emptyMeasurements,
}: {
  engine: CalculatorEngine;
  id: string;
  input: Payload;
  value: Payload;
  version: string;
  measurements?: readonly BilirubinMeasurement[];
}) {
  const [display, setDisplay] = useState<ChartDisplayMode>("percentile");
  const request = instrumentChartRequest(id, input, value, display);
  const query = useQuery({
    queryKey: ["medcalc", engine.key, id, "chart", version, request],
    enabled: request !== undefined,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!request) throw new Error("Informe os dados para carregar a curva.");
      const response = await engine.evaluate(id, request, signal);
      if (!response.ok) throw new Error(response.reason);
      if (response.calculatorId !== id || response.clinicalVersion !== version)
        throw new Error("A versão da curva mudou. Reabra a calculadora.");
      return response.value;
    },
  });
  if (!request) return null;
  const chart = query.data ? presentInstrumentChart(id, query.data, value, measurements) : null;
  return (
    <Section title="Curva de referência">
      {id === "bmi-universal" && (
        <Choices
          label="Escala da curva"
          values={[
            ["percentile", "Percentis"],
            ["zscore", "Escore Z"],
          ]}
          value={display}
          change={setDisplay}
        />
      )}
      {query.isPending && (
        <View style={{ minHeight: 262 }}>
          <Skeleton format="detail" />
        </View>
      )}
      {query.error && (
        <>
          <Message error>{query.error.message}</Message>
          <Action
            secondary
            label="Tentar carregar a curva novamente"
            onPress={() => void query.refetch()}
          />
        </>
      )}
      {chart && <Plot chart={chart} />}
      {query.data && !chart && <Message error>Dados da curva indisponíveis.</Message>}
    </Section>
  );
}
