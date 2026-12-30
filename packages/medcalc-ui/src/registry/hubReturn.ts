import { Option, Schema } from "effect";
import { CATALOG_BY_KEY } from "./catalog";
import { hubSearchSchema, type HubReturn } from "./searchParams";

const hubReturnSchema = Schema.Struct({
  search: hubSearchSchema,
  entryKey: Schema.String.check(Schema.makeFilter((key) => CATALOG_BY_KEY.has(key))),
  origin: Schema.optional(Schema.Literal("frequent")),
});
const decodeHubReturn = Schema.decodeUnknownOption(hubReturnSchema);
export function parseHubReturn(value: unknown): HubReturn | undefined {
  return Option.getOrUndefined(decodeHubReturn(value));
}
