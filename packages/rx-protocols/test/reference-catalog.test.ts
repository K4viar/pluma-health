import { expect, test } from "bun:test";
import { RxProtocol } from "@pluma/contracts/rx/protocol";
import { Schema } from "effect";
import { listProtocols } from "../src";

const overlyGenericKeywords = new Set([
  "dor",
  "febre",
  "tosse",
  "edema",
  "nausea",
  "paciente",
  "tratamento",
  "emergencia",
  "agudo",
  "cronico",
]);

function normalize(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

test("all 132 reference protocols are curated with clean keywords, indications, and preserved safety locks", () => {
  const all = listProtocols();
  const validated = all.filter((protocol) => protocol.issuanceEligible);
  const reference = all.filter((protocol) => protocol.protocolId.startsWith("ref-"));

  expect(validated).toHaveLength(15);
  expect(reference).toHaveLength(132);

  for (const protocol of reference) {
    expect(Schema.is(RxProtocol)(protocol)).toBe(true);
    expect(protocol.issuanceEligible).toBe(false);
    expect(protocol.drugs).toHaveLength(0);
    expect(protocol.version).toBe("reference-v1");
    expect(protocol.keywords.length).toBeGreaterThanOrEqual(3);
    expect(protocol.indications.trim().length).toBeGreaterThan(protocol.name.length);

    for (const keyword of protocol.keywords) {
      expect(keyword.includes(";")).toBe(false);
      expect(overlyGenericKeywords.has(normalize(keyword))).toBe(false);
    }
  }
});

test("emergency and outpatient reference protocols carry accurate clinical classifications", () => {
  const byId = new Map<string, ReturnType<typeof listProtocols>[number]>(
    listProtocols().map((protocol) => [protocol.protocolId, protocol]),
  );

  for (const emergencyId of [
    "ref-anafilaxia",
    "ref-disseccao-aguda-de-aorta",
    "ref-emergencia-hipertensiva",
    "ref-abdome-agudo-hemorragico",
    "ref-abdome-agudo-perfurativo",
    "ref-hemorragia-digestiva-baixa",
    "ref-pancreatite-aguda",
    "ref-fratura-exposta",
    "ref-pneumotorax-e-hemotorax",
    "ref-intoxicacao-por-opioides",
    "ref-acidente-ofidico",
    "ref-cetoacidose-diabetica-na-pediatria",
  ]) {
    const protocol = byId.get(emergencyId);
    expect(protocol?.protocolKind).toBe("emergency_order");
    expect(protocol?.careSetting).toBe("emergency");
    expect(protocol?.issuanceEligible).toBe(false);
  }

  for (const outpatientId of [
    "ref-alergias",
    "ref-escabiose",
    "ref-herpes-zoster",
    "ref-gota",
    "ref-ureterolitiase",
  ]) {
    const protocol = byId.get(outpatientId);
    expect(protocol?.protocolKind).toBe("outpatient_prescription");
    expect(protocol?.issuanceEligible).toBe(false);
  }
});
