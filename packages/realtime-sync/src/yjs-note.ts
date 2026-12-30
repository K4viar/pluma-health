import { ValidationError } from "@pluma/contracts/primitives/errors";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import { Schema } from "effect";
import * as Y from "yjs";
import { plainNoteField, richNoteField } from "./protocol";

const decodeAttributes = Schema.decodeUnknownSync(Schema.Record(Schema.String, jsonValueSchema));
const decodeXmlDelta = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      insert: Schema.String,
      attributes: Schema.optional(Schema.Record(Schema.String, jsonValueSchema)),
    }),
  ),
);

function richContent(fragment: Y.XmlFragment): JsonValue[] {
  return fragment.toArray().flatMap((node): JsonValue[] => {
    if (node instanceof Y.XmlElement) {
      return [
        {
          type: node.nodeName,
          attrs: decodeAttributes(node.getAttributes()),
          content: richContent(node),
        },
      ];
    }
    if (node instanceof Y.XmlText) {
      const delta = decodeXmlDelta(node.toDelta());
      return delta
        .filter(({ insert }) => insert.length > 0)
        .map(({ insert, attributes }) => ({
          type: "text",
          text: insert,
          marks: Object.entries(attributes ?? {}).map(([type, attrs]) => ({ type, attrs })),
        }));
    }
    throw new ValidationError({ message: "Conteúdo Yjs inválido." });
  });
}

export function readYjsNote(doc: Y.Doc) {
  const plain = doc.getText(plainNoteField).toString();
  const content = richContent(doc.getXmlFragment(richNoteField));
  if (plain) content.unshift({ type: "paragraph", content: [{ type: "text", text: plain }] });
  return { type: "doc", content };
}

export function yjsChildren(nodes: readonly JsonValue[]): (Y.XmlElement | Y.XmlText)[] {
  return nodes.flatMap((node): (Y.XmlElement | Y.XmlText)[] => {
    if (!node || typeof node !== "object" || Array.isArray(node) || typeof node.type !== "string")
      return [];
    if (node.type === "text" && typeof node.text === "string") {
      const text = new Y.XmlText();
      const marks = Array.isArray(node.marks) ? node.marks : [];
      const attributes = Object.fromEntries(
        marks.flatMap((mark) =>
          mark && typeof mark === "object" && !Array.isArray(mark) && typeof mark.type === "string"
            ? [[mark.type, mark.attrs ?? {}]]
            : [],
        ),
      );
      text.insert(0, node.text, attributes);
      return [text];
    }
    const element = new Y.XmlElement<Record<string, JsonValue>>(node.type);
    if (node.attrs && typeof node.attrs === "object" && !Array.isArray(node.attrs)) {
      for (const [attribute, value] of Object.entries(node.attrs))
        element.setAttribute(attribute, value);
    }
    if (Array.isArray(node.content)) element.insert(0, yjsChildren(node.content));
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Yjs serializes validated JSON attributes, but XmlFragment.insert fixes the attribute type to string.
    return [element as unknown as Y.XmlElement];
  });
}
