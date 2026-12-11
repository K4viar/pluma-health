import { Effect, Schema } from "effect";
import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
  parseSchemaForm,
  readFormDate,
  readFormInteger,
  readFormNumber,
  readFormSelect,
  readFormYesNo,
  readOptionalFormDate,
  readOptionalFormInteger,
  readOptionalFormNumber,
  readOptionalFormSelect,
  readOptionalFormYesNo,
  readRequiredFormBooleans,
  readRequiredFormNumbers,
  readRequiredFormYesNos,
  type SimpleCalculatorField,
  type SimpleFormState,
} from "@pluma/medcalc-presentation";
import { CalculatorFormStatus } from "./CalculatorFormStatus";
import { getFormStatusItems } from "./formStatus";

const fields: SimpleCalculatorField[] = [
  { kind: "number", name: "first", label: "Primeiro", unit: "u", min: 999 },
  { kind: "integer", name: "second", label: "Segundo" },
  { kind: "yes-no", name: "confirmed", label: "Confirmação" },
];
const schema = Schema.Struct({
  first: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(2)).check(Schema.isLessThanOrEqualTo(8)),
  second: Schema.Finite.check(Schema.isInt(), Schema.isLessThanOrEqualTo(3)),
  confirmed: Schema.Boolean,
});
const complete = { first: "4,5", second: "2", confirmed: "no" };

