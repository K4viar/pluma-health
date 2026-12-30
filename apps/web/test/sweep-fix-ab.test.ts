import { expect, test } from "bun:test";
import { groupWarnings } from "../src/features/agenda/schedule-conflicts";

test("identical schedule conflicts collapse with their count", () => {
  expect(
    groupWarnings([
      { kind: "appointment", message: "Já existe um agendamento nesse horário." },
      { kind: "appointment", message: "Já existe um agendamento nesse horário." },
      { kind: "block", message: "Horário bloqueado." },
    ]),
  ).toEqual([
    { label: "Já existe um agendamento nesse horário.", count: 2 },
    { label: "Horário bloqueado.", count: 1 },
  ]);
});
