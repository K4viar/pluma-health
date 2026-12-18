const versions = [
  [19, 7, 1, []],
  [34, 10, 1, [6, 18]],
  [55, 15, 1, [6, 22]],
  [80, 20, 1, [6, 26]],
  [108, 26, 1, [6, 30]],
  [136, 18, 2, [6, 34]],
  [156, 20, 2, [6, 22, 38]],
  [194, 24, 2, [6, 24, 42]],
  [232, 30, 2, [6, 26, 46]],
  [274, 18, 4, [6, 28, 50]],
  [324, 20, 4, [6, 30, 54]],
  [370, 24, 4, [6, 32, 58]],
  [428, 26, 4, [6, 34, 62]],
  [461, 30, 4, [6, 26, 46, 66]],
  [523, 22, 6, [6, 26, 48, 70]],
  [589, 24, 6, [6, 26, 50, 74]],
  [647, 28, 6, [6, 30, 54, 78]],
  [721, 30, 6, [6, 30, 56, 82]],
  [795, 28, 7, [6, 30, 58, 86]],
  [861, 28, 8, [6, 34, 62, 90]],
  [932, 28, 8, [6, 28, 50, 72, 94]],
  [1006, 28, 9, [6, 26, 50, 74, 98]],
  [1094, 30, 9, [6, 30, 54, 78, 102]],
  [1174, 30, 10, [6, 28, 54, 80, 106]],
  [1276, 26, 12, [6, 32, 58, 84, 110]],
  [1370, 28, 12, [6, 30, 58, 86, 114]],
  [1468, 30, 12, [6, 34, 62, 90, 118]],
  [1531, 30, 13, [6, 26, 50, 74, 98, 122]],
  [1631, 30, 14, [6, 30, 54, 78, 102, 126]],
  [1735, 30, 15, [6, 26, 52, 78, 104, 130]],
  [1843, 30, 16, [6, 30, 56, 82, 108, 134]],
  [1955, 30, 17, [6, 34, 60, 86, 112, 138]],
  [2071, 30, 18, [6, 30, 58, 86, 114, 142]],
  [2191, 30, 19, [6, 34, 62, 90, 118, 146]],
  [2306, 30, 19, [6, 30, 54, 78, 102, 126, 150]],
  [2434, 30, 20, [6, 24, 50, 76, 102, 128, 154]],
  [2566, 30, 21, [6, 28, 54, 80, 106, 132, 158]],
  [2702, 30, 22, [6, 32, 58, 84, 110, 136, 162]],
  [2812, 30, 24, [6, 26, 54, 82, 110, 138, 166]],
  [2956, 30, 25, [6, 30, 58, 86, 114, 142, 170]],
] as const;

function fieldMultiply(a: number, b: number): number {
  let product = 0;
  while (b) {
    if (b & 1) product ^= a;
    a <<= 1;
    if (a & 0x100) a ^= 0x11d;
    b >>>= 1;
  }
  return product;
}

function interleave(data: number[], eccLength: number, blockCount: number): number[] {
  let generator = [1];
  for (let root = 1; generator.length <= eccLength; root = fieldMultiply(root, 2)) {
    const next = [...generator, 0];
    for (const [i, coefficient] of generator.entries())
      next[i + 1] = (next[i + 1] ?? 0) ^ fieldMultiply(coefficient, root);
    generator = next;
  }

  let offset = 0;
  const shortLength = Math.floor(data.length / blockCount);
  const shortCount = blockCount - (data.length % blockCount);
  const blocks = Array.from({ length: blockCount }, (_, i) => {
    const length = shortLength + Number(i >= shortCount);
    const block = data.slice(offset, offset + length);
    offset += length;
    const remainder = [...block, ...Array<number>(eccLength).fill(0)];
    for (let j = 0; j < length; j++) {
      const leading = remainder[j] ?? 0;
      for (const [k, coefficient] of generator.entries())
        remainder[j + k] = (remainder[j + k] ?? 0) ^ fieldMultiply(coefficient, leading);
    }
    return { block, ecc: remainder.slice(length) };
  });
  const result: number[] = [];
  for (let i = 0; i <= shortLength; i++)
    for (const { block } of blocks) if (i < block.length) result.push(block[i] ?? 0);
  for (let i = 0; i < eccLength; i++) for (const { ecc } of blocks) result.push(ecc[i] ?? 0);
  return result;
}

