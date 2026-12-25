import { describe, expect, it } from "bun:test";
import { humanizeValue, snapshotChanges } from "../src/humanize-value";
import { outsideReference } from "../src/lab-reference";

describe("humanized clinical values (F-28)", () => {
  it("never renders raw JSON for objects, arrays or booleans", () => {
    expect(humanizeValue({ valor: 120, unidade: "mmHg" })).toBe("valor: 120 · unidade: mmHg");
    expect(humanizeValue(["a", "b"])).toBe("a, b");
    expect(humanizeValue(true)).toBe("Sim");
    expect(humanizeValue(null)).toBe("Não informado");
    expect(humanizeValue([])).toBe("Nenhum item");
  });

  it("lists only changed snapshot fields, before → after", () => {
    expect(
      snapshotChanges({ nome: "Ana", dose: 5 }, { nome: "Ana", dose: 10, via: "oral" }),
    ).toEqual([
      { key: "dose", before: "5", after: "10" },
      { key: "via", before: "Não informado", after: "oral" },
    ]);
  });
});

describe("lab out-of-reference highlight (F-35)", () => {
  it("marks outside only for unambiguous ranges with matching unit", () => {
    expect(outsideReference(120, "mg/dL", "70 - 99 mg/dL")).toBe(true);
    expect(outsideReference(80, "mg/dL", "70 a 99")).toBe(false);
    expect(outsideReference(250, "mg/dL", "< 200 mg/dL")).toBe(true);
    expect(outsideReference(30, "mg/dL", "> 40")).toBe(true);
    expect(outsideReference(5.5, "%", "4,0 - 5,6 %")).toBe(false);
  });

  it("refuses to guess: free text, unit mismatch, censored or qualitative", () => {
    expect(outsideReference(120, "mg/dL", "ver laudo")).toBeNull();
    expect(outsideReference(120, "mmol/L", "70 - 99 mg/dL")).toBeNull();
    expect(outsideReference(120, null, "70 - 99 mg/dL")).toBeNull();
    expect(
      outsideReference({ kind: "censored", operator: "<", threshold: 5 }, "mg/dL", "70 - 99"),
    ).toBeNull();
    expect(outsideReference("positivo", null, "negativo")).toBeNull();
    expect(outsideReference(120, "mg/dL", null)).toBeNull();
  });
});
