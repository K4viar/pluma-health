import { expect, test } from "bun:test";
import { Schema } from "effect";
import { createPresentationCatalog } from "@pluma/medcalc-presentation/registry";
import { getLeanCatalog } from "@pluma/medcalc-core/lean/index";
import { specializedFieldHints } from "@pluma/medcalc-presentation/native-form";
import {
  precedingBhutaniSample,
  readTrend,
  replaceMeasurement,
  validateTrendDraft,
} from "../src/screens/medcalc/measurement-history";
import { calculatorEngine } from "../src/screens/medcalc/engine";
import {
  buildInput,
  compileForm,
  fieldHints,
  pediatricAgeGroup,
  pediatricFields,
  type FieldNode,
} from "../src/screens/medcalc/form";

test("all engine instruments compile without automatically selecting clinical findings", async () => {
  const catalog = createPresentationCatalog(await getLeanCatalog());
  expect(catalog.length).toBeGreaterThan(150);
  await Promise.all(
    catalog.map(async ({ descriptor, renderer }) => {
      const form = compileForm(
        descriptor.inputSchema,
        fieldHints(
          descriptor.id,
          renderer.kind === "specialized" ? undefined : await renderer.loadForm(),
          descriptor.inputSchema,
        ),
      );
      if (renderer.kind === "specialized")
        expect(specializedFieldHints[descriptor.id]?.length ?? 0).toBeGreaterThan(0);
      expect(buildInput(form, {}).input).toBeNull();
    }),
  );
});

test("invalid choice indices and numeric values outside engine limits are blocked", () => {
  const form = compileForm(
    {
      type: "object",
      required: ["score", "selected"],
      properties: {
        score: { type: "integer", minimum: 0, maximum: 10 },
        selected: { type: "boolean" },
      },
    },
    [],
  );
  expect(buildInput(form, { "/score": "11", "/selected": "0" }).input).toBeNull();
  expect(buildInput(form, { "/score": "5", "/selected": "99" }).input).toBeNull();
  expect(buildInput(form, { "/score": "5", "/selected": "1" }).input).toEqual({
    score: 5,
    selected: false,
  });
});

const findField = (node: FieldNode, name: string) =>
  node.kind === "object" ? node.fields.find((field) => field.name === name)?.node : undefined;

test("pediatric GCS renders age-dependent descriptions from the canonical descriptor", async () => {
  const entry = (await getLeanCatalog()).calculators.find(({ id }) => id === "glasgow-pediatrica");
  if (!entry) throw new Error("Pediatric GCS descriptor missing");
  const root = compileForm(entry.inputSchema, fieldHints(entry.id, undefined));
  expect(findField(root, "ageMonths")?.kind).toBe("number");
  expect(pediatricAgeGroup(entry.inputSchema, "-1")).toBeUndefined();
  expect(pediatricAgeGroup(entry.inputSchema, "60")).toBeUndefined();
  expect(findField(pediatricFields(root, entry.inputSchema, undefined), "verbal")).toBeUndefined();
  const infant = findField(pediatricFields(root, entry.inputSchema, "12"), "verbal");
  const child = findField(pediatricFields(root, entry.inputSchema, "30"), "verbal");
  if (infant?.kind !== "choice" || child?.kind !== "choice")
    throw new Error("Missing verbal scale");
  expect(infant.options[0]?.label).toContain("balbucia");
  expect(child.options[0]?.label).toContain("orientada");
  expect(infant.options.map(({ value }) => value)).toEqual(child.options.map(({ value }) => value));
});

test("presentation hints cannot add scalar values forbidden by the engine", () => {
  const root = compileForm(
    {
      type: "object",
      required: ["measureType"],
      properties: { measureType: { type: "string", enum: ["bst"] } },
    },
    fieldHints("neonatal-bilirubin", undefined),
  );
  if (root.kind !== "object") throw new Error("Missing form");
  const field = root.fields[0]?.node;
  if (field?.kind !== "choice") throw new Error("Missing measurement choice");
  expect(field.options.map(({ value }) => value)).toEqual(["bst"]);
});

test("Bhutani history retains the screening specimen when entering follow-up or correcting its collection time", () => {
  const screen = { id: "screen", type: "bst", ageHours: 36, value: 14, unit: "mg/dL" } as const;
  const followUp = readTrend({ id: "trend", type: "bst", age: "48", value: "5,0" });
  if (!followUp) throw new Error("Expected a valid follow-up measurement");
  const records = [
    { sample: screen, draft: {} },
    { sample: followUp, draft: null },
  ];
  const input = { protocol: "bhutani", ageHours: 36, bilirubinTotal: 14 };
  expect(precedingBhutaniSample(records, null, input)).toBeNull();
  expect(
    precedingBhutaniSample(records, null, { ...input, ageHours: 48, bilirubinTotal: 5 }),
  ).toEqual(screen);
  expect(precedingBhutaniSample(records, "screen", { ...input, ageHours: 50 })).toEqual(followUp);
  expect(precedingBhutaniSample(records, "screen", { ...input, ageHours: 48 })).toBeNull();
  const draft = {
    "/option/ageHours": "36",
    "/option/bilirubinTotal": "14",
    "/option/cohortConfirmed": "0",
    "/option/ga": "38",
  };
  expect(replaceMeasurement(draft, Object.keys(draft), followUp)).toEqual({
    "/option/ageHours": "48",
    "/option/bilirubinTotal": "5",
    "/option/ga": "38",
  });
  expect(readTrend({ id: "trend", type: null, age: "48", value: "5" })).toBeNull();
});

