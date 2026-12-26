import { describe, expect, it } from "bun:test";
import { humanizeValue, snapshotChanges } from "../src/humanize-value";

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
