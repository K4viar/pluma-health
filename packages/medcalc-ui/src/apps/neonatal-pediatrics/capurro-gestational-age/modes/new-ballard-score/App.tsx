import { useCallback, useState } from "react";

import type { CalculatorAppProps } from "../../../../../registry/contracts";
import { type SimpleCalculatorField, type SimpleFormState } from "@pluma/medcalc-presentation";
import {
  CalculatorActionButton,
  CalculatorCanvas,
  CalculatorEmptyState,
  CalculatorNote,
  SimpleCalculatorApp,
  leanFormLoader,
  useLeanDescriptor,
} from "../../../../../shared/components/calculator/index";

import { evaluateNewBallard } from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/new-ballard-score/calculate";
import {
  newBallardFieldsFromSchema,
  parseInput,
} from "@pluma/medcalc-presentation/forms/new-ballard-score";

const scoreSheet = "https://www.ballardscore.com/ScoreSheet/ScoreSheet";
const illustrationRows: Readonly<Record<string, string>> = {
  posture: "posture",
  scarfSign: "scarf",
  heelToEar: "heel",
};

function IllustratedOptions({ fields }: { fields: readonly SimpleCalculatorField[] }) {
  const [open, setOpen] = useState(false);
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(new Set());

  return (
    <CalculatorNote tone="info">
      <details
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
          if (!event.currentTarget.open) setFailedImages(new Set());
        }}
      >
        <summary className="cursor-pointer font-semibold">
          Ver ilustrações externas de ballardscore.com (requer internet)
        </summary>
        {open && (
          <div className="grid gap-3 pt-2">
            {fields.flatMap((field) => {
              const image = illustrationRows[field.name];
              if (!image || field.kind !== "select") return [];
              return (
                <section key={field.name}>
                  <h3 className="font-semibold">{field.label}</h3>
                  <ul className="flex flex-wrap gap-2">
                    {field.options.map(({ value, label }) => {
                      const src = `https://www.ballardscore.com/images/${image}${value}.gif`;
                      return (
                        <li key={value}>
                          <figure className="grid justify-items-center">
                            {failedImages.has(src) ? (
                              <p className="max-w-32 text-center text-xs">
                                Ilustração indisponível.
                              </p>
                            ) : (
                              <img
                                src={src}
                                alt={label}
                                width={64}
                                height={40}
                                referrerPolicy="no-referrer"
                                onError={() =>
                                  setFailedImages((current) => new Set(current).add(src))
                                }
                                className="rounded bg-white object-contain"
                              />
                            )}
                            <figcaption>{value}</figcaption>
                          </figure>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
            <a className="underline" href={scoreSheet} target="_blank" rel="noreferrer">
              Consultar a ficha ilustrada da autora
            </a>
          </div>
        )}
      </details>
    </CalculatorNote>
  );
}

const loadNewBallardDescriptor = leanFormLoader(newBallardFieldsFromSchema);

export default function App({ meta }: CalculatorAppProps) {
  const descriptor = useLeanDescriptor(loadNewBallardDescriptor, meta.id);
  const fields = descriptor.data;
  const parseForm = useCallback(
    (form: SimpleFormState) => parseInput(form, fields ?? []),
    [fields],
  );

  return (
    <CalculatorCanvas>
      {descriptor.status === "failed" ? (
        <CalculatorEmptyState
          title={calculatorEmptyStateTitle}
          action={
            <CalculatorActionButton onClick={descriptor.retry}>
              Tentar novamente
            </CalculatorActionButton>
          }
        />
      ) : !fields ? (
        <CalculatorEmptyState title={calculatorEmptyStateTitle2} />
      ) : (
        <>
          <IllustratedOptions fields={fields} />
          <SimpleCalculatorApp
            meta={meta}
            fields={fields}
            parseInput={parseForm}
            evaluateAsync={evaluateNewBallard}
            inputTitle="Exame de maturidade neonatal"
            inputSubtitle="Selecione os 12 achados. Se algum item não for avaliável, deixe-o em branco."
          />
        </>
      )}
    </CalculatorCanvas>
  );
}

const calculatorEmptyStateTitle = (
  <span role="alert">Não foi possível carregar as opções do New Ballard.</span>
);
const calculatorEmptyStateTitle2 = <output>Carregando as opções do New Ballard…</output>;
