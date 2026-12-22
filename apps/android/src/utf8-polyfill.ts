const UTF8_LABELS = new Set([
  "utf-8",
  "utf8",
  "unicode-1-1-utf-8",
  "unicode11utf8",
  "unicode20utf8",
  "x-unicode20utf8",
]);

function toUint8Array(input?: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input === undefined) return new Uint8Array(0);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  throw new TypeError("TextDecoder input must be an ArrayBuffer or ArrayBufferView.");
}

export class Utf8TextEncoder {
  readonly encoding = "utf-8";

  encode(input = ""): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < input.length; i += 1) {
      let cp = input.charCodeAt(i);
      if (cp < 0x80) {
        out.push(cp);
      } else if (cp < 0x800) {
        out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp >= 0xd800 && cp <= 0xdbff) {
        const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
          i += 1;
          out.push(
            0xf0 | (cp >> 18),
            0x80 | ((cp >> 12) & 0x3f),
            0x80 | ((cp >> 6) & 0x3f),
            0x80 | (cp & 0x3f),
          );
        } else {
          out.push(0xef, 0xbf, 0xbd);
        }
      } else if (cp >= 0xdc00 && cp <= 0xdfff) {
        out.push(0xef, 0xbf, 0xbd);
      } else {
        out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      }
    }
    return new Uint8Array(out);
  }
}

export class Utf8TextDecoder {
  readonly encoding = "utf-8";
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  #pending = new Uint8Array(0);
  #bomSeen = false;

  constructor(label = "utf-8", options?: { fatal?: boolean; ignoreBOM?: boolean }) {
    const normalized = label.trim().toLowerCase();
    if (!UTF8_LABELS.has(normalized)) {
      throw new RangeError(`Unsupported encoding: ${label}`);
    }
    this.fatal = Boolean(options?.fatal);
    this.ignoreBOM = Boolean(options?.ignoreBOM);
  }

  decode(input?: ArrayBuffer | ArrayBufferView, options?: { stream?: boolean }): string {
    const stream = Boolean(options?.stream);
    const chunk = toUint8Array(input);
    let bytes = chunk;
    if (this.#pending.length > 0) {
      bytes = new Uint8Array(this.#pending.length + chunk.length);
      bytes.set(this.#pending, 0);
      bytes.set(chunk, this.#pending.length);
      this.#pending = new Uint8Array(0);
    }

    const parts: string[] = [];
    const invalid = () => {
      if (this.fatal) {
        this.#pending = new Uint8Array(0);
        if (!stream) this.#bomSeen = false;
        throw new TypeError("Invalid UTF-8 byte sequence.");
      }
      parts.push("\ufffd");
    };

    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i]!;
      if (b0 < 0x80) {
        this.#bomSeen = true;
        parts.push(String.fromCharCode(b0));
        i += 1;
        continue;
      }

      let needed: number;
      let minB1 = 0x80;
      let maxB1 = 0xbf;
      if (b0 >= 0xc2 && b0 <= 0xdf) {
        needed = 2;
      } else if (b0 >= 0xe0 && b0 <= 0xef) {
        needed = 3;
        minB1 = b0 === 0xe0 ? 0xa0 : 0x80;
        maxB1 = b0 === 0xed ? 0x9f : 0xbf;
      } else if (b0 >= 0xf0 && b0 <= 0xf4) {
        needed = 4;
        minB1 = b0 === 0xf0 ? 0x90 : 0x80;
        maxB1 = b0 === 0xf4 ? 0x8f : 0xbf;
      } else {
        this.#bomSeen = true;
        invalid();
        i += 1;
        continue;
      }

      if (i + 1 >= bytes.length) {
        if (stream) {
          this.#pending = bytes.slice(i);
          break;
        }
        this.#bomSeen = true;
        invalid();
        break;
      }

      const b1 = bytes[i + 1]!;
      if (b1 < minB1 || b1 > maxB1) {
        this.#bomSeen = true;
        invalid();
        i += 1;
        continue;
      }

      if (needed === 2) {
        const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        this.#bomSeen = true;
        parts.push(String.fromCharCode(cp));
        i += 2;
        continue;
      }

      if (i + 2 >= bytes.length) {
        if (stream) {
          this.#pending = bytes.slice(i);
          break;
        }
        this.#bomSeen = true;
        invalid();
        break;
      }

      const b2 = bytes[i + 2]!;
      if ((b2 & 0xc0) !== 0x80) {
        this.#bomSeen = true;
        invalid();
        i += 2;
        continue;
      }

      if (needed === 3) {
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        if (!this.#bomSeen && !this.ignoreBOM && cp === 0xfeff) {
          this.#bomSeen = true;
        } else {
          this.#bomSeen = true;
          parts.push(String.fromCharCode(cp));
        }
        i += 3;
        continue;
      }

      if (i + 3 >= bytes.length) {
        if (stream) {
          this.#pending = bytes.slice(i);
          break;
        }
        this.#bomSeen = true;
        invalid();
        break;
      }

      const b3 = bytes[i + 3]!;
      if ((b3 & 0xc0) !== 0x80) {
        this.#bomSeen = true;
        invalid();
        i += 3;
        continue;
      }

      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      this.#bomSeen = true;
      parts.push(String.fromCodePoint(cp));
      i += 4;
    }

    if (!stream) {
      this.#pending = new Uint8Array(0);
      this.#bomSeen = false;
    }
    return parts.join("");
  }
}
