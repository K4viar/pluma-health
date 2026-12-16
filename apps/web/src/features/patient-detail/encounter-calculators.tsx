import { calculatorRegistry } from "@pluma/medcalc-core";
import { normalizeSearchText } from "@pluma/medcalc-core/shared/lib/searchText";
import { Dialog } from "@pluma/ui";
import { Calculator } from "lucide-react";
import { useState } from "react";
import { Button, Field, Input } from "../../components/ui/primitives";

type Selection = { disabled: boolean; onSelect: (calculatorId: string) => void };

const searchKey = (value: string) => normalizeSearchText(value).replaceAll(" ", "");

export function CalculatorChoices({ query, disabled, onSelect }: Selection & { query: string }) {
  const term = searchKey(query);
  const matches = calculatorRegistry.filter(({ name, id, tags }) =>
    [name, id, ...tags].some((label) => searchKey(label).includes(term)),
  );
  return (
    <div className="grid min-w-0 gap-1.5">
      {!matches.length && <output className="text-sm">Nenhuma calculadora correspondente.</output>}
      {matches.slice(0, 10).map(({ id, name }) => (
        <Button
          key={id}
          type="button"
          className="min-h-10 justify-start whitespace-normal text-left"
          variant="secondary"
          disabled={disabled}
          onClick={() => onSelect(id)}
        >
          {name}
        </Button>
      ))}
      {matches.length > 10 && (
        <p className="text-xs text-clinical-muted">
          Mostrando 10 de {matches.length}. Refine a busca para ver outras calculadoras.
        </p>
      )}
    </div>
  );
}

export function EncounterCalculatorPicker({ disabled, onSelect }: Selection) {
  const [query, setQuery] = useState<string | null>(null);
  return (
    <>
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => setQuery("")}>
        <Calculator size={15} /> Escolher calculadora
      </Button>
      <Dialog
        open={query !== null}
        title="Escolher calculadora"
        description="Use os dados da consulta para preparar um escore. Revise a proposta antes de inserir na evolução."
        onClose={() => setQuery(null)}
      >
        <div className="grid min-w-0 gap-3 p-4">
          <Field label="Buscar calculadora">
            <Input
              type="search"
              data-dialog-initial-focus
              placeholder="Nome ou sigla"
              value={query ?? ""}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                setQuery(null);
              }}
            />
          </Field>
          <CalculatorChoices
            query={query ?? ""}
            disabled={disabled}
            onSelect={(id) => {
              setQuery(null);
              onSelect(id);
            }}
          />
        </div>
      </Dialog>
    </>
  );
}