describe("calculator form parsing and status contracts", () => {
  it("parses schema-backed forms, comma decimals, numeric selects, optional blanks, dates and refinements without mutating raw input", () => {
    const form = Object.freeze({ ...complete });
    expect(parseSchemaForm(form, fields, schema).input).toEqual({
      first: 4.5,
      second: 2,
      confirmed: false,
    });
    expect(form.first).toBe("4,5");

    const mixedFields: SimpleCalculatorField[] = [
      {
        kind: "select",
        name: "component",
        label: "Componente",
        options: [
          { value: "1", label: "Um" },
          { value: "2", label: "Dois" },
          { value: "not-testable", label: "Não testável" },
        ],
      },
    ];
    const mixedSchema = Schema.Struct({
      component: Schema.Union([
        Schema.Literal(1),
        Schema.Literal(2),
        Schema.Literal("not-testable"),
      ]),
    });
    const options = {
      numericSelects: ["component"],
      numericSelectSentinels: { component: ["not-testable"] },
    };
    expect(parseSchemaForm({ component: "1" }, mixedFields, mixedSchema, options).input).toEqual({
      component: 1,
    });
    expect(
      parseSchemaForm({ component: "not-testable" }, mixedFields, mixedSchema, options).input,
    ).toEqual({ component: "not-testable" });
    expect(parseSchemaForm({ component: "" }, mixedFields, mixedSchema, options).status).toBe(
      "incomplete",
    );
    expect(parseSchemaForm({ component: "3" }, mixedFields, mixedSchema, options).status).toBe(
      "invalid",
    );
    expect(
      parseSchemaForm({ component: "not-testable" }, mixedFields, mixedSchema, {
        numericSelects: ["component"],
      }).input,
    ).toBeNull();

    const optional = Schema.Struct({ first: Schema.optional(Schema.Finite) });
    expect(
      parseSchemaForm({}, fields.slice(0, 1), optional, { optionalFields: ["first"] }).input,
    ).toEqual({ first: undefined });
    expect(
      parseSchemaForm({ first: "bad" }, fields.slice(0, 1), optional, { optionalFields: ["first"] })
        .input,
    ).toBeNull();

    const nested = Schema.Struct({
      part: Schema.Struct({ value: Schema.Finite.check(Schema.isLessThanOrEqualTo(3)) }),
    });
    const nestedResult = parseSchemaForm({ first: "4" }, fields.slice(0, 1), nested, {
      mapInput: (values) => ({ part: { value: values["first"] } }),
      fieldPaths: { "part.value": "first" },
    });
    expect(nestedResult.fieldErrors["first"]).toContain("menor ou igual a 3");
    expect(nestedResult.issues?.[0]?.path).toEqual(["part", "value"]);

    const relational = schema.check(
      Schema.makeFilter((input) =>
        [
          input.first > input.second
            ? undefined
            : { path: ["first"], issue: "Primeiro deve superar o segundo." },
          input.confirmed
            ? undefined
            : { path: [], issue: "A confirmação é necessária para este contexto." },
        ].filter((issue) => issue !== undefined),
      ),
    );
    const refined = parseSchemaForm({ ...complete, first: "2" }, fields, relational);
    expect(refined.fieldErrors["first"]).toContain("Primeiro deve superar o segundo.");
    expect(refined.formErrors).toContain("A confirmação é necessária para este contexto.");
    expect(refined.issues).toEqual([
      { path: ["first"], code: "custom", message: "Primeiro deve superar o segundo." },
      { path: [], code: "custom", message: "A confirmação é necessária para este contexto." },
    ]);

    const dateFields: SimpleCalculatorField[] = [{ kind: "date", name: "date", label: "Data" }];
    const dateSchema = Schema.Struct({ date: Schema.String });
    expect(parseSchemaForm({ date: "2026-02-31" }, dateFields, dateSchema).status).toBe("invalid");
    expect(parseSchemaForm({ date: "2026-02-28" }, dateFields, dateSchema).input).toEqual({
      date: "2026-02-28",
    });
  });

  it("distinguishes incomplete numeric drafts, malformed values, out-of-scope answers and unconfirmed booleans", () => {
    for (const draft of ["-", "+", ".", "-.", "2e", "2e-"]) {
      const result = parseSchemaForm({ ...complete, first: draft }, fields, schema);
      expect(result.input).toBeNull();
      expect(result.status).toBe("incomplete");
      expect(result.fieldErrors["first"]).toContain("conclua");
    }
    for (const malformed of ["abc", "1e309", "2,3,4", "--2"]) {
      expect(parseSchemaForm({ ...complete, first: malformed }, fields, schema).status).toBe(
        "invalid",
      );
    }

    const mixed = parseSchemaForm({ first: "", second: "abc" }, fields, schema);
    expect(mixed.status).toBe("invalid");
    expect(Object.keys(mixed.fieldErrors).toSorted()).toEqual(["confirmed", "first", "second"]);

    const bounds = parseSchemaForm({ ...complete, first: "9", second: "3.5" }, fields, schema);
    expect(bounds.fieldErrors["first"]).toContain("menor ou igual a 8");
    expect(bounds.fieldErrors["second"]).toBe("Segundo: informe um número inteiro.");
    const unsafe = parseSchemaForm({ ...complete, second: "1e100" }, fields, schema);
    expect(unsafe.fieldErrors["second"]).toBe(
      "Segundo: revise o valor informado. informe um valor menor ou igual a 3.",
    );

    const scopeFields: SimpleCalculatorField[] = [
      { kind: "yes-no", name: "isEligible", label: "Elegibilidade" },
    ];
    const scopeSchema = Schema.Struct({ isEligible: Schema.Literal(true) });
    expect(parseSchemaForm({ isEligible: "no" }, scopeFields, scopeSchema)).toMatchObject({
      input: null,
      status: "invalid",
    });
    expect(parseSchemaForm({}, scopeFields, scopeSchema).status).toBe("incomplete");

    const checkboxFields: SimpleCalculatorField[] = [
      { kind: "checkbox", name: "factor", label: "Fator" },
    ];
    const checkboxSchema = Schema.Struct({
      factor: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
    });
    expect(parseSchemaForm({}, checkboxFields, checkboxSchema).input).toBeNull();
    expect(parseSchemaForm({ factor: false }, checkboxFields, checkboxSchema).input).toEqual({
      factor: false,
    });
  });

  it("reads primitive form fields without turning blanks or invalid strings into defaults", () => {
    const form: SimpleFormState = {
      blank: "",
      decimal: "12,5",
      integer: "12",
      invalid: "abc",
      select: "female",
      yes: "yes",
      no: "no",
      date: "2026-05-21",
      invalidDate: "2026-02-31",
      checked: true,
      unchecked: false,
    };

    expect(readFormNumber(form, "decimal")).toBe(12.5);
    expect(readFormNumber(form, "blank")).toBeNull();
    expect(readOptionalFormNumber(form, "blank")).toBeUndefined();
    expect(readOptionalFormNumber({ ...form, invalid: "1e309" }, "invalid")).toBeNull();
    expect(readRequiredFormNumbers(form, ["decimal", "integer"] as const)).toEqual({
      decimal: 12.5,
      integer: 12,
    });
    expect(readRequiredFormNumbers(form, ["decimal", "blank"] as const)).toBeNull();

    expect(readFormInteger(form, "integer")).toBe(12);
    expect(readFormInteger(form, "decimal")).toBeNull();
    expect(readOptionalFormInteger(form, "blank")).toBeUndefined();
    expect(readOptionalFormInteger(form, "decimal")).toBeNull();

    expect(readFormSelect(form, "select", ["male", "female"] as const)).toBe("female");
    expect(readOptionalFormSelect(form, "blank", ["male", "female"] as const)).toBeUndefined();
    expect(readFormYesNo(form, "yes")).toBe(true);
    expect(readFormYesNo(form, "no")).toBe(false);
    expect(readOptionalFormYesNo(form, "blank")).toBeUndefined();
    expect(readRequiredFormYesNos(form, ["yes", "no"] as const)).toEqual({ yes: true, no: false });
    expect(readRequiredFormYesNos(form, ["yes", "blank"] as const)).toBeNull();
    expect(readRequiredFormBooleans(form, ["checked", "unchecked"] as const)).toEqual({
      checked: true,
      unchecked: false,
    });
    expect(readRequiredFormBooleans(form, ["checked", "missing"] as const)).toBeNull();

    expect(readFormDate(form, "date")).toBe("2026-05-21");
    expect(readFormDate(form, "invalidDate")).toBeNull();
    expect(readOptionalFormDate(form, "blank")).toBeUndefined();
  });

  it("deduplicates form status evidence, separates missing from invalid, and preserves confirmation copy", () => {
    const active = [
      { name: "a", label: "A" },
      { name: "b", label: "B" },
    ];
    expect(
      getFormStatusItems(
        active,
        "form",
        [
          { path: ["a"], code: "required", message: "" },
          { path: ["a"], code: "invalid_type", message: "" },
          { path: ["b"], code: "incomplete_input", message: "" },
          { path: ["inactive"], code: "required", message: "" },
        ],
        [],
      ),
    ).toEqual([
      { controlId: "form-a", label: "A", kind: "missing" },
      { controlId: "form-b", label: "B", kind: "invalid" },
    ]);

    expect(
      getFormStatusItems(
        active,
        "form",
        [{ path: ["nested", "value"], code: "too_small", message: "bad" }],
        ["b"],
        { a: "preencha este campo", b: "bad", inactive: "bad" },
      ),
    ).toEqual([
      { controlId: "form-a", label: "A", kind: "invalid" },
      { controlId: "form-b", label: "B", kind: "missing" },
    ]);

    const html = renderToStaticMarkup(
      <CalculatorFormStatus
        state="invalid"
        items={[
          { controlId: "a", label: "A", kind: "missing" },
          { controlId: "a", label: "A", kind: "missing" },
          { controlId: "b", label: "B", kind: "invalid" },
        ]}
      />,
    );
    expect(html).toContain("1 pendente");
    expect(html).toContain("1 para revisar");

    const confirmation = renderToStaticMarkup(
      <CalculatorFormStatus state="awaiting-confirmation" items={[]} />,
    );
    expect(confirmation).toContain("Revise e confirme as respostas para ver o resultado.");
    expect(confirmation).not.toContain("pendente");
  });
});
