import { expect, test } from "bun:test";
import { Schema } from "effect";
import {
  sncrNotificationAllocationSyntaxSchema,
  sncrRetentionAllocationSyntaxSchema,
} from "@pluma/contracts/rx/sncr";
import { missingSncrModelFields, sncrModelReference } from "../src/sncr-models";

test("manual allocation payload checks are exact and do not create a provider or official number", () => {
  const nr = Schema.decodeUnknownSync(sncrNotificationAllocationSyntaxSchema, {
    onExcessProperty: "error",
  });
  const rce = Schema.decodeUnknownSync(sncrRetentionAllocationSyntaxSchema, {
    onExcessProperty: "error",
  });
  // Literal, syntax-only fixtures: not a verified prescriber, business or authority grant.
  const registration = { conselho: "CRM", uf: "SP", documento: "000123456" } as const;
  const notification = { ...registration, receita: "NRB", quantidade: 10 } as const;
  expect(nr(notification)).toEqual(notification);
  expect(nr({ ...notification, quantidade: 50 }).quantidade).toBe(50);
  for (const bad of [
    { receita: "RCE" },
    { quantidade: 9 },
    { quantidade: 51 },
    { quantidade: "10" },
    { quantidade: 12.5 },
    { conselho: "RMS" },
    { uf: "XX" },
    { documento: "1234 SP" },
    { documento: "000" },
    { cnpj: "SYNTHETIC" },
    { authorization: "SYNTHETIC" },
  ])
    expect(() => nr({ ...notification, ...bad })).toThrow();
  const retention = { ...registration, tipo: "RCE", cnpj: "12345678000195" } as const;
  expect(rce(retention)).toEqual(retention);
  expect(rce({ ...retention, tipo: "RET" }).tipo).toBe("RET");
  for (const bad of [
    { tipo: "NRR" },
    { cnpj: "12345678000196" },
    { cnpj: "00000000000000" },
    { quantidade: 1000 },
    { uf: "SP " },
  ])
    expect(() => rce({ ...retention, ...bad })).toThrow();
});

test("official electronic model references have distinct pinned bytes and mandatory field checklists", () => {
  const models = Object.values(sncrModelReference);
  const official = models.filter((model) => "sha256" in model);
  expect(official).toHaveLength(6);
  expect(new Set(official.map((model) => model.sha256)).size).toBe(6);
  for (const model of official) {
    expect(model.sha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(model.source).toMatch(/^https:\/\/www\.gov\.br\/anvisa\//u);
  }
  for (const type of ["NRA", "NRB", "NRB2", "NRR", "NRT", "RCE", "RET"] as const) {
    const fields = sncrModelReference[type].mandatoryFields;
    expect(missingSncrModelFields(type, fields, "required")).toEqual([]);
    expect(missingSncrModelFields(type, [], "required")).toContain("officialNumber");
    expect(
      missingSncrModelFields(
        type,
        fields.filter((field) => field !== "signatureEvidence"),
        "required",
      ),
    ).toContain("signatureEvidence");
    expect(
      missingSncrModelFields(
        type,
        fields.filter((field) => field !== "officialNumber"),
        "transition",
      ),
    ).toEqual(type === "RCE" || type === "RET" ? [] : ["officialNumber"]);
  }
  expect(sncrModelReference.NRR.mandatoryFields).toContain("teratogenicWarning");
  expect(sncrModelReference.NRT.mandatoryFields).toContain("notificationRegistration");
  expect(sncrModelReference.RET.layout).toBe("no_specific_model");
});
