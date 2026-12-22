import { Effect, Option, Schema } from "effect";
import { calculatorCategorySchema, calculatorIntents } from "./contracts";

// Route search parsing stays free of the calculator catalog so the app shell
// can validate MedCalc URLs without downloading every instrument's metadata.
// Catalog-backed validation lives in ./hubReturn, loaded with the hub.
function optionalSearchField<S extends Schema.Top>(schema: S) {
  const optional = Schema.optional(schema);
  return optional.pipe(
    Schema.catchDecoding<typeof optional>(() => Effect.succeed(Option.some(undefined))),
  );
}

export const hubSearchSchema = Schema.Struct({
  q: optionalSearchField(Schema.String.check(Schema.isMaxCodePoints(200))),
  category: optionalSearchField(calculatorCategorySchema),
  intent: optionalSearchField(Schema.Literals(calculatorIntents)),
  view: optionalSearchField(Schema.Literals(["all", "favorites", "recent"])),
});
export type HubSearch = typeof hubSearchSchema.Type;
export const parseHubSearch = Schema.decodeUnknownSync(hubSearchSchema);

const calculatorSearchSchema = Schema.Struct({
  tool: Schema.optional(
    Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(100)),
  ),
});

const decodeCalculatorSearch = Schema.decodeUnknownOption(calculatorSearchSchema);
export function parseCalculatorSearch(input: unknown): typeof calculatorSearchSchema.Type {
  return Option.getOrElse(decodeCalculatorSearch(input), () => ({}));
}

export interface HubReturn {
  search: HubSearch;
  entryKey: string;
  origin?: "frequent" | undefined;
}

declare module "@tanstack/history" {
  interface HistoryState {
    hubReturn?: HubReturn | undefined;
  }
}
