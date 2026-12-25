import { describe, expect, it } from "bun:test";
import {
  DEFAULT_CLINICAL_MACROS,
  DEFAULT_EDITOR_PREFERENCES,
  normalizeMacroTrigger,
} from "../src/lib/editor-preferences";

describe("editor preferences", () => {
  it("defaults to the regular editor density and visible word count", () => {
    expect(DEFAULT_EDITOR_PREFERENCES).toEqual({
      fontSize: "normal",
      lineHeight: "normal",
      readingWidth: "full",
      showWordCount: true,
    });
  });

  it("keeps the four built-in expansions", () => {
    expect(DEFAULT_CLINICAL_MACROS.map(({ trigger, text }) => [trigger, text])).toEqual([
      [";id", "Identificação:"],
      [";motivo", "Motivo:"],
      [";ef", "Exame físico:"],
      [";conduta", "Conduta:"],
    ]);
    expect(DEFAULT_CLINICAL_MACROS.every(({ builtin }) => builtin)).toBe(true);
    expect(new Set(DEFAULT_CLINICAL_MACROS.map(({ id }) => id)).size).toBe(4);
  });

  it("normalizes shortcuts to a single semicolon and valid lowercase characters", () => {
    expect(normalizeMacroTrigger("  ;;Néuro-2_X!  ")).toBe(";neuro-2_x");
    expect(normalizeMacroTrigger("  MOTIVO  ")).toBe(";motivo");
    expect(normalizeMacroTrigger(" ; ! ")).toBe(";");
    expect(normalizeMacroTrigger(";neuro-2_x")).toBe(";neuro-2_x");
  });
});
