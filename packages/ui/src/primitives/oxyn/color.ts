// Adapted from lokidotdev/oxyn-frontend (MIT), extended with DOM CSS-variable & currentColor resolution.

let probe: CanvasRenderingContext2D | null = null;

/** Resolves `currentColor` and CSS custom properties against the mounted wrapper element. */
export function resolveCssColor(element: HTMLElement | null, color: string): string {
  if (!element || typeof window === "undefined") return color;
  if (color === "currentColor") {
    return window.getComputedStyle(element).color || "#144d46";
  }
  if (color.includes("var(")) {
    const previous = element.style.color;
    element.style.color = color;
    const computed = window.getComputedStyle(element).color;
    element.style.color = previous;
    return computed || "#144d46";
  }
  return color;
}

/** Resolves any CSS color to sRGB [r, g, b, a] by painting it into one pixel, so it can be blended. */
function parseColor(color: string): [number, number, number, number] {
  if (typeof document === "undefined") return [20, 77, 70, 1];
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!probe) return [20, 77, 70, 1];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = "#000";
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const data = probe.getImageData(0, 0, 1, 1).data;
  const r = data[0] ?? 20;
  const g = data[1] ?? 77;
  const b = data[2] ?? 70;
  const a = data[3] ?? 255;
  return [r, g, b, a / 255];
}

/** A CSS color as glide targets, so a color change blends instead of jumping. */
export function colorTargets(color: string) {
  const [red, green, blue, alpha] = parseColor(color);
  return { red, green, blue, alpha };
}

/** The blended color as an opaque CSS color; its alpha is applied per shape through globalAlpha. */
export function rgb(v: { red: number; green: number; blue: number }): string {
  return `rgb(${v.red} ${v.green} ${v.blue})`;
}
