import { propertyBudget } from "../../../quality/property";
import {
  type Browser,
  type BrowserContext,
  type Page,
  chromium,
  expect as browserExpect,
} from "@playwright/test";
import type {
  ClinicalEvaluateOptions,
  ClinicalEvaluation,
  SimpleCalculatorResult,
} from "@pluma/medcalc-core/shared/clinical/index";
import { afterAll, beforeAll, expect, test } from "bun:test";
import * as fc from "fast-check";
import { join } from "node:path";

const budget = propertyBudget(6, 3000);
type Bindings = Pick<typeof import("react"), "createElement"> &
  Pick<typeof import("react-dom"), "flushSync"> &
  Pick<typeof import("react-dom/client"), "createRoot"> &
  Pick<
    typeof import("../src/shared/components/calculator/SimpleCalculatorApp"),
    "SimpleCalculatorApp"
  > &
  Pick<
    typeof import("../src/shared/components/calculator/useLeanDescriptor"),
    "useLeanDescriptor"
  > &
  Pick<
    typeof import("../src/shared/lib/calculatorPreferences"),
    "useCalculatorPreferences" | "toggleFavorite"
  >;
declare global {
  var calculatorRace: {
    input(key: string): void;
    resolve(request: string, fail: boolean): void;
    aborted(request: string): boolean;
  };
}
let browser: Browser;
let server: Bun.Server<undefined>;
beforeAll(async () => {
  const entry = join(import.meta.dir, "race-fixture.ts");
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    minify: true,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    files: {
      [entry]: `
      export {createElement} from "react";
      export {flushSync} from "react-dom";
      export {createRoot} from "react-dom/client";
      export {SimpleCalculatorApp} from "../src/shared/components/calculator/SimpleCalculatorApp";
      export {useLeanDescriptor} from "../src/shared/components/calculator/useLeanDescriptor";
      export {useCalculatorPreferences,toggleFavorite} from "../src/shared/lib/calculatorPreferences";
    `,
    },
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "Calculator fixtures");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: {
      "/": new Response("<main></main>", { headers: { "content-type": "text/html" } }),
      "/fixture.js": new Response(await bundle.outputs[0]!.text(), {
        headers: { "content-type": "text/javascript" },
      }),
      "/api/medcalc/health": Response.json({ status: "ok" }),
    },
    fetch: () => new Response("Unknown calculator", { status: 404 }),
  });
  browser = await chromium.launch();
}, 15_000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

async function mountCalculator(page: Page) {
  await page.goto(server.url.href);
  await page.evaluate(async (path) => {
    const {
      createRoot,
      createElement: h,
      flushSync,
      SimpleCalculatorApp,
      useLeanDescriptor,
    }: Bindings = await import(path);
    const root = createRoot(document.querySelector("main")!);
    const pending = new Map<string, { finish(fail: boolean): void; signal: AbortSignal }>();
    const counts = new Map<string, number>();
    const request = (kind: string, key: string, options?: ClinicalEvaluateOptions) => {
      if (!options?.signal) throw new Error("Missing request cancellation");
      const id = kind + key;
      const count = (counts.get(id) ?? 0) + 1;
      counts.set(id, count);
      const handle = Promise.withResolvers<string>();
      pending.set(id + count, {
        signal: options.signal,
        finish(fail) {
          if (fail) handle.reject(new Error("Fixture interruption"));
          else handle.resolve(key);
        },
      });
      return handle.promise;
    };
    const descriptor = (key: string, options?: ClinicalEvaluateOptions) =>
      request("descriptor", key, options);
    const evaluate = async (
      key: string,
      options?: ClinicalEvaluateOptions,
    ): Promise<ClinicalEvaluation<SimpleCalculatorResult>> => ({
      ok: true,
      value: {
        value: await request("evaluation", key, options),
        title: "Resultado sintético",
        tone: "neutral",
        interpretation: {
          summary: "",
          recommendations: [],
          warnings: [],
          severity: "none",
          recommendationLevel: "none",
        },
      },
    });
    const meta = {
      id: "synthetic",
      category: "critical-care-sepsis" as const,
      version: "1.0.0",
      references: [],
      name: "Sintético",
      tags: [],
      description: "Sintético",
    };
    function Descriptor({ value }: { value: string }) {
      const result = useLeanDescriptor(descriptor, value);
      return h("button", { id: "descriptor", onClick: result.retry }, result.data ?? result.status);
    }
    globalThis.calculatorRace = {
      input(key) {
        flushSync(() =>
          root.render(
            h(
              "section",
              null,
              h(Descriptor, { value: key }),
              h(SimpleCalculatorApp<string>, {
                meta,
                fields: [],
                parseInput: () => ({ status: "valid" as const, input: key, fieldErrors: {} }),
                evaluateAsync: evaluate,
              }),
            ),
          ),
        );
      },
      resolve(id, fail) {
        const handle = pending.get(id);
        if (!handle) throw new Error("Missing pending request: " + id);
        handle.finish(fail);
      },
      aborted(id) {
        return pending.get(id)?.signal.aborted === true;
      },
    };
  }, "/fixture.js");
}
const current = (page: Page) => page.locator("[data-calculator-result-value]");
async function complete(page: Page, id: string, fail = false) {
  await page.evaluate((data) => globalThis.calculatorRace.resolve(data.id, data.fail), {
    id,
    fail,
  });
}
async function setInput(page: Page, value: string) {
  await page.evaluate((key) => globalThis.calculatorRace.input(key), value);
}

