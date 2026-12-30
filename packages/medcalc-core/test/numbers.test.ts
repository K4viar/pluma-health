import { describe, expect, it } from "bun:test";
import {
  parseFiniteNumber,
  parsePositiveNumber,
  parseUnambiguousFiniteNumber,
} from "../src/shared/lib/numbers";

describe("numeric draft underflow", () => {
  it("rejects nonzero significands that round to zero, rather than recording a measured zero", () => {
    for (const raw of [
      "1e-999",
      "-1e-999",
      "0,1e-999",
      ".1e-999",
      "+000.001E-999",
      "2e-324",
      "-2e-324",
    ]) {
      expect(parseFiniteNumber(raw), raw).toBeNull();
      expect(parsePositiveNumber(raw), raw).toBeNull();
      expect(parseUnambiguousFiniteNumber(raw), raw).toEqual({ value: null, ambiguous: false });
    }
  });

  it("preserves genuine zero and representable subnormal values", () => {
    for (const [raw, expected] of [
      ["0", 0],
      ["0e-999", 0],
      ["00,0E+999", 0],
      ["-0.0e-999", -0],
      ["5e-324", Number.MIN_VALUE],
      ["-5e-324", -Number.MIN_VALUE],
      ["3e-324", Number.MIN_VALUE],
      ["1.25", 1.25],
    ] as const) {
      expect(parseFiniteNumber(raw), raw).toBe(expected);
      expect(parseUnambiguousFiniteNumber(raw), raw).toEqual({ value: expected, ambiguous: false });
    }
    expect(parsePositiveNumber("5e-324")).toBe(Number.MIN_VALUE);
    expect(parseUnambiguousFiniteNumber("1.200")).toEqual({ value: null, ambiguous: true });
  });
});
