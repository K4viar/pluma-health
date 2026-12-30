import { describe, expect, it } from "bun:test";
import { Utf8TextDecoder, Utf8TextEncoder } from "../src/utf8-polyfill";

describe("Android UTF-8 TextEncoder/TextDecoder polyfill", () => {
  it("round-trips ASCII, pt-BR accents, symbols, and 4-byte emoji", () => {
    const encoder = new Utf8TextEncoder();
    const decoder = new Utf8TextDecoder("utf-8", { fatal: true });
    const sample = "Avaliação clínica: SpO₂ 98%, PaCO₂ 40 mmHg — coração ❤️🩺";
    const encoded = encoder.encode(sample);
    expect(encoded).toEqual(new TextEncoder().encode(sample));
    expect(decoder.decode(encoded)).toBe(sample);
  });

  it("handles streaming chunks split mid-sequence without losing characters", () => {
    const encoder = new Utf8TextEncoder();
    const decoder = new Utf8TextDecoder("utf-8", { fatal: true });
    const sample = "Prescrição: dipirona 1g — 🩺";
    const bytes = encoder.encode(sample);
    let output = "";
    for (let index = 0; index < bytes.length; index += 1) {
      output += decoder.decode(bytes.subarray(index, index + 1), { stream: true });
    }
    output += decoder.decode(undefined, { stream: false });
    expect(output).toBe(sample);
  });

  it("rejects overlong, surrogate, out-of-range, and truncated UTF-8 when fatal", () => {
    const fatal = new Utf8TextDecoder("utf-8", { fatal: true });
    expect(() => fatal.decode(new Uint8Array([0xc0, 0xaf]))).toThrow(TypeError);
    expect(() => fatal.decode(new Uint8Array([0xed, 0xa0, 0x80]))).toThrow(TypeError);
    expect(() => fatal.decode(new Uint8Array([0xf4, 0x90, 0x80, 0x80]))).toThrow(TypeError);
    expect(() => fatal.decode(new Uint8Array([0xe2, 0x82]))).toThrow(TypeError);

    const lenient = new Utf8TextDecoder();
    expect(lenient.decode(new Uint8Array([0xef, 0xbb, 0xbf, 0x6f, 0x6b]))).toBe("ok");
    expect(lenient.decode(new Uint8Array([0xff, 0x61]))).toBe("\ufffda");
  });

  it("replaces lone UTF-16 surrogates with U+FFFD on encode", () => {
    const encoder = new Utf8TextEncoder();
    expect(encoder.encode("\ud800")).toEqual(new Uint8Array([0xef, 0xbf, 0xbd]));
    expect(encoder.encode("\udc00")).toEqual(new Uint8Array([0xef, 0xbf, 0xbd]));
  });
});
