import { expect, test } from "bun:test";
import { encodeQrMatrix, qrMatrixToSvgPath } from "./qr-svg";

test("draws all three finder patterns with light separators", () => {
  const qr = encodeQrMatrix("Pluma Health");
  const finder = ["1111111", "1000001", "1011101", "1011101", "1011101", "1000001", "1111111"];
  for (const [x, y] of [
    [0, 0],
    [14, 0],
    [0, 14],
  ] as const)
    expect(
      qr.slice(y, y + 7).map((row) =>
        row
          .slice(x, x + 7)
          .map(Number)
          .join(""),
      ),
    ).toEqual(finder);
  expect(qr[7]?.slice(0, 8)).toEqual(Array(8).fill(false));
  expect(qr.slice(0, 8).map((row) => row[7])).toEqual(Array(8).fill(false));
});

test("selects the smallest fitting version by byte length", () => {
  expect(encodeQrMatrix("a".repeat(17))).toHaveLength(21);
  expect(encodeQrMatrix("a".repeat(18))).toHaveLength(25);
  expect(encodeQrMatrix("é".repeat(9))).toHaveLength(25);
  expect(encodeQrMatrix("a".repeat(230))).toHaveLength(53);
  expect(encodeQrMatrix("a".repeat(231))).toHaveLength(57);
  expect(encodeQrMatrix("a".repeat(458))).toHaveLength(73);
  expect(encodeQrMatrix("a".repeat(459))).toHaveLength(77);
  expect(encodeQrMatrix("a".repeat(640))).toHaveLength(85);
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
