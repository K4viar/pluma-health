import { describe, expect, it } from "bun:test";
import { calculatorToneFocusClassName, calculatorToneStyles } from "./styles";

describe("calculator tones (D-51)", () => {
  it("decorative tones render exactly as neutral", () => {
    for (const tone of ["sage", "periwinkle", "rose", "info"] as const) {
      expect(calculatorToneStyles[tone]).toBe(calculatorToneStyles.neutral);
      expect(calculatorToneFocusClassName[tone]).toBe(calculatorToneFocusClassName.neutral);
    }
  });

  it("severity and confirmed-good tones stay distinct from neutral", () => {
    for (const tone of ["warning", "danger", "success"] as const) {
      expect(calculatorToneStyles[tone]).not.toBe(calculatorToneStyles.neutral);
      expect(calculatorToneStyles[tone].note).not.toBe(calculatorToneStyles.neutral.note);
    }
  });

  it("selection is the primary colour in every decorative tone", () => {
    expect(calculatorToneStyles.sage.selected).toContain("bg-clinical-primary");
  });
});
