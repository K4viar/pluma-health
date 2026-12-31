import { expect, test } from "bun:test";
import { encodeQrMatrix, qrMatrixToSvgPath } from "../src/qr-svg";

test("selects the smallest fitting version by byte length", () => {
  expect(encodeQrMatrix("a".repeat(17))).toHaveLength(21);
  expect(encodeQrMatrix("é".repeat(9))).toHaveLength(25);
  expect(encodeQrMatrix("a".repeat(2953))).toHaveLength(177);
  expect(() => encodeQrMatrix("a".repeat(2954))).toThrow(RangeError);
});

test("renders a deterministic SVG path with a four-module quiet zone", () => {
  expect(
    qrMatrixToSvgPath([
      [true, true],
      [false, true],
    ]),
  ).toEqual({
    size: 10,
    path: "M4 4h2v1h-2zM5 5h1v1h-1z",
  });
  const url =
    "https://clinica.example.test/capture/52a22575-d10c-4b13-952c-51ba6904a64a?captureToken=";
  for (const token of ["x".repeat(43), "token-_".repeat(50)]) {
    const captureUrl = url + token;
    const qr = encodeQrMatrix(captureUrl);
    const svg = qrMatrixToSvgPath(qr);
    expect(svg.size).toBe(qr.length + 8);
    expect(svg.path.startsWith("M4 4h7v1h-7z")).toBe(true);
    expect(qrMatrixToSvgPath(encodeQrMatrix(captureUrl))).toEqual(svg);
    expect(encodeQrMatrix(captureUrl.slice(0, -1) + "q")).not.toEqual(qr);
  }
});
