import { describe, expect, test } from "bun:test";
import { calculatorPaletteItems } from "../src/components/command-palette-items";

describe("calculatorPaletteItems", () => {
  test("maps a calculator result to a palette item with its route target", () => {
    expect(
      calculatorPaletteItems([
        {
          entry: {
            key: "sofa",
            name: "SOFA clássico (SOFA-1)",
            calculator: { id: "sofa", name: "SOFA" },
          },
          approximate: false,
        },
      ]),
    ).toEqual([
      {
        id: "calculator-sofa",
        label: "SOFA clássico (SOFA-1)",
        detail: "MedCalc",
        calculatorId: "sofa",
        toolId: undefined,
      },
    ]);
  });

  test("keeps the tool and marks approximate suggestions", () => {
    const [item] = calculatorPaletteItems([
      {
        entry: {
          key: "curb-65/psi",
          name: "PSI",
          calculator: { id: "curb-65", name: "CURB-65 e PSI" },
          tool: { id: "psi" },
        },
        approximate: true,
      },
    ]);
    expect(item?.label).toBe("PSI — sugestão");
    expect(item?.detail).toBe("CURB-65 e PSI");
    expect(item?.calculatorId).toBe("curb-65");
    expect(item?.toolId).toBe("psi");
  });
});
