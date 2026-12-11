import { parseFiniteNumber } from "@pluma/medcalc-core/shared/lib/numbers";

export type SimpleFormValue = string | boolean | undefined;
export type SimpleFormState = Record<string, SimpleFormValue>;

export function changeSelectedFormField(
  form: SimpleFormState,
  name: string,
  value: SimpleFormValue,
  clearNames: readonly string[] = [],
): SimpleFormState {
  if (form[name] === value) return form;
  return {
    ...form,
    ...Object.fromEntries(clearNames.map((fieldName) => [fieldName, ""])),
    [name]: value,
  };
}

function readString(form: SimpleFormState, name: string): string {
  const value = form[name];
  return typeof value === "string" ? value : "";
}

function readExplicitBoolean(form: SimpleFormState, name: string): boolean | null {
  const value = form[name];
  return typeof value === "boolean" ? value : null;
}

export function readFormNumber(form: SimpleFormState, name: string): number | null {
  return parseFiniteNumber(readString(form, name));
}

export function readRequiredFormNumbers<TName extends string>(
  form: SimpleFormState,
  names: readonly TName[],
): Record<TName, number> | null {
  const values: Record<string, number> = {};
  for (const name of names) {
    const value = readFormNumber(form, name);
    if (value === null) return null;
    values[name] = value;
  }
  return values;
}

export function readOptionalFormNumber(
  form: SimpleFormState,
  name: string,
): number | null | undefined {
  const raw = readString(form, name).trim();
  return raw.length === 0 ? undefined : parseFiniteNumber(raw);
}

export function readFormInteger(form: SimpleFormState, name: string): number | null {
  const value = readFormNumber(form, name);
  return value !== null && Number.isInteger(value) ? value : null;
}

export function readOptionalFormInteger(
  form: SimpleFormState,
  name: string,
): number | null | undefined {
  const raw = readString(form, name).trim();
  if (raw.length === 0) return undefined;
  const value = parseFiniteNumber(raw);
  return value !== null && Number.isInteger(value) ? value : null;
}

export function readFormString(form: SimpleFormState, name: string): string {
  return readString(form, name);
}

export function readFormSelect<TValue extends string>(
  form: SimpleFormState,
  name: string,
  values: readonly TValue[],
): TValue | null {
  const value = readString(form, name);
  return values.find((option) => option === value) ?? null;
}

export function readOptionalFormSelect<TValue extends string>(
  form: SimpleFormState,
  name: string,
  values: readonly TValue[],
): TValue | undefined {
  return readFormSelect(form, name, values) ?? undefined;
}

export function readFormYesNo(form: SimpleFormState, name: string): boolean | null {
  const value = readString(form, name);
  if (value === "yes") return true;
  if (value === "no") return false;
  return null;
}

export function readRequiredFormYesNos<TName extends string>(
  form: SimpleFormState,
  names: readonly TName[],
): Record<TName, boolean> | null {
  const values: Record<string, boolean> = {};
  for (const name of names) {
    const value = readFormYesNo(form, name);
    if (value === null) return null;
    values[name] = value;
  }
  return values;
}

export function readRequiredFormBooleans<TName extends string>(
  form: SimpleFormState,
  names: readonly TName[],
): Record<TName, boolean> | null {
  const values: Record<string, boolean> = {};
  for (const name of names) {
    const value = readExplicitBoolean(form, name);
    if (value === null) return null;
    values[name] = value;
  }
  return values;
}

export function readOptionalFormYesNo(form: SimpleFormState, name: string): boolean | undefined {
  return readFormYesNo(form, name) ?? undefined;
}

export function readFormDate(form: SimpleFormState, name: string): string | null {
  const value = readString(form, name).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().startsWith(value) ? value : null;
}

export function readOptionalFormDate(form: SimpleFormState, name: string): string | undefined {
  return readFormDate(form, name) ?? undefined;
}

type EmptySelectOptionField = {
  placeholder?: string;
  defaultValue?: string;
};

export function shouldRenderEmptySelectOption(field: EmptySelectOptionField): boolean {
  return (
    field.placeholder !== undefined || field.defaultValue === "" || field.defaultValue === undefined
  );
}

export function getEmptySelectOptionLabel(
  field: Pick<EmptySelectOptionField, "placeholder">,
): string {
  return field.placeholder ?? "Selecione...";
}
