import type { RichTextContent } from "@pluma/contracts/consultation";

const sections = [
  {
    title: "Subjetivo",
    label: /^(?:subjetivo|s|anamnese|queixa|motivo|evolu[cç][aã]o)[ \t]*[:-][ \t]*/iu,
    opening: /^(?:refere|relata|sintomas?|dor)\b/iu,
  },
  {
    title: "Objetivo",
    label:
      /^(?:objetivo|o|exame f[ií]sico|pa|fc|fr|temperatura|spo2|sinais vitais|ausculta)[ \t]*[:-][ \t]*/iu,
    opening: /^(?:exame f[ií]sico|pa|fc|fr|temperatura|spo2|sinais vitais|ausculta)\b/iu,
  },
  {
    title: "Avaliação",
    label: /^(?:avalia[cç][aã]o|a|hip[oó]tese|diagn[oó]stico|impress[aã]o|cid)[ \t]*[:-][ \t]*/iu,
    opening: /^(?:hip[oó]tese|diagn[oó]stico|impress[aã]o|cid)\b/iu,
  },
  {
    title: "Plano",
    label:
      /^(?:plano|p|conduta|orienta[cç][aã]o|prescri[cç][aã]o|solicita[cç][aã]o|retorno|encaminhamento)[ \t]*[:-][ \t]*/iu,
    opening: /^(?:conduta|orienta\p{L}*|prescrev\p{L}*|solicit\p{L}*|retorno|encaminh\p{L}*)\b/iu,
  },
];

type JsonNode = NonNullable<RichTextContent["content"]>[number];

function isTextNode(
  node: JsonNode,
): node is { [key: string]: JsonNode; type: "text"; text: string } {
  return (
    node !== null &&
    typeof node === "object" &&
    "type" in node &&
    node.type === "text" &&
    "text" in node &&
    typeof node.text === "string"
  );
}

function findCue(line: string, heading: boolean) {
  const trimmed = line.trimStart();
  const offset = line.length - trimmed.length;
  const titleText = trimmed.trimEnd();
  const headingLabel = titleText + ":";
  for (const [section, { title, label }] of sections.entries()) {
    if (
      titleText.toLocaleLowerCase("pt-BR") === title.toLocaleLowerCase("pt-BR") ||
      (heading && label.exec(headingLabel)?.[0] === headingLabel)
    ) {
      return { section, length: line.length };
    }

    const prefix = label.exec(trimmed)?.[0];
    if (prefix) return { section, length: offset + prefix.length };
  }
  return null;
}

function removePrefix(inline: readonly JsonNode[], length: number): JsonNode[] {
  const remainder = [];
  let remaining = length;
  for (const child of inline) {
    if (remaining === 0 || !isTextNode(child)) {
      remainder.push(child);
    } else if (child.text.length > remaining) {
      remainder.push({ ...child, text: child.text.slice(remaining) });
      remaining = 0;
    } else {
      remaining -= child.text.length;
    }
  }
  return remainder;
}

export function structureClinicalNote(content: RichTextContent): RichTextContent {
  const buckets = sections.map((): JsonNode[] => []);
  let activeSection: number | undefined;

  for (const block of content.content ?? []) {
    if (block === null || typeof block !== "object" || !("type" in block)) continue;

    if (
      (block.type !== "heading" && block.type !== "paragraph") ||
      !("content" in block && Array.isArray(block.content))
    ) {
      if (block.type !== "paragraph") buckets[activeSection ?? 0]?.push(block);
      continue;
    }

    const inline: readonly JsonNode[] = block.content;
    const firstNonText = inline.findIndex((child) => !isTextNode(child));
    const firstLine = inline
      .slice(0, firstNonText === -1 ? inline.length : firstNonText)
      .map((child) => (isTextNode(child) ? child.text : ""))
      .join("");
    const heading = block.type === "heading";
    const cue = findCue(firstLine, heading);
    if (!cue) {
      if (activeSection === undefined) {
        const openingSection = sections.findIndex(({ opening }) =>
          opening.test(firstLine.trimStart()),
        );
        if (openingSection !== -1) activeSection = openingSection;
      }
      if (firstLine.trim() || inline.some((child) => !isTextNode(child))) {
        buckets[activeSection ?? 0]?.push(block);
      }
      continue;
    }

    activeSection = cue.section;
    const remainder = firstLine.slice(cue.length);
    if (!remainder.trim() && inline.every(isTextNode)) continue;

    buckets[activeSection]?.push(
      findCue(remainder, heading) ? block : { ...block, content: removePrefix(inline, cue.length) },
    );
  }

  return {
    ...content,
    type: "doc",
    content: sections.flatMap(({ title }, index) => {
      const body = buckets[index];
      return [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: title }] },
        ...(body?.length
          ? body
          : [{ type: "paragraph", content: [{ type: "text", text: "Não informado." }] }]),
      ];
    }),
  };
}
