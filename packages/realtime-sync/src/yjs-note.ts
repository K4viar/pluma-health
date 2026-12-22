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
