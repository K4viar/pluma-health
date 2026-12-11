import { expect, test } from "bun:test";
import { getLeanCatalog } from "@pluma/medcalc-core/lean/index";
import { calculatorRegistry } from "@pluma/medcalc-core/registry";
import { questionnaireFieldsFromSchema } from "../src/leanQuestionnaireForm";
import { createPresentationCatalog } from "../src/registry";

test("the native Lean catalog has a presentation for every registered instrument", async () => {
  const catalog = await getLeanCatalog();
  const presentations = createPresentationCatalog(catalog);
  expect(presentations.map(({ descriptor }) => descriptor.id).toSorted()).toEqual(
    calculatorRegistry.map(({ id }) => id).toSorted(),
  );
  await Promise.all(
    presentations.map(async ({ descriptor, renderer }) => {
      if (renderer.kind === "specialized") return;
      await renderer.loadForm();
      if (renderer.kind === "questionnaire") {
        expect(questionnaireFieldsFromSchema(descriptor.inputSchema).length).toBeGreaterThan(0);
      }
    }),
  );
});
