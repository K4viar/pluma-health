import { Option, Schema } from "effect";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { useEffect, useId, useState } from "react";

import { getLeanCalculatorSpec } from "@pluma/medcalc-core/lean/index";
import {
  AMBIGUOUS_THOUSANDS_MESSAGE,
  parseUnambiguousFiniteNumber,
} from "@pluma/medcalc-core/shared/lib/numbers";
import { calculatorLabels } from "@pluma/medcalc-presentation/calculator-labels";
import { updateScoreInput, type FieldValue, type ScoreInputs } from "./score-card-model";
import {
  calculatorInputClassName,
  calculatorLabelClassName,
  calculatorSelectClassName,
} from "./shared/components/calculator/styles";

const choiceValue = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);
const fieldRule = Schema.Struct({
  type: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  enum: Schema.optional(Schema.Array(choiceValue)),
  const: Schema.optional(choiceValue),
});
type FieldRule = typeof fieldRule.Type;
type Field = { rules: FieldRule[]; children: FieldMetadata };
type FieldMetadata = Map<string, Field>;
const propertySchema = Schema.StructWithRest(
  Schema.Struct({
    properties: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
    required: Schema.optional(Schema.Array(Schema.String)),
    oneOf: Schema.optional(Schema.Array(Schema.Unknown)),
    anyOf: Schema.optional(Schema.Array(Schema.Unknown)),
    allOf: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

function collectFields(schema: unknown, fields: FieldMetadata = new Map()): FieldMetadata {
  const parsed = Schema.decodeUnknownOption(propertySchema)(schema);
  if (!Option.isSome(parsed)) return fields;
  const { properties, oneOf, anyOf, allOf } = parsed.value;
  const conditionBranches = [parsed.value["then"], parsed.value["else"]];
  for (const branch of [
    ...(oneOf ?? []),
    ...(anyOf ?? []),
    ...(allOf ?? []),
    ...conditionBranches,
  ]) {
    if (branch !== undefined) collectFields(branch, fields);
  }
  for (const [id, schemaLocal] of Object.entries(properties ?? {})) {
    const field: Field = fields.get(id) ?? {
      rules: [],
      children: new Map(),
    };
    const rule = Schema.decodeUnknownOption(fieldRule)(schemaLocal);
    const variants = Schema.decodeUnknownOption(propertySchema)(schemaLocal);
    if (Option.isSome(rule)) field.rules.push(rule.value);
    for (const option of [
      ...(Option.getOrUndefined(variants)?.oneOf ?? []),
      ...(Option.getOrUndefined(variants)?.anyOf ?? []),
    ]) {
      const parsedLocal = Schema.decodeUnknownOption(fieldRule)(option);
      if (Option.isSome(parsedLocal)) field.rules.push(parsedLocal.value);
    }
    collectFields(schemaLocal, field.children);
    fields.set(id, field);
  }
  return fields;
}

export function useScoreFieldMetadata(calculatorId: string) {
  const [state, setState] = useState<
    { calculatorId: string; fields: Awaited<ReturnType<typeof loadScoreFields>> } | undefined
  >();
  useEffect(() => {
    const controller = new AbortController();
    void loadScoreFields(calculatorId, controller.signal).then((fields) => {
      if (controller.signal.aborted) return undefined;
      return setState({ calculatorId, fields });
    });
    return () => controller.abort();
  }, [calculatorId]);
  return state?.calculatorId === calculatorId ? state.fields : undefined;
}

async function loadScoreFields(calculatorId: string, signal: AbortSignal) {
  try {
    const spec = await getLeanCalculatorSpec(calculatorId, { signal });
    return spec ? { schema: spec.inputSchema, fields: collectFields(spec.inputSchema) } : null;
  } catch {
    return null;
  }
}

const labels: Readonly<Record<string, string>> = {
  ...calculatorLabels,
  mode: "Modo de avaliação",
  urea: "Ureia ou BUN",
};

export function scoreFieldLabel(id: string, field?: Field) {
  return (
    field?.rules.find((rule) => rule.title && rule.const === undefined)?.title ??
    (Object.hasOwn(labels, id) ? labels[id] : undefined) ??
    `Campo ${id}`
  );
}

export function displayFieldValue(value: FieldValue): string {
  if (value === true) return "Sim";
  if (value === false) return "Não";
  if (value === null) return "Não informado";
  if (typeof value === "number")
    return value.toLocaleString("pt-BR", { maximumSignificantDigits: 21 });
  if (value === "male") return "Masculino";
  if (value === "female") return "Feminino";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

const objectValue = Schema.Record(Schema.String, jsonValueSchema);
const arrayValue = Schema.Array(jsonValueSchema).pipe(Schema.mutable);

export function ScoreFieldInputs({
  metadata,
  ids,
  values,
  onChange,
  onFormatError,
}: {
  metadata: FieldMetadata;
  ids: readonly string[];
  values: ScoreInputs;
  onChange: (id: string, value: FieldValue | undefined) => void;
  onFormatError?: (id: string, hasError: boolean) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {ids.map((id) => {
        const field = metadata.get(id);
        return field ? (
          <ScoreFieldInput
            key={id}
            name={id}
            field={field}
            value={values[id]}
            onChange={(value) => onChange(id, value)}
            onFormatError={onFormatError ? (hasError) => onFormatError(id, hasError) : undefined}
          />
        ) : (
          <p key={id}>Campo indisponível ({id}).</p>
        );
      })}
    </div>
  );
}

function ScoreFieldInput({
  name,
  field,
  value,
  onChange,
  onFormatError,
}: {
  name: string;
  field: Field;
  value: FieldValue | undefined;
  onChange: (value: FieldValue | undefined) => void;
  onFormatError?: ((hasError: boolean) => void) | undefined;
}) {
  const id = useId();
  const label = scoreFieldLabel(name, field);
  const [raw, setRaw] = useState(() =>
    typeof value === "string" || typeof value === "number"
      ? String(value)
      : value !== undefined
        ? JSON.stringify(value)
        : "",
  );
  const { rules, children } = field;
  const type = rules.find((rule) => rule.type)?.type;
  const description = rules.find(
    (rule) => rule.description && rule.const === undefined,
  )?.description;
  if (children.size > 0) {
    const initial = Schema.decodeUnknownOption(objectValue)(value);
    const values = Option.isSome(initial) ? initial.value : {};
    return (
      <fieldset className="min-w-0 rounded-lg border border-clinical-border bg-clinical-surface-subtle/50 p-3 sm:col-span-2">
        <legend className="px-1 text-xs font-medium text-clinical-muted">{label}</legend>
        <ScoreFieldInputs
          metadata={children}
          ids={[...children.keys()]}
          values={values}
          onChange={(key, next) => {
            const updated = updateScoreInput(values, key, next);
            onChange(Object.keys(updated).length ? updated : undefined);
          }}
        />
      </fieldset>
    );
  }

  const options = new Map(
    rules.flatMap((rule) =>
      rule.const !== undefined
        ? [[rule.const, rule.title ?? displayFieldValue(rule.const)] as const]
        : (rule.enum ?? []).map((option) => [option, displayFieldValue(option)] as const),
    ),
  );
  if (type === "boolean") {
    options.set(true, "Sim");
    options.set(false, "Não");
  }
  const choices = [...options];
  const selected = choices.findIndex(([option]) => option === value);
  const numeric = type === "number" || type === "integer";
  const parsedNumeric = numeric && raw.trim() ? parseUnambiguousFiniteNumber(raw) : null;
  const formatError = parsedNumeric?.ambiguous ? AMBIGUOUS_THOUSANDS_MESSAGE : undefined;
  const describedBy = [
    description ? `${id}-help` : undefined,
    formatError ? `${id}-error` : undefined,
  ]
    .filter(Boolean)
    .join(" ");
  const inputProps = {
    id,
    "aria-describedby": describedBy || undefined,
    "aria-invalid": formatError ? true : undefined,
  };
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={calculatorLabelClassName}>
        {label}
      </label>
      {choices.length ? (
        <select
          {...inputProps}
          className={calculatorSelectClassName}
          value={selected < 0 ? "" : String(selected)}
          onChange={(event) =>
            onChange(
              event.currentTarget.value === ""
                ? undefined
                : choices[Number(event.currentTarget.value)]?.[0],
            )
          }
        >
          <option value="">Sem resposta</option>
          {choices.map(([option, title], index) => (
            <option key={JSON.stringify(option)} value={index}>
              {title}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...inputProps}
          className={calculatorInputClassName}
          inputMode={numeric ? "decimal" : undefined}
          value={raw}
          onChange={(event) => {
            const text = event.currentTarget.value;
            setRaw(text);
            if (!text.trim()) {
              onFormatError?.(false);
              onChange(undefined);
            } else if (numeric) {
              const parsed = parseUnambiguousFiniteNumber(text);
              onFormatError?.(parsed.ambiguous || parsed.value === null);
              onChange(parsed.value ?? undefined);
            } else if (type === "array" || type === "object") {
              const structured = parseStructuredField(text, type);
              onFormatError?.(structured === undefined);
              onChange(structured);
            } else {
              onFormatError?.(false);
              onChange(text);
            }
          }}
        />
      )}
      {formatError ? (
        <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-clinical-danger-ink">
          {formatError}
        </p>
      ) : null}
      {description ? (
        <p id={`${id}-help`} className="mt-1 text-sm">
          {description}
        </p>
      ) : null}
    </div>
  );
}

function parseStructuredField(text: string, type: "array" | "object") {
  try {
    const schema = type === "array" ? arrayValue : objectValue;
    const parsed = Schema.decodeUnknownOption(schema)(JSON.parse(text));
    return Option.isSome(parsed) ? parsed.value : undefined;
  } catch {
    return undefined;
  }
}
