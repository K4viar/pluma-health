import { Result, Schema } from "effect";
import { formValidationIssues } from "./validation-issues";

import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";
import {
  isAmbiguousThousandsGrouping,
  parseFiniteNumber,
} from "@pluma/medcalc-core/shared/lib/numbers";
import type { SimpleCalculatorField } from "./fields";
import type { FormInputIssue, FormInputResult } from "./formInputResult";
import { readFormDate, type SimpleFormState } from "./simpleForm";

export type ParsedFormValues = Readonly<Record<string, string | number | boolean | undefined>>;

export interface SchemaFormOptions {
  optionalFields?: readonly string[];
  numericSelects?: readonly string[];
  numericSelectSentinels?: Readonly<Record<string, readonly string[]>>;
  booleanSelects?: readonly string[];
  integerFields?: readonly string[];
  digitOnlyFields?: readonly string[];
  context?: Readonly<Record<string, unknown>>;
  mapInput?: (values: ParsedFormValues) => unknown;
  fieldPaths?: Readonly<Record<string, string>>;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || (typeof value === "string" && value.trim() === "");
}

function isNumberDraft(value: string): boolean {
  return /^[+-]?(?:[.,]|\d+[.,]|\d+(?:[.,]\d+)?[eE][+-]?)?$/.test(value.trim());
}

