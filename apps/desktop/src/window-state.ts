import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Display } from "electron";
import { Schema } from "effect";

const windowStateSchema = Schema.Struct({
  x: Schema.optionalKey(Schema.Int),
  y: Schema.optionalKey(Schema.Int),
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  height: Schema.Int.check(Schema.isGreaterThan(0)),
  isMaximized: Schema.Boolean,
});

export type WindowState = typeof windowStateSchema.Type;

const defaultWindowState: WindowState = { width: 1360, height: 860, isMaximized: false };
const minimumWindowSize = { width: 640, height: 520 };

export function minimumSizeForWorkArea(workArea?: Pick<Display["workArea"], "width" | "height">): {
  readonly width: number;
  readonly height: number;
} {
  return {
    width: Math.max(
      320,
      Math.min(minimumWindowSize.width, Math.round(workArea?.width ?? Infinity)),
    ),
    height: Math.max(
      320,
      Math.min(minimumWindowSize.height, Math.round(workArea?.height ?? Infinity)),
    ),
  };
}

export function roundWindowBounds(bounds: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height)),
  };
}

export function clampWindowStateToDisplays(
  state: WindowState,
  displays: readonly Pick<Display, "workArea">[],
): WindowState {
  const { x, y, isMaximized } = state;
  let overlap = 0;
  let matchingArea: Display["workArea"] | undefined;
  if (x !== undefined && y !== undefined) {
    for (const { workArea } of displays) {
      const sharedWidth =
        Math.min(x + state.width, workArea.x + workArea.width) - Math.max(x, workArea.x);
      const sharedHeight =
        Math.min(y + state.height, workArea.y + workArea.height) - Math.max(y, workArea.y);
      const area = Math.max(0, sharedWidth) * Math.max(0, sharedHeight);
      if (area > overlap) {
        overlap = area;
        matchingArea = workArea;
      }
    }
  }

  const workArea = matchingArea ?? displays[0]?.workArea;
  const width = Math.min(
    Math.max(state.width, minimumWindowSize.width),
    workArea?.width ?? Infinity,
  );
  const height = Math.min(
    Math.max(state.height, minimumWindowSize.height),
    workArea?.height ?? Infinity,
  );
  if (!matchingArea || x === undefined || y === undefined) return { width, height, isMaximized };

  return {
    x: Math.max(matchingArea.x, Math.min(x, matchingArea.x + matchingArea.width - width)),
    y: Math.max(matchingArea.y, Math.min(y, matchingArea.y + matchingArea.height - height)),
    width,
    height,
    isMaximized,
  };
}

export function readWindowState(filePath: string): WindowState {
  try {
    const data: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return Schema.decodeUnknownSync(windowStateSchema)(data);
  } catch {
    return { ...defaultWindowState };
  }
}

export function writeWindowState(filePath: string, state: WindowState): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp`;
  writeFileSync(tempPath, JSON.stringify(state), "utf8");
  renameSync(tempPath, filePath);
}
