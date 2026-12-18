import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clampWindowStateToDisplays,
  minimumSizeForWorkArea,
  readWindowState,
  roundWindowBounds,
  writeWindowState,
} from "../src/window-state";

const defaults = { width: 1360, height: 860, isMaximized: false };
const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
const secondary = { workArea: { x: -1600, y: 40, width: 1600, height: 900 } };

describe("window state file", () => {
  let directory: string;
  let filePath: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "pluma-window-state-"));
    filePath = join(directory, "window-state.json");
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  test("returns defaults when the state file is missing", () => {
    expect(readWindowState(filePath)).toEqual(defaults);
  });

  test("creates the parent directory and round-trips maximized state and normal bounds", () => {
    const nestedPath = join(directory, "profile", "window-state.json");
    const saved = { x: -1450, y: 80, width: 1120, height: 760, isMaximized: true };
    writeWindowState(nestedPath, saved);
    expect(readWindowState(nestedPath)).toEqual(saved);

    writeWindowState(nestedPath, defaults);
    expect(readWindowState(nestedPath)).toEqual(defaults);
  });

  test.each([
    "{",
    "null",
    '{"width":-5,"height":800,"isMaximized":false}',
    '{"width":1200.5,"height":800,"isMaximized":false}',
    '{"width":1200,"height":800,"isMaximized":"true"}',
    '{"x":20,"y":"40","width":1200,"height":800,"isMaximized":false}',
    '{"width":1200,"height":800}',
  ])("recovers from invalid state %s", (contents) => {
    writeFileSync(filePath, contents);
    expect(readWindowState(filePath)).toEqual(defaults);
  });
});

describe("window restoration", () => {
  test("restores bounds on an active secondary display with negative coordinates", () => {
    const saved = { x: -1450, y: 80, width: 1120, height: 760, isMaximized: true };
    expect(clampWindowStateToDisplays(saved, [primary, secondary])).toEqual(saved);
  });

  test("clears coordinates for a disconnected monitor and preserves maximization", () => {
    const saved = { x: -3000, y: 80, width: 2400, height: 1800, isMaximized: true };
    expect(clampWindowStateToDisplays(saved, [primary])).toEqual({
      width: 1920,
      height: 1040,
      isMaximized: true,
    });
  });

  test("fits an oversized window inside its active display's work area", () => {
    const saved = { x: -1400, y: 80, width: 1700, height: 1200, isMaximized: false };
    expect(clampWindowStateToDisplays(saved, [primary, secondary])).toEqual({
      x: -1600,
      y: 40,
      width: 1600,
      height: 900,
      isMaximized: false,
    });
  });

  test("brings a partially visible window into the work area", () => {
    const saved = { x: 1800, y: 990, width: 1120, height: 760, isMaximized: false };
    expect(clampWindowStateToDisplays(saved, [primary])).toEqual({
      ...saved,
      x: 800,
      y: 280,
    });
  });

  test("enforces minimum dimensions where they fit", () => {
    expect(
      clampWindowStateToDisplays({ width: 500, height: 400, isMaximized: false }, [primary]),
    ).toEqual({ width: 640, height: 520, isMaximized: false });
  });

  test("fits a work area smaller than the minimum dimensions", () => {
    const small = { workArea: { x: 0, y: 0, width: 560, height: 460 } };
    expect(clampWindowStateToDisplays(defaults, [small])).toEqual({
      width: 560,
      height: 460,
      isMaximized: false,
    });
    expect(minimumSizeForWorkArea(small.workArea)).toEqual({ width: 560, height: 460 });
  });

  test("rounds fractional bounds from scaled displays to valid integers", () => {
    expect(roundWindowBounds({ x: 10.4, y: -20.6, width: 800.2, height: 600.8 })).toEqual({
      x: 10,
      y: -21,
      width: 800,
      height: 601,
    });
  });
});
