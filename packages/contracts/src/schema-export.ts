import { JsonSchema, Record, Schema, SchemaRepresentation } from "effect";

function jsonInputType(
  node: SchemaRepresentation.Representation,
): SchemaRepresentation.Representation {
  switch (node._tag) {
    case "Declaration": {
      const [shape] = node.typeParameters;
      return node.annotations?.["additionalProperties"] === false && shape?._tag === "Objects"
        ? jsonInputType({
            ...shape,
            annotations: { ...shape.annotations, additionalProperties: false },
          })
        : node;
    }
    case "Undefined":
    case "Void":
      return { ...node, _tag: "Never" };
    case "Suspend":
      return { ...node, thunk: jsonInputType(node.thunk) };
    case "Union": {
      const [first, ...rest] = node.types
        .filter((type) => type._tag !== "Undefined" && type._tag !== "Void")
        .map(jsonInputType);
      if (!first) return { ...node, _tag: "Never" };
      if (rest.length === 0 && node.checks.length === 0 && !node.annotations) return first;
      return { ...node, types: [first, ...rest] };
    }
    case "Arrays":
      return {
        ...node,
        elements: node.elements.map((element) => ({
          ...element,
          type: jsonInputType(element.type),
        })),
        rest: node.rest.map(jsonInputType),
      };
    case "Objects":
      return {
        ...node,
        propertySignatures: node.propertySignatures.map((property) => ({
          ...property,
          type: jsonInputType(property.type),
        })),
        indexSignatures: node.indexSignatures.map((signature) => ({
          ...signature,
          type: jsonInputType(signature.type),
        })),
      };
    default:
      return node;
  }
}

type JsonSchemaOptions = {
  target?: "jsonSchema7" | "jsonSchema2020-12";
  onExcessProperty?: "ignore" | "error";
  generateDescriptions?: boolean;
};

// Converting an Effect schema walks its whole representation and used to run
// on every model request. Cache by schema identity; callers receive a clone
// so mutating a returned document cannot poison the cache.
const jsonSchemaCache = new WeakMap<
  Schema.Constraint,
  Map<string, ReturnType<typeof buildJsonSchema>>
>();

export function toJsonSchema(schema: Schema.Constraint, options?: JsonSchemaOptions) {
  const key = JSON.stringify(options ?? {});
  const cached = jsonSchemaCache.get(schema)?.get(key);
  if (cached !== undefined) return structuredClone(cached);
  const document = buildJsonSchema(schema, options);
  const byOptions =
    jsonSchemaCache.get(schema) ?? new Map<string, ReturnType<typeof buildJsonSchema>>();
  byOptions.set(key, document);
  jsonSchemaCache.set(schema, byOptions);
  return structuredClone(document);
}

function buildJsonSchema(schema: Schema.Constraint, options?: JsonSchemaOptions) {
  const { representation, references } = Schema.toRepresentation(Schema.toEncoded(schema));
  const document = SchemaRepresentation.toJsonSchemaDocument(
    {
      representation: jsonInputType(representation),
      references: Record.map(references, jsonInputType),
    },
    {
      onExcessProperty: options?.onExcessProperty ?? "error",
      generateDescriptions: options?.generateDescriptions,
      includeAnnotationKey: (key) => ["additionalProperties", "minLength", "pattern"].includes(key),
    },
  );
  if (options?.target === "jsonSchema2020-12") {
    return {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      ...document.schema,
      ...(Object.keys(document.definitions).length ? { $defs: document.definitions } : {}),
    };
  }
  const draft07 = JsonSchema.toDocumentDraft07(document);
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    ...draft07.schema,
    ...(Object.keys(draft07.definitions).length ? { definitions: draft07.definitions } : {}),
  };
}

export function toStandardSchema<S extends Schema.ConstraintDecoder<unknown>>(schema: S) {
  return Schema.toStandardSchemaV1(schema);
}
