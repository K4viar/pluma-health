import { propertyBudget } from "../../../quality/property";
import { encounterDraftSchema } from "@pluma/contracts/consultation";
import { chromium, type Page, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { Arbitrary, Effect } from "effect";
import * as fc from "fast-check";
import { join } from "node:path";
import { parseOmniInput } from "../src/lib/omni-input";

const budget = propertyBudget(24);
const assessment = Arbitrary.schema(encounterDraftSchema.fields.assessment);
const fragments = fc
  .tuple(
    fc.integer(),
    fc.constantFrom(
      "<table><tr><td>Laudo<td>PDF</table>",
      "<font><b>cafe\u0301\u200b</font></b>",
      "<div dir=rtl>\u202eNota\u2066</div>",
      "Laudo ".repeat(720),
    ),
  )
  .map(
    ([seed, markup]) =>
      markup +
      Effect.runSync(Arbitrary.sampleEffect(assessment, { seed, count: 1 }))[0]!.toWellFormed(),
  );

let browser: Browser;
let page: Page;
beforeAll(async () => {
  const entry = join(import.meta.dir, "clinical-input-fixture.ts");
  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    files: {
      [entry]: `
      import { generateJSON, getSchema } from "@tiptap/react";
      import { prosemirrorJSONToYDoc, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
      import { Doc, applyUpdate, encodeStateAsUpdate } from "yjs";
      import { createClinicalEditorExtensions } from "../src/components/clinical-editor";
      Object.assign(globalThis, { clinicalPaste: { generateJSON, getSchema, prosemirrorJSONToYDoc, yXmlFragmentToProseMirrorRootNode, Doc, applyUpdate, encodeStateAsUpdate, createClinicalEditorExtensions } });
    `,
    },
  });
  if (!build.success) throw new AggregateError(build.logs, "Clinical editor fixture");
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.addScriptTag({ type: "module", content: await build.outputs[0]!.text() });
  await page.waitForFunction(
    () => typeof globalThis.clinicalPaste?.createClinicalEditorExtensions === "function",
  );
}, 15_000);
afterAll(async () => {
  await browser?.close();
});

declare global {
  var clinicalPaste: Pick<typeof import("@tiptap/react"), "generateJSON" | "getSchema"> &
    Pick<
      typeof import("@tiptap/y-tiptap"),
      "prosemirrorJSONToYDoc" | "yXmlFragmentToProseMirrorRootNode"
    > &
    Pick<typeof import("yjs"), "Doc" | "applyUpdate" | "encodeStateAsUpdate"> &
    Pick<typeof import("../src/components/clinical-editor"), "createClinicalEditorExtensions">;
}

test("Tiptap pastes of fragmented reports lose foreign elements and round-trip via Yjs", async () => {
  await fc.assert(
    fc.asyncProperty(fragments, async (fragment) => {
      const result = await page.evaluate((input) => {
        const api = globalThis.clinicalPaste;
        const extensions = api.createClinicalEditorExtensions();
        const schema = api.getSchema(extensions);
        const html =
          '<p data-fixture-private="PRIVATE_STYLE_ATTRIBUTE">Início</p><paper-note>' +
          input +
          "</paper-note><p>Fim</p>";
        const parsed = api.generateJSON(html, extensions);
        const original = api.prosemirrorJSONToYDoc(schema, parsed, "default");
        const replica = new api.Doc();
        try {
          api.applyUpdate(replica, api.encodeStateAsUpdate(original));
          const restored = api.yXmlFragmentToProseMirrorRootNode(
            replica.getXmlFragment("default"),
            schema,
          );
          restored.check();
          return {
            parsed: schema.nodeFromJSON(parsed).toJSON(),
            restored: restored.toJSON(),
            text: restored.textContent,
          };
        } finally {
          original.destroy();
          replica.destroy();
        }
      }, fragment);
      expect(result.text).toContain("Início");
      expect(result.text).toContain("Fim");
      expect(JSON.stringify(result.restored)).not.toContain("PRIVATE_STYLE_ATTRIBUTE");
      expect(result.restored).toEqual(result.parsed);
    }),
    budget,
  );
});

test("Omni keeps pasted clinical text behind review and bounds relative appointment dates", () => {
  const now = new Date("2026-01-31T12:00:00.000Z");
  fc.assert(
    fc.property(fragments, fc.integer({ min: 1, max: 320 }), (fragment, digits) => {
      for (const prefix of ["med", "atestado", "exames"]) {
        expect(parseOmniInput(prefix + " " + fragment, now).ok).toBe(false);
      }
      const result = parseOmniInput("retorno em " + "9".repeat(digits) + " dias", now);
      if (result.ok) {
        expect(result.command.type).toBe("returnVisit");
        if (result.command.type === "returnVisit")
          expect(Number.isFinite(Date.parse(result.command.input.startsAt))).toBe(true);
      }
    }),
    budget,
  );
});