test("the calculator drops old results on input change and both hooks ignore out-of-order completions", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), async (scheduler) => {
        await mountCalculator(page);
        await setInput(page, "A");
        await complete(page, "evaluationA1");
        await browserExpect(current(page)).toHaveText("A");
        await setInput(page, "B");
        const valuesDuringChange = await current(page).allTextContents();
        await setInput(page, "C");
        expect(
          await page.evaluate(
            () =>
              globalThis.calculatorRace.aborted("evaluationB1") &&
              globalThis.calculatorRace.aborted("descriptorB1"),
          ),
        ).toBe(true);
        await scheduler.waitFor(
          Promise.all(
            ["evaluationB1", "descriptorA1", "descriptorB1", "evaluationC1", "descriptorC1"].map(
              (id) =>
                scheduler.schedule(Promise.resolve(), id).then(async () => {
                  await complete(page, id);
                  expect(await current(page).allTextContents()).not.toContain("B");
                  return expect(await page.locator("#descriptor").textContent()).not.toMatch(
                    /^[AB]$/u,
                  );
                }),
            ),
          ),
        );
        await browserExpect(current(page)).toHaveText("C");
        await browserExpect(page.locator("#descriptor")).toHaveText("C");
        await setInput(page, "D");
        await complete(page, "evaluationD1", true);
        await complete(page, "descriptorD1", true);
        await browserExpect(page.locator("#descriptor")).toHaveText("failed");
        await page.getByRole("button", { name: "Tentar novamente" }).click();
        await page.locator("#descriptor").click();
        expect(await current(page).allTextContents()).toEqual([]);
        await browserExpect(page.locator("#descriptor")).toHaveText("loading");
        await complete(page, "evaluationD2");
        await complete(page, "descriptorD2");
        await browserExpect(current(page)).toHaveText("D");
        await browserExpect(page.locator("#descriptor")).toHaveText("D");
        expect(valuesDuringChange).toEqual([]);
      }),
      budget,
    );
  } finally {
    await context.close();
  }
}, 30_000);

async function preferencesPage(context: BrowserContext) {
  const page = await context.newPage();
  await page.goto(server.url.href);
  await page.evaluate(async (path) => {
    const {
      createRoot,
      createElement: h,
      useCalculatorPreferences,
      toggleFavorite,
    }: Bindings = await import(path);
    function Favorites() {
      const state = useCalculatorPreferences();
      return h(
        "main",
        null,
        h("output", null, [...state.favorites].toSorted().join(",")),
        ...["sofa/qsofa", "sofa/sofa"].map((key) =>
          h("button", { key, id: key, onClick: () => toggleFavorite(key) }, key),
        ),
      );
    }
    createRoot(document.querySelector("main")!).render(h(Favorites));
  }, "/fixture.js");
  await page.locator("button").first().waitFor();
  return page;
}
test("simultaneous favorite edits converge on both IndexedDB clients and on a fresh reader", async () => {
  await fc.assert(
    fc.asyncProperty(fc.scheduler(), fc.boolean(), async (scheduler, swap) => {
      const context = await browser.newContext();
      try {
        const pages = await Promise.all([preferencesPage(context), preferencesPage(context)]);
        const keys = ["sofa/qsofa", "sofa/sofa"];
        const tasks = pages.map((page, i) =>
          scheduler
            .schedule(Promise.resolve(), "tab-" + i)
            .then(() =>
              page
                .getByRole("button", { name: keys[swap ? 1 - i : i]!, exact: true })
                .dispatchEvent("click"),
            ),
        );
        await scheduler.waitFor(Promise.all(tasks));
        await Promise.all(
          pages.map((page) => browserExpect(page.locator("output")).toHaveText(keys.join(","))),
        );
        const fresh = await preferencesPage(context);
        await browserExpect(fresh.locator("output")).toHaveText(keys.join(","));
      } finally {
        await context.close();
      }
    }),
    budget,
  );
}, 30_000);
