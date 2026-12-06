import { expect, test } from "bun:test";
import { clinicalNoteEvidence } from "../src/rich-text";
test("fixed template content is excluded from clinical evidence while independently authored blocks remain", () => {
  expect(
    clinicalNoteEvidence({
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { clinicalTemplatePolicy: "fields-only" },
          content: [{ type: "text", text: "Nega alergias." }],
        },
        { type: "paragraph", content: [{ type: "text", text: "Alergia confirmada a dipirona." }] },
      ],
    }),
  ).toBe("Alergia confirmada a dipirona.");
});