const masks = [
  (x: number, y: number) => (x + y) % 2 === 0,
  (_x: number, y: number) => y % 2 === 0,
  (x: number) => x % 3 === 0,
  (x: number, y: number) => (x + y) % 3 === 0,
  (x: number, y: number) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function linePenalty(line: boolean[]): number {
  let penalty = 0;
  let color = false;
  let length = 0;
  const runs: number[] = [];
  for (const bit of line) {
    if (bit !== color) {
      runs.push(length);
      color = bit;
      length = 0;
    }
    length++;
    if (length === 5) penalty += 3;
    else if (length > 5) penalty++;
  }
  runs.push(length);
  if (color) runs.push(0);
  for (let i = 1; i + 5 < runs.length; i += 2) {
    const unit = runs[i] ?? 0;
    if (
      runs[i + 1] !== unit ||
      runs[i + 2] !== 3 * unit ||
      runs[i + 3] !== unit ||
      runs[i + 4] !== unit
    )
      continue;
    const before = i === 1 ? line.length : (runs[i - 1] ?? 0);
    const after = i + 5 === runs.length - 1 ? line.length : (runs[i + 5] ?? 0);
    if (before >= 4 * unit && after >= unit) penalty += 40;
    if (after >= 4 * unit && before >= unit) penalty += 40;
  }
  return penalty;
}

function maskPenalty(matrix: boolean[][]): number {
  const size = matrix.length;
  let penalty = 0;
  let dark = 0;
  for (const [y, row] of matrix.entries()) {
    penalty += linePenalty(row) + linePenalty(matrix.map((line) => line[y] === true));
    const previous = matrix[y - 1];
    for (const [x, bit] of row.entries()) {
      dark += Number(bit);
      if (previous && bit === previous[x] && bit === row[x - 1] && bit === previous[x - 1])
        penalty += 3;
    }
  }
  const total = size * size;
  return penalty + 10 * Math.floor(Math.abs(dark * 20 - total * 10) / total);
}

function bch(value: number, polynomial: number, degree: number): number {
  let remainder = value;
  for (let i = 0; i < degree; i++)
    remainder = (remainder << 1) ^ ((remainder >>> (degree - 1)) & 1 ? polynomial : 0);
  return (value << degree) | remainder;
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const utf8 = bytes.some((byte) => byte >= 128);
  const versionIndex = versions.findIndex(
    ([capacity], index) =>
      bytes.length * 8 + (index < 9 ? 12 : 20) + (utf8 ? 12 : 0) <= capacity * 8,
  );
  const parameters = versions[versionIndex];
  if (!parameters) throw new RangeError("O texto excede a capacidade do QR Code.");
  const version = versionIndex + 1;
  const [capacity, eccLength, blockCount, centers] = parameters;
  const bits: number[] = [];
  const append = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  const ECI_MODE = 0b0111;
  const UTF8_ECI_ASSIGNMENT = 26;
  const BYTE_MODE = 0b0100;
  if (utf8) {
    append(ECI_MODE, 4);
    append(UTF8_ECI_ASSIGNMENT, 8);
  }
  append(BYTE_MODE, 4);
  append(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) append(byte, 8);
  append(0, Math.min(4, capacity * 8 - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    data.push(bits.slice(i, i + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
  for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 ? 0x11 : 0xec);
  const codewords = interleave(data, eccLength, blockCount);

  const size = 17 + 4 * version;
  const modules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);
  const place = (x: number, y: number, dark: boolean) => {
    const index = y * size + x;
    modules[index] = Number(dark);
    reserved[index] = 1;
  };
  for (let i = 0; i < size; i++) {
    place(6, i, i % 2 === 0);
    place(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) place(x, y, distance !== 2 && distance !== 4);
      }
    }
  }
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cx === 6 && (cy === 6 || cy === size - 7)) || (cy === 6 && cx === size - 7)) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++)
          place(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  const drawFormat = (mask: number) => {
    const format = bch(8 | mask, 0x537, 10) ^ 0x5412;
    const bit = (i: number) => Boolean((format >>> i) & 1);
    for (let i = 0; i < 6; i++) place(8, i, bit(i));
    place(8, 7, bit(6));
    place(8, 8, bit(7));
    place(7, 8, bit(8));
    for (let i = 9; i < 15; i++) place(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) place(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) place(8, size - 15 + i, bit(i));
    place(8, size - 8, true);
  };
  drawFormat(0);
  if (version >= 7) {
    const versionBits = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      const dark = Boolean((versionBits >>> i) & 1);
      place(a, b, dark);
      place(b, a, dark);
    }
  }

  let bitIndex = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) {
      const y = upward ? size - 1 - i : i;
      for (const x of [right, right - 1]) {
        const index = y * size + x;
        if (reserved[index] || bitIndex >= codewords.length * 8) continue;
        modules[index] = ((codewords[bitIndex >>> 3] ?? 0) >>> (7 - (bitIndex % 8))) & 1;
        bitIndex++;
      }
    }
    upward = !upward;
  }
  let best: boolean[][] = [];
  let lowest = Infinity;
  for (const [maskIndex, mask] of masks.entries()) {
    drawFormat(maskIndex);
    const candidate = Array.from({ length: size }, (_, y) =>
      Array.from({ length: size }, (_column, x) => {
        const index = y * size + x;
        return Boolean(modules[index]) !== (!reserved[index] && mask(x, y));
      }),
    );
    const penalty = maskPenalty(candidate);
    if (penalty < lowest) {
      best = candidate;
      lowest = penalty;
    }
  }
  return best;
}

export function qrMatrixToSvgPath(matrix: boolean[][]): { size: number; path: string } {
  const quietZone = 4;
  const path: string[] = [];
  for (const [y, row] of matrix.entries()) {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (row[x]) x++;
      path.push(`M${start + quietZone} ${y + quietZone}h${x - start}v1h-${x - start}z`);
    }
  }
  return { size: matrix.length + 2 * quietZone, path: path.join("") };
}
