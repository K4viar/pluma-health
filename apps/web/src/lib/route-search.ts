import { calendarDateSchema } from "@pluma/contracts/shared";
import { Effect, Option, Schema, SchemaGetter } from "effect";

function optionalSearchField<S extends Schema.Constraint>(schema: S) {
  return Schema.optional(schema).pipe(
    Schema.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  );
}

const flagParam = optionalSearchField(
  Schema.Literals([1, "1", true]).pipe(
    Schema.decodeTo(Schema.Literal(1), {
      decode: SchemaGetter.transform(() => 1 as const),
      encode: SchemaGetter.passthroughSupertype(),
    }),
  ),
);
const idParam = optionalSearchField(Schema.String.check(Schema.isBetweenCodePoints(1, 120)));
const toggleParam = optionalSearchField(Schema.Literals([0, 1, "0", "1"]));

const agendaSearchSchema = Schema.Struct({
  date: optionalSearchField(calendarDateSchema),
  status: optionalSearchField(
    Schema.Literals(["scheduled", "in_progress", "completed", "cancelled", "no_show"]),
  ),
  new: flagParam,
  patientId: idParam,
});

const patientDetailSearchSchema = Schema.Struct({
  tab: optionalSearchField(
    Schema.Literals([
      "resumo",
      "linha",
      "consulta",
      "receitas",
      "exames",
      "atestados",
      "revisoes",
      "cadastro",
    ]),
  ),
  encounterId: idParam,
  record: idParam,
  capture: optionalSearchField(Schema.Literals(["audio", "screen", "qr", "1", 1])),
  info: toggleParam,
  review: toggleParam,
});

const librarySearchSchema = Schema.Struct({
  section: optionalSearchField(
    Schema.Literals(["protocols", "templates", "letterheads", "prompts", "memories", "knowledge"]),
  ),
  new: optionalSearchField(Schema.Literals(["document-template", "knowledge-base"])),
});

const pendingSearchSchema = Schema.Struct({
  patientId: idParam,
  tab: optionalSearchField(Schema.Literals(["pending", "returns"])),
});
const patientsSearchSchema = Schema.Struct({ new: flagParam });
const settingsSearchSchema = Schema.Struct({
  resource: Schema.optionalKey(
    Schema.Literals(["assistant", "transcription", "ocr", "scores", "deidentification"]),
  ),
  section: optionalSearchField(Schema.String.check(Schema.isBetweenCodePoints(1, 80))),
});
const assistantSearchSchema = Schema.Struct({
  threadId: idParam,
  promptId: idParam,
  patientId: idParam,
  consultationId: idParam,
  new: flagParam,
});

function searchParser<A extends object>(
  schema: Schema.Decoder<A>,
): (search: unknown) => Partial<A> {
  const decode = Schema.decodeUnknownOption(schema);
  return (search: unknown) => Option.getOrElse(decode(search), () => ({}));
}

export const parseAgendaSearch = searchParser(agendaSearchSchema);
export const parsePatientDetailSearch = searchParser(patientDetailSearchSchema);
export const parseLibrarySearch = searchParser(librarySearchSchema);
export const parsePendingSearch = searchParser(pendingSearchSchema);
export const parsePatientsSearch = searchParser(patientsSearchSchema);
export const parseSettingsSearch = searchParser(settingsSearchSchema);
export const parseAssistantSearch = searchParser(assistantSearchSchema);
