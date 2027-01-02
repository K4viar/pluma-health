import { describe, expect, test } from "bun:test";
import { csvCell, formatCsvDocument, formatCsvRow } from "../src/csv";
import { formatCpf, isMaskedCpf, maskCpf } from "../src/patient-display";

describe("csv", () => {
  test("prefixes spreadsheet formula triggers and escapes quotes and newlines safely", () => {
    expect(csvCell("Maria Silva")).toBe('"Maria Silva"');
    expect(csvCell('Ana "Bia"')).toBe('"Ana ""Bia"""');
    expect(csvCell('linha 1\nlinha "2", fim')).toBe('"linha 1\nlinha ""2"", fim"');
    expect(csvCell("=CMD|' /C calc'!A0")).toBe(`"'=CMD|' /C calc'!A0"`);
    expect(csvCell("+1+1")).toBe(`"'+1+1"`);
    expect(csvCell("-2+3")).toBe(`"'-2+3"`);
    expect(csvCell("@SUM(A1:A2)")).toBe(`"'@SUM(A1:A2)"`);
    expect(csvCell("|cmd")).toBe(`"'|cmd"`);
    expect(csvCell("  =HYPERLINK()")).toBe(`"'  =HYPERLINK()"`);
    expect(csvCell("\t=1")).toBe(`"'\t=1"`);
    expect(csvCell("\r\n=1")).toBe(`"'\r\n=1"`);
  });

  test("formats rows and documents with CRLF and optional UTF-8 BOM", () => {
    expect(formatCsvRow(["Paciente", "=1+1"])).toBe(`"Paciente","'=1+1"`);
    expect(formatCsvDocument(["Nome", "Obs"], [["Ana", "+ok"]])).toBe(
      `\uFEFF"Nome","Obs"\r\n"Ana","'+ok"`,
    );
    expect(formatCsvDocument(["Nome"], [["Ana"]], false)).toBe(`"Nome"\r\n"Ana"`);
  });
});

describe("patient-display CPF masking", () => {
  test("masks canonical CPF and preserves masked CPF in formatCpf", () => {
    const masked = maskCpf("12345678901");
    expect(masked).toBe("***.456.789-**");
    expect(isMaskedCpf(masked)).toBe(true);
    expect(maskCpf(masked)).toBe(masked);
    expect(formatCpf(masked)).toBe(masked);
    expect(formatCpf("12345678901")).toBe("123.456.789-01");
  });
});
