const honorifics = new Set(["dr", "dra", "prof", "profa", "enf", "sr", "sra"]);

export function Avatar({ name, className = "" }: { name: string; className?: string }) {
  const rawParts = name.trim().split(/\s+/u).filter(Boolean);
  const parts =
    rawParts.length > 1 && honorifics.has((rawParts[0] ?? "").replace(/\.$/u, "").toLowerCase())
      ? rawParts.slice(1)
      : rawParts;
  const [first, ...rest] = parts;
  const initials = [first, rest.at(-1)].map((part) => Array.from(part ?? "")[0] ?? "").join("");
  return (
    <span
      aria-hidden="true"
      className={`inline-grid size-9 shrink-0 place-items-center rounded-full text-xs font-semibold bg-clinical-surface-subtle text-clinical-muted ${className}`}
    >
      {initials.toLocaleUpperCase("pt-BR") || "?"}
    </span>
  );
}