export function parseSchemaForm<TInput>(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
  schema: Schema.Decoder<TInput>,
  options: SchemaFormOptions = {},
): FormInputResult<TInput> {
  const values: Record<string, string | number | boolean | undefined> = {};
  const issues: FormInputIssue[] = [];
  const fieldMessages = new Map<string, string[]>();
  const formErrors: string[] = [];
  const fieldsByName = new Map(fields.map((field) => [field.name, field]));
  const lexicalErrorNames = new Set<string>();
  const ambiguousNumericFields: { field: SimpleCalculatorField; thousandsValue: number }[] = [];
  let hasInvalid = false;
  let hasIncomplete = false;

  function record(
    name: string | undefined,
    code: string,
    message: string,
    isIncomplete: boolean,
    path?: string[],
  ) {
    issues.push({ path: path ?? (name ? [name] : []), code, message });
    if (isIncomplete) hasIncomplete = true;
    else hasInvalid = true;
    if (name && fieldsByName.has(name)) {
      const messages = fieldMessages.get(name) ?? [];
      if (!messages.includes(message)) messages.push(message);
      fieldMessages.set(name, messages);
    } else if (!formErrors.includes(message)) formErrors.push(message);
  }

  for (const field of fields) {
    const raw = form[field.name];
    if (isEmpty(raw)) {
      values[field.name] = undefined;
      const policy =
        field.kind === "checkbox" || field.kind === "yes-no" ? field.booleanPolicy : undefined;
      if (
        policy === "required-explicit" ||
        (policy !== "optional-unknown" && !options.optionalFields?.includes(field.name))
      ) {
        lexicalErrorNames.add(field.name);
        record(
          field.name,
          "required",
          field.kind === "checkbox"
            ? "confirme a presença ou ausência deste fator."
            : "preencha este campo.",
          true,
        );
      }
      continue;
    }

    let value: string | number | boolean | undefined;
    let error: string | undefined;
    let isIncomplete = false;
    if (field.kind === "checkbox") {
      if (typeof raw === "boolean") value = raw;
      else error = "confirme a presença ou ausência deste fator.";
    } else if (field.kind === "yes-no") {
      if (raw === "yes" || raw === "no") value = raw === "yes";
      else error = "selecione Sim ou Não.";
    } else if (field.kind === "select") {
      if (typeof raw !== "string" || !field.options.some((option) => option.value === raw)) {
        error = "selecione uma das opções disponíveis.";
      } else if (options.numericSelects?.includes(field.name)) {
        value = options.numericSelectSentinels?.[field.name]?.includes(raw)
          ? raw
          : (parseFiniteNumber(raw) ?? undefined);
        if (value === undefined) error = "selecione uma categoria numérica válida.";
      } else if (options.booleanSelects?.includes(field.name)) {
        if (raw === "yes" || raw === "no") value = raw === "yes";
        else error = "selecione Sim ou Não.";
      } else value = raw;
    } else if (field.kind === "text") {
      if (typeof raw === "string") value = raw.trim();
      else error = "informe um texto válido.";
    } else if (field.kind === "datetime-local") {
      if (typeof raw === "string" && parseLocalDateTime(raw)) value = raw;
      else error = "informe data e hora válidas.";
    } else if (field.kind === "date") {
      value = readFormDate(form, field.name) ?? undefined;
      if (value === undefined) error = "informe uma data válida.";
    } else if (field.kind === "number" || field.kind === "integer") {
      value = typeof raw === "string" ? (parseFiniteNumber(raw) ?? undefined) : undefined;
      if (value === undefined) {
        isIncomplete = typeof raw === "string" && isNumberDraft(raw);
        error = isIncomplete ? "conclua o número informado." : "informe um número válido.";
      } else if (
        (options.integerFields?.includes(field.name) && !Number.isInteger(value)) ||
        (options.digitOnlyFields?.includes(field.name) &&
          (typeof raw !== "string" || !/^\d+$/.test(raw.trim())))
      ) {
        error = "informe um número inteiro.";
      } else if (typeof raw === "string" && isAmbiguousThousandsGrouping(raw)) {
        const thousandsValue = Number(raw.trim().replace(/\./g, ""));
        if (
          Number.isFinite(thousandsValue) &&
          (field.max === undefined || thousandsValue <= field.max)
        ) {
          ambiguousNumericFields.push({ field, thousandsValue });
        }
      }
    }
    values[field.name] = value;
    if (error) {
      lexicalErrorNames.add(field.name);
      record(field.name, isIncomplete ? "incomplete_input" : "invalid_input", error, isIncomplete);
    }
  }

  const decode = Schema.decodeUnknownResult(schema, { errors: "all", reportInput: true });
  const rawInput = options.mapInput ? options.mapInput(values) : { ...values, ...options.context };
  for (const { field, thousandsValue } of ambiguousNumericFields) {
    const probeValues = { ...values, [field.name]: thousandsValue };
    const probeInput = options.mapInput
      ? options.mapInput(probeValues)
      : { ...probeValues, ...options.context };
    const probeParsed = decode(probeInput);
    const thousandsRejectedByField =
      Result.isFailure(probeParsed) &&
      formValidationIssues(probeParsed.failure.issue).some((issue) => {
        const mapped =
          options.fieldPaths?.[issue.path.map(String).join(".")] ?? issue.path.map(String)[0];
        return (
          mapped === field.name &&
          (issue.code === "too_big" || issue.code === "too_small" || issue.code === "invalid_type")
        );
      });
    if (!thousandsRejectedByField) {
      lexicalErrorNames.add(field.name);
      record(
        field.name,
        "invalid_input",
        "Formato ambíguo: não use ponto para milhar (ex.: digite 1234 ou use vírgula para decimais, como 1,234).",
        false,
      );
    }
  }
  const parsed = decode(rawInput);
  if (Result.isFailure(parsed)) {
    for (const issue of formValidationIssues(parsed.failure.issue)) {
      const { path } = issue;
      const name = options.fieldPaths?.[path.join(".")] ?? path[0];
      if (name && lexicalErrorNames.has(name)) {
        issues.push({ path, code: issue.code, message: issue.message });
        continue;
      }
      const isIncomplete =
        name && fieldsByName.has(name) ? isEmpty(form[name]) : hasIncomplete && !hasInvalid;
      record(name, issue.code, issue.displayMessage, isIncomplete, path);
    }
  }

  const fieldErrors = Object.fromEntries(
    [...fieldMessages].map(([name, messages]) => [
      name,
      `${fieldsByName.get(name)?.label}: ${messages.join(" ")}`,
    ]),
  );
  if (Result.isSuccess(parsed) && !hasInvalid && !hasIncomplete) {
    return { input: parsed.success, status: "valid", fieldErrors: {}, formErrors: [], issues: [] };
  }
  return {
    input: null,
    status: hasInvalid ? "invalid" : "incomplete",
    fieldErrors,
    formErrors,
    issues,
  };
}
