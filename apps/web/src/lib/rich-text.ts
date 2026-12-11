import { consultationSchema, type RichTextContent } from "@pluma/contracts/consultation";
import type { JSONContent } from "@tiptap/react";
import { Schema } from "effect";

export const readRichText = Schema.decodeUnknownSync(consultationSchema.fields.richTextContentJson);

export function toEditorContent(value: RichTextContent): JSONContent {
  const { content, ...node } = value;
  return {
    ...node,
    ...(content === undefined
      ? {}
      : { content: content.map((child) => toEditorContent(readRichText(child))) }),
  };
}
