import { expect, test } from "bun:test";
import { calculateBmi, renderRichTextToHtml, validateDocumentPayload } from "../src/payload";

test("BMI uses the supplied centimeters and rounds half-up without rewriting old records", () => {
  expect(calculateBmi(48, 160)).toBe(18.8);
  expect(calculateBmi(50, 160)).toBe(19.5);
  expect(calculateBmi(null, 160)).toBeNull();
});
test("renders rules, inline code, table headers and task lists", () => {
  expect(
    renderRichTextToHtml({
      type: "doc",
      content: [
        { type: "horizontalRule" },
        {
          type: "paragraph",
          content: [{ type: "text", text: "<dados>", marks: [{ type: "code" }] }],
        },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 2, rowspan: 1 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Resultado" }] }],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 25 },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Conferir" }] }],
                },
              ],
            },
          ],
        },
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [{ type: "paragraph", content: [{ type: "text", text: "Revisado" }] }],
            },
            { type: "taskItem", attrs: { checked: "true" }, content: [{ type: "paragraph" }] },
          ],
        },
      ],
    }),
  ).toBe(
    '<hr><p><code>&lt;dados&gt;</code></p><table><tbody><tr><th colspan="2"><p>Resultado</p></th>' +
      '<td rowspan="20"><p>Conferir</p></td></tr></tbody></table><ul data-type="taskList">' +
      '<li data-type="taskItem" data-checked="true"><label><input type="checkbox" disabled checked></label>' +
      '<div><p>Revisado</p></div></li><li data-type="taskItem" data-checked="false">' +
      '<label><input type="checkbox" disabled></label><div><p></p></div></li></ul>',
  );
});

test("rejects invalid table spans and unsafe links while escaping text", () => {
  expect(
    renderRichTextToHtml({
      type: "doc",
      content: [
        { type: "tableHeader", attrs: { colspan: 2.5, rowspan: -3 } },
        { type: "tableCell", attrs: { colspan: '"malicioso"', rowspan: "3" } },
        {
          type: "text",
          text: "<dados>",
          marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }],
        },
        {
          type: "text",
          text: "Fonte",
          marks: [{ type: "link", attrs: { href: "https://example.org/?a=1&b=2" } }],
        },
      ],
    }),
  ).toBe(
    '<th></th><td></td>&lt;dados&gt;<a href="https://example.org/?a=1&amp;b=2" rel="noreferrer">Fonte</a>',
  );
});

test("clinical typography uses allowlisted styles and pending fields escape their label", () => {
  expect(
    renderRichTextToHtml({
      type: "doc",
      content: [
        {
          type: "text",
          text: "Olá",
          marks: [
            {
              type: "clinicalTypography",
              attrs: { fontSize: 18, fontFamily: "Georgia", color: "#1d4ed8" },
            },
          ],
        },
        {
          type: "text",
          text: "Seguro",
          marks: [
            {
              type: "clinicalTypography",
              attrs: { fontFamily: "x;display:none", color: "url(https://invalid)", fontSize: 0 },
            },
          ],
        },
        {
          type: "clinicalTemplateField",
          attrs: {
            id: "12345678-1234-4123-8123-123456789012",
            label: "<dados>",
            instruction: "Instrução privada",
          },
        },
      ],
    }),
  ).toBe(
    '<span style="font-size:18px;font-family:Georgia;color:#1d4ed8">Olá</span>Seguro<span>[Campo pendente: &lt;dados&gt;]</span>',
  );
});

test("document payload validates large base64 without relaxing the upload limit or padding", () => {
  const sizeBytes = 10 * 1024 * 1024;
  const contentBase64 = Buffer.alloc(sizeBytes).toString("base64");
  expect(() =>
    validateDocumentPayload({ mimeType: "text/plain", sizeBytes, contentBase64 }),
  ).not.toThrow();
  expect(() =>
    validateDocumentPayload({
      mimeType: "text/plain",
      sizeBytes: sizeBytes + 1,
      contentBase64: Buffer.alloc(sizeBytes + 1).toString("base64"),
    }),
  ).toThrow();
  for (const invalid of ["A=AA", "A===", "AAAA=", "AA\nA", "AA-A"]) {
    expect(() =>
      validateDocumentPayload({ mimeType: "text/plain", sizeBytes: 3, contentBase64: invalid }),
    ).toThrow();
  }
  expect(() =>
    validateDocumentPayload({
      mimeType: "application/pkcs7-signature",
      sizeBytes: 3,
      contentBase64: "AQID",
    }),
  ).not.toThrow();
});
