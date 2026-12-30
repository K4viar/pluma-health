import { describe, expect, it } from "bun:test";
import { composeDateValue, displayDateValue, pickerSeed } from "../src/date-field-value";

describe("native date/time field values (F-38)", () => {
  it("displays Brazilian format while keeping stored machine formats", () => {
    expect(displayDateValue("2027-01-15", "date")).toBe("15/01/2027");
    expect(displayDateValue("14:30", "time")).toBe("14:30");
    expect(displayDateValue("2027-01-15 14:30", "datetime-space")).toBe("15/01/2027 às 14:30");
    expect(displayDateValue("2027-01-15T14:30", "datetime-t")).toBe("15/01/2027 às 14:30");
    expect(displayDateValue("2027-01-15T14:30:00-03:00", "datetime-offset", 180)).toBe(
      "15/01/2027 às 14:30",
    );
    expect(displayDateValue("2027-01-15T17:30:00.000Z", "datetime-offset", 180)).toBe(
      "15/01/2027 às 14:30",
    );
    expect(displayDateValue("2027-01-16T00:30:00.000Z", "datetime-offset", 180)).toBe(
      "15/01/2027 às 21:30",
    );
    expect(pickerSeed("2027-01-15T17:30:00.000Z", "datetime-offset", 180)).toEqual({
      year: 2027,
      month: 1,
      day: 15,
      hour: 14,
      minute: 30,
    });
    expect(pickerSeed("2027-01-16T00:30:00.000Z", "datetime-offset", 180)).toEqual({
      year: 2027,
      month: 1,
      day: 15,
      hour: 21,
      minute: 30,
    });
    expect(displayDateValue("", "date")).toBe("");
  });

  it("never reformats an unparseable or impossible value into another date", () => {
    expect(displayDateValue("2027-02-30", "date")).toBe("2027-02-30");
    expect(displayDateValue("amanha", "date")).toBe("amanha");
    expect(pickerSeed("2027-02-30", "date")).toBeNull();
  });

  it("seeds the picker from the current value", () => {
    expect(pickerSeed("1990-05-02", "date")).toMatchObject({ year: 1990, month: 5, day: 2 });
    expect(pickerSeed("09:05", "time")).toMatchObject({ hour: 9, minute: 5 });
    expect(pickerSeed("", "datetime-t")).toBeNull();
  });

  it("composes each stored format, including the device offset", () => {
    const parts = { year: 2027, month: 1, day: 15, hour: 14, minute: 30 };
    expect(composeDateValue(parts, "date", 180)).toBe("2027-01-15");
    expect(composeDateValue(parts, "time", 180)).toBe("14:30");
    expect(composeDateValue(parts, "datetime-space", 180)).toBe("2027-01-15 14:30");
    expect(composeDateValue(parts, "datetime-t", 180)).toBe("2027-01-15T14:30");
    // getTimezoneOffset() = 180 in America/Sao_Paulo (UTC-3).
    expect(composeDateValue(parts, "datetime-offset", 180)).toBe("2027-01-15T14:30:00-03:00");
    expect(composeDateValue(parts, "datetime-offset", -330)).toBe("2027-01-15T14:30:00+05:30");
  });
});