test("nullable controls retain the difference between absent, false and explicitly unknown", () => {
  const root = compileForm(
    {
      type: "object",
      required: ["finding"],
      properties: {
        finding: { anyOf: [{ type: "boolean" }, { type: "null" }] },
        referenceDate: { anyOf: [{ type: "string", format: "date" }, { type: "null" }] },
      },
    },
    [],
  );
  expect(buildInput(root, {}).input).toBeNull();
  expect(buildInput(root, {}).candidate).toEqual({});
  expect(buildInput(root, { "/finding": "1" }).input).toEqual({ finding: false });
  expect(buildInput(root, { "/finding": "2" }).input).toEqual({ finding: null });
  expect(buildInput(root, { "/finding": "0", "/referenceDate": "" }).input).toEqual({
    finding: true,
  });
  expect(buildInput(root, { "/finding": "0", "/referenceDate": "2026-01-30" }).input).toEqual({
    finding: true,
    referenceDate: "2026-01-30",
  });
});

test("technical chart operations stay behind controls while clinical assessment modes remain selectable", async () => {
  const catalog = await getLeanCatalog();
  for (const id of ["bmi-universal", "neonatal-bilirubin"]) {
    const entry = catalog.calculators.find((item) => item.id === id);
    if (!entry) throw new Error("Instrument missing: " + id);
    const root = compileForm(entry.inputSchema, fieldHints(id, undefined, entry.inputSchema));
    if (root.kind !== "variant") throw new Error("Clinical modes missing: " + id);
    expect(root.options.length).toBeGreaterThan(1);
    const operations = root.options.flatMap((option) => {
      if (option.kind !== "object") return [];
      const field = option.fields.find((item) => item.name === "operation")?.node;
      return field?.kind === "fixed" ? [field.value] : [];
    });
    for (const operation of ["chart", "catalog", "applicability"])
      expect(operations).not.toContain(operation);
    if (id === "bmi-universal") expect(operations).toContain("prepregnancy");
    expect(new Set(root.options.map((option) => option.label)).size).toBe(root.options.length);
  }
});

test("QTc exposes mutually exclusive FC/RR variants and bilirubin history enforces engine bounds and ambiguous formats", async () => {
  const qtc = (await getLeanCatalog()).calculators.find(({ id }) => id === "qtc");
  if (!qtc) throw new Error("QTc missing");
  const root = compileForm(qtc.inputSchema, fieldHints("qtc", undefined, qtc.inputSchema));
  if (root.kind !== "variant") throw new Error("QTc should compile as exclusive variants");
  expect(root.options).toHaveLength(2);
  const optionFields = root.options.map((opt) =>
    opt.kind === "object" ? opt.fields.map(({ name }) => name) : [],
  );
  expect(optionFields[0]).toContain("heartRate");
  expect(optionFields[0]).not.toContain("rrMs");
  expect(optionFields[1]).toContain("rrMs");
  expect(optionFields[1]).not.toContain("heartRate");

  // Ambiguous thousands error takes precedence over min/integer validation on QTc heartRate
  const qtcDraft = buildInput(root, { "": "0", "/option/heartRate": "1.200" });
  expect(qtcDraft.input).toBeNull();
  expect(qtcDraft.errors["/option/heartRate"]).toContain("separador de milhar");

  // Bilirubin trend history matches Lean & Web bounds (0..60 mg/dL, 0..359 h, no ambiguous thousands)
  expect(validateTrendDraft({ id: "t1", type: "bst", age: "24", value: "0" }).sample).toMatchObject(
    {
      ageHours: 24,
      value: 0,
    },
  );
  const ambiguous = validateTrendDraft({ id: "t2", type: "bst", age: "24", value: "1.200" });
  expect(ambiguous.sample).toBeNull();
  expect(ambiguous.errors.value).toContain("separador de milhar");
  const overMax = validateTrendDraft({ id: "t3", type: "bst", age: "360", value: "61" });
  expect(overMax.sample).toBeNull();
  expect(overMax.errors.age).toContain("359");
  expect(overMax.errors.value).toContain("60");
});

test("Android calculator engine rejects mismatched calculatorId and inconsistent catalog counts", async () => {
  const engine = calculatorEngine({
    origin: "https://clinic.local",
    request: async (path, schema) => {
      const payload =
        path === "/api/medcalc/calculators"
          ? {
              apiVersion: "1.0.0",
              engineVersion: "1.0.0",
              engineRuntime: "lean-native",
              count: 2,
              calculators: [],
            }
          : {
              apiVersion: "1.0.0",
              ok: true,
              engineRuntime: "lean-native",
              count: 1,
              results: [
                {
                  index: 0,
                  status: 200,
                  ok: true,
                  calculatorId: "cage",
                  clinicalVersion: "1.0.0",
                  engineVersion: "1.0.0",
                  engineRuntime: "lean-native",
                  verification: {
                    status: "compiled-only",
                    provenProperties: [],
                    unverifiedScope: [],
                  },
                  value: {},
                },
              ],
            };
      return Schema.decodeUnknownSync(schema)(payload);
    },
  });
  await expect(engine.loadCatalog(new AbortController().signal)).rejects.toThrow("inconsistente");
  await expect(engine.evaluate("qtc", {}, new AbortController().signal)).rejects.toThrow(
    "não corresponde",
  );
  await expect(engine.evaluate("cage", {}, new AbortController().signal, "2.0.0")).rejects.toThrow(
    "versão",
  );
});
