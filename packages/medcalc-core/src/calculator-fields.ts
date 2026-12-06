import type { JsonValue } from "@medsuite/contracts/shared";
import type { PartialScoreCard, ScoreProposalCard } from "@medsuite/contracts/medcalc/extraction";

export type CalculatorInputs = Readonly<Record<string, JsonValue>>;
export type InputShape = Readonly<Record<string, unknown>>;

function isInputShape(value: unknown): value is InputShape {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function shape(value: unknown): InputShape {
  return isInputShape(value) ? value : {};
}

function strings(values: unknown): string[] {
  return Array.isArray(values)
    ? values.filter((value): value is string => typeof value === "string")
    : [];
}

function shapes(values: unknown): InputShape[] {
  return Array.isArray(values) ? values.map(shape) : [];
}

function alternativeBranches(value: unknown, input?: InputShape) {
  const branches = shapes(value);
  if (!input) return branches;
  const compatible = branches.filter((branch) => matchesPresentConstraints(branch, input));
  return compatible.length ? compatible : branches;
}

export function fieldSchemas(schema: InputShape, input?: InputShape): [string, InputShape][] {
  const conditional =
    !input || !schema.if
      ? [schema.then, schema.else]
      : [conditionApplies(shape(schema.if), input) ? schema.then : schema.else];
  const branches = [
    ...shapes(schema.allOf),
    ...alternativeBranches(schema.oneOf, input),
    ...alternativeBranches(schema.anyOf, input),
    ...conditional.filter(isInputShape),
  ];
  return [
    ...Object.entries(shape(schema.properties)).flatMap(([id, rule]): [string, InputShape][] =>
      isInputShape(rule) ? [[id, rule]] : [],
    ),
    ...branches.flatMap((branch) => fieldSchemas(branch, input)),
  ];
}

function conditionApplies(condition: InputShape, input: InputShape): boolean {
  return (
    matchesPresentConstraints(condition, input) &&
    inputRequirements(condition, input).missing.size === 0
  );
}

function matchesPresentConstraints(schema: InputShape, input: InputShape): boolean {
  return Object.entries(shape(schema.properties)).every(([id, rule]) => {
    if (!Object.hasOwn(input, id)) return true;
    if (rule === false) return false;
    const field = shape(rule);
    const value = input[id];
    if ("const" in field && field.const !== value) return false;
    if (Array.isArray(field.enum) && !field.enum.includes(value)) return false;
    if (typeof value === "number") {
      if (typeof field.minimum === "number" && value < field.minimum) return false;
      if (typeof field.exclusiveMinimum === "number" && value <= field.exclusiveMinimum)
        return false;
      if (typeof field.maximum === "number" && value > field.maximum) return false;
      if (typeof field.exclusiveMaximum === "number" && value >= field.exclusiveMaximum)
        return false;
    }
    return matchesPresentConstraints(field, shape(value));
  });
}

function inputRequirements(schema: InputShape, input: InputShape) {
  const required = new Set(strings(schema.required));
  for (const [id, dependents] of Object.entries(shape(schema.dependentRequired))) {
    if (Object.hasOwn(input, id)) for (const key of strings(dependents)) required.add(key);
  }
  const missing = new Set([...required].filter((id) => !Object.hasOwn(input, id)));
  for (const [id, rule] of Object.entries(shape(schema.properties))) {
    if (Object.hasOwn(input, id) && inputRequirements(shape(rule), shape(input[id])).missing.size)
      missing.add(id);
  }
  const include = (branch: { required: Set<string>; missing: Set<string> }) => {
    for (const id of branch.required) required.add(id);
    for (const id of branch.missing) missing.add(id);
  };
  for (const branch of shapes(schema.allOf)) include(inputRequirements(branch, input));
  for (const alternatives of [schema.oneOf, schema.anyOf]) {
    const branches = alternativeBranches(alternatives, input).map((rule) =>
      inputRequirements(rule, input),
    );
    const complete = branches.filter((branch) => branch.missing.size === 0);
    for (const branch of complete.length ? complete : branches) include(branch);
  }
  if (schema.if) {
    const condition = shape(schema.if);
    const applies = conditionApplies(condition, input);
    include(inputRequirements(shape(applies ? schema.then : schema.else), input));
  }
  return { required, missing };
}

// PHQ-9 accepts incomplete input to expose item-nine safety warnings, but
// the total must not be presented until all nine symptom answers are known.
export function scoreProposalInputSchema(calculatorId: string, schema: InputShape): InputShape {
  if (calculatorId !== "phq-9") return schema;
  return {
    ...schema,
    required: fieldSchemas(schema)
      .map(([id]) => id)
      .filter((id) => id !== "functionalImpact"),
  };
}

export function missingInputs(schema: InputShape, input: InputShape) {
  return [...inputRequirements(schema, input).missing];
}

export function knownInputs(fields: ScoreProposalCard["fields"]): CalculatorInputs {
  return Object.fromEntries(
    Object.entries(fields).flatMap(([id, field]) =>
      field.state === "Missing" ? [] : [[id, field.state === "Confirmed" ? field.value : false]],
    ),
  );
}

export function reviewScoreInputs(
  card: PartialScoreCard,
  schema: InputShape,
  draft: CalculatorInputs,
) {
  const evidence = { sourceKind: "clinician_input", sourceId: card.proposalId } as const;
  const answers = Object.fromEntries(
    Object.entries(draft).map(([id, value]) => [
      id,
      value === false
        ? ({ state: "ExplicitlyDenied", evidence } as const)
        : ({ state: "Confirmed", value, evidence } as const),
    ]),
  );
  return reviewScoreFields(card, schema, answers);
}

export function reviewScoreFields(
  card: PartialScoreCard,
  schema: InputShape,
  submitted: PartialScoreCard["fields"],
) {
  const answers = Object.entries(submitted).filter(
    ([id, field]) => card.fields[id]?.state === "Missing" && field.state !== "Missing",
  );
  const input = { ...knownInputs(card.fields), ...knownInputs(Object.fromEntries(answers)) };
  const proposalSchema = scoreProposalInputSchema(card.calculatorId, schema);
  const { required, missing } = inputRequirements(proposalSchema, input);
  const fields = { ...card.fields };
  for (const [id, field] of answers) if (required.has(id)) fields[id] = field;
  const values = knownInputs(fields);
  return {
    fields,
    values,
    missing: missingInputs(proposalSchema, values),
    editable: Object.keys(card.fields).filter(
      (id) => card.fields[id]?.state === "Missing" && (required.has(id) || missing.has(id)),
    ),
  };
}
