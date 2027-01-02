import type { JsonValue } from "@pluma/contracts/shared";
import type { PartialScoreCard } from "@pluma/contracts/medcalc/extraction";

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
  if (!matchesPresentConstraints(condition, input)) return false;
  for (const id of strings(condition.required)) {
    if (!Object.hasOwn(input, id)) return false;
  }
  const allOfBranches = shapes(condition.allOf);
  if (allOfBranches.length && !allOfBranches.every((branch) => conditionApplies(branch, input))) {
    return false;
  }
  const anyOfBranches = shapes(condition.anyOf);
  if (anyOfBranches.length && !anyOfBranches.some((branch) => conditionApplies(branch, input))) {
    return false;
  }
  const oneOfBranches = shapes(condition.oneOf);
  if (
    oneOfBranches.length &&
    oneOfBranches.filter((branch) => conditionApplies(branch, input)).length !== 1
  ) {
    return false;
  }
  return inputRequirements(condition, input).missing.size === 0;
}

function isForbiddenPropertySchema(rule: unknown): boolean {
  if (rule === false) return true;
  if (!isInputShape(rule)) return false;
  return "not" in rule && isInputShape(rule.not) && Object.keys(rule.not).length === 0;
}

function matchesPresentConstraints(schema: InputShape, input: InputShape): boolean {
  return Object.entries(shape(schema.properties)).every(([id, rule]) => {
    if (!Object.hasOwn(input, id)) return true;
    if (isForbiddenPropertySchema(rule)) return false;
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
  const conflicts = new Set<string>();
  for (const [id, rule] of Object.entries(shape(schema.properties))) {
    if (Object.hasOwn(input, id)) {
      if (isForbiddenPropertySchema(rule)) {
        conflicts.add(id);
        continue;
      }
      const nested = inputRequirements(shape(rule), shape(input[id]));
      if (nested.missing.size) missing.add(id);
      if (nested.conflicts.size) conflicts.add(id);
    }
  }
  const include = (branch: {
    required: Set<string>;
    missing: Set<string>;
    conflicts: Set<string>;
  }) => {
    for (const id of branch.required) required.add(id);
    for (const id of branch.missing) missing.add(id);
    for (const id of branch.conflicts) conflicts.add(id);
  };
  for (const branch of shapes(schema.allOf)) include(inputRequirements(branch, input));
  const oneOfBranches = alternativeBranches(schema.oneOf, input).map((rule) =>
    inputRequirements(rule, input),
  );
  if (oneOfBranches.length) {
    const complete = oneOfBranches.filter(
      (branch) => branch.missing.size === 0 && branch.conflicts.size === 0,
    );
    if (complete.length === 1) {
      include(complete[0]!);
    } else if (complete.length > 1) {
      const sharedRequired = new Set(
        [...complete[0]!.required].filter((id) =>
          complete.every((branch) => branch.required.has(id)),
        ),
      );
      for (const branch of complete) {
        include(branch);
        for (const id of branch.required) {
          if (!sharedRequired.has(id)) conflicts.add(id);
        }
      }
      if (!conflicts.size) {
        for (const branch of complete) {
          for (const id of branch.required) conflicts.add(id);
        }
      }
    } else {
      for (const branch of oneOfBranches) include(branch);
    }
  }
  const anyOfBranches = alternativeBranches(schema.anyOf, input).map((rule) =>
    inputRequirements(rule, input),
  );
  if (anyOfBranches.length) {
    const complete = anyOfBranches.filter(
      (branch) => branch.missing.size === 0 && branch.conflicts.size === 0,
    );
    for (const branch of complete.length ? complete : anyOfBranches) include(branch);
  }
  if (schema.if) {
    const condition = shape(schema.if);
    const applies = conditionApplies(condition, input);
    include(inputRequirements(shape(applies ? schema.then : schema.else), input));
  }
  return { required, missing, conflicts };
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

export function conflictingInputs(schema: InputShape, input: InputShape) {
  return [...inputRequirements(schema, input).conflicts];
}

export function knownInputs(
  fields: Readonly<
    Record<
      string,
      | { readonly state: "Confirmed"; readonly value: JsonValue }
      | { readonly state: "ExplicitlyDenied" }
      | { readonly state: "Missing" }
    >
  >,
): CalculatorInputs {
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
  const proposalSchema = scoreProposalInputSchema(card.calculatorId, schema);
  const initialConflicts = new Set(conflictingInputs(proposalSchema, knownInputs(card.fields)));
  const answers = Object.entries(submitted).filter(
    ([id, field]) =>
      (card.fields[id]?.state === "Missing" || initialConflicts.has(id)) &&
      field.state !== "Missing",
  );
  const baseInputs: Record<string, JsonValue> = { ...knownInputs(card.fields) };
  if (initialConflicts.size && answers.some(([id]) => initialConflicts.has(id))) {
    for (const id of initialConflicts) delete baseInputs[id];
  }
  const input = { ...baseInputs, ...knownInputs(Object.fromEntries(answers)) };
  const { required, missing, conflicts } = inputRequirements(proposalSchema, input);
  const fields = { ...card.fields };
  if (initialConflicts.size && answers.some(([id]) => initialConflicts.has(id))) {
    const fallbackEvidence = Object.values(card.fields)[0]?.evidence ?? {
      sourceKind: "clinician_input" as const,
      sourceId: card.proposalId,
    };
    for (const id of initialConflicts) {
      fields[id] = {
        state: "Missing",
        evidence: {
          sourceKind: fallbackEvidence.sourceKind,
          sourceId: null,
          checkedSources: fallbackEvidence.checkedSources ?? ["clinician_input"],
        },
      };
    }
  }
  for (const [id, field] of answers) if (required.has(id)) fields[id] = field;
  const values = knownInputs(fields);
  const checked = inputRequirements(proposalSchema, values);
  return {
    fields,
    values,
    missing: [...checked.missing],
    conflicts: [...checked.conflicts],
    editable: Object.keys(card.fields).filter(
      (id) =>
        (card.fields[id]?.state === "Missing" || initialConflicts.has(id)) &&
        (required.has(id) || missing.has(id) || conflicts.has(id) || initialConflicts.has(id)),
    ),
  };
}
