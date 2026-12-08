import { Option, Schema } from "effect";
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { parseLocalDateTime } from "@medsuite/medcalc-core/shared/lib/localDateTime";
import {
  bmiApplicabilitySchema,
  bmiUniversalPopulationSchema,
} from "@medsuite/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import {
  parseBilirubinAgeFields,
  resolveBilirubinAge,
} from "@medsuite/medcalc-presentation/instruments/bilirubin-age";
import { Action, Dialog, Field, Message } from "../../ui";
import { Choices } from "../controls";
import type { CalculatorEngine } from "./engine";

const pad = (part: number) => String(part).padStart(2, "0");

function localDateTime() {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function BilirubinAgeInput({ apply }: { apply: (value: string) => void }) {
  const [visible, setVisible] = useState(false);
  const [mode, setMode] = useState("days");
  const [days, setDays] = useState("");
  const [hours, setHours] = useState("");
  const [birth, setBirth] = useState("");
  const [collection, setCollection] = useState("");
  const parsed = parseBilirubinAgeFields(days, hours);
  const date = parseLocalDateTime(collection.trim().replace(" ", "T"));
  const timed =
    date && birth.trim()
      ? resolveBilirubinAge(
          { days: "", hours: "", birthDateTime: birth.trim().replace(" ", "T") },
          date,
        )
      : null;
  const value =
    mode === "days"
      ? Object.keys(parsed.fieldErrors).length
        ? null
        : parsed.ageHours
      : (timed?.ageHours ?? null);
  return (
    <>
      <Action secondary label="Informar idade por dias ou datas" onPress={() => setVisible(true)} />
      {visible && (
        <Dialog title="Idade na coleta" onClose={() => setVisible(false)}>
          <Choices
            label="Como informar a idade"
            values={[
              ["days", "Dias e horas"],
              ["dates", "Nascimento e coleta"],
            ]}
            value={mode}
            change={setMode}
          />
          {mode === "days" ? (
            <>
              <Field
                label="Dias completos"
                inputMode="numeric"
                value={days}
                onChangeText={setDays}
              />
              <Field
                label="Horas adicionais"
                inputMode="numeric"
                value={hours}
                onChangeText={setHours}
                helper="De 0 a 23 horas."
              />
              {days.trim() && hours.trim()
                ? Object.values(parsed.fieldErrors).map((error) => (
                    <Message error key={error}>
                      {error}
                    </Message>
                  ))
                : null}
            </>
          ) : (
            <>
              <Field
                label="Nascimento · data e hora locais"
                placeholder="AAAA-MM-DD HH:mm"
                value={birth}
                onChangeText={setBirth}
              />
              <Field
                label="Coleta · data e hora locais"
                placeholder="AAAA-MM-DD HH:mm"
                value={collection}
                onChangeText={setCollection}
              />
              <Action
                variant="ghost"
                label="Usar agora como momento da coleta"
                onPress={() => setCollection(localDateTime())}
              />
              {collection && !date && (
                <Message error>Informe data e hora de coleta válidas.</Message>
              )}
              {timed?.ageError && <Message error>{timed.ageError}</Message>}
            </>
          )}
          {value !== null && (
            <Message>Idade na coleta: {value.toLocaleString("pt-BR")} horas.</Message>
          )}
          <Action
            label="Usar esta idade"
            disabled={value === null}
            onPress={() => {
              if (value !== null) {
                apply(String(value));
                setVisible(false);
              }
            }}
          />
        </Dialog>
      )}
    </>
  );
}

export function GrowthAgeInput({
  engine,
  version,
  population,
  apply,
}: {
  engine: CalculatorEngine;
  version: string;
  population: unknown;
  apply: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  const [birthDate, setBirthDate] = useState("");
  const [referenceDate, setReferenceDate] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const parsedPopulation = Schema.decodeUnknownOption(bmiUniversalPopulationSchema)(population);
  const evaluation = useMutation({
    mutationFn: async () => {
      if (!Option.isSome(parsedPopulation))
        throw new Error("Selecione a população de referência no formulário.");
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      const result = await engine.evaluate(
        "bmi-universal",
        {
          operation: "applicability",
          population: parsedPopulation.value,
          birthDate,
          referenceDate,
        },
        controller.signal,
      );
      if (!result.ok) throw new Error(result.reason);
      if (result.calculatorId !== "bmi-universal" || result.clinicalVersion !== version)
        throw new Error("A versão do instrumento mudou. Reabra a calculadora.");
      const age = Schema.decodeUnknownSync(bmiApplicabilitySchema)(result.value);
      if (controller.signal.aborted) return;
      apply(String(age.ageMonths));
      setVisible(false);
    },
  });
  const close = () => {
    active.current?.abort();
    setVisible(false);
  };
  return (
    <>
      <Action
        secondary
        label="Informar idade pela data de nascimento"
        onPress={() => setVisible(true)}
      />
      {visible && (
        <Dialog title="Idade para a curva de crescimento" onClose={close}>
          <Field
            label="Data de nascimento"
            placeholder="AAAA-MM-DD"
            value={birthDate}
            onChangeText={setBirthDate}
          />
          <Field
            label="Data da avaliação"
            placeholder="AAAA-MM-DD"
            value={referenceDate}
            onChangeText={setReferenceDate}
          />
          <Action
            variant="ghost"
            label="Usar a data de hoje"
            onPress={() => setReferenceDate(localDateTime().slice(0, 10))}
          />
          {!Option.isSome(parsedPopulation) && (
            <Message>
              Selecione a população de referência no formulário antes de preencher a idade.
            </Message>
          )}
          <Action
            label="Preencher idade pelo motor clínico"
            loading={evaluation.isPending}
            activity="assemble"
            disabled={!birthDate || !referenceDate || !Option.isSome(parsedPopulation)}
            onPress={() => evaluation.mutate()}
          />
          {evaluation.error && <Message error>{evaluation.error.message}</Message>}
        </Dialog>
      )}
    </>
  );
}
