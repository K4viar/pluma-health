import path from "node:path";
export function within(
  base: string,
  target: string,
  style: Pick<typeof path, "relative" | "isAbsolute" | "sep"> = path,
) {
  const rel = style.relative(base, target);
  return !rel || (!style.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + style.sep));
}
