import { expect, test } from "bun:test";
import { rowActivationHandler, shouldActivateRow } from "../src/components/ui/clickable-row";

const plainTarget = { closest: () => null };

test("row navigation leaves secondary controls, modified clicks and text selection alone", () => {
  let activations = 0;
  const activate = rowActivationHandler(() => activations++);
  for (const control of ["button", "form", "details"]) {
    activate({
      button: 0,
      target: { closest: (selector: string) => (selector.includes(control) ? {} : null) },
    });
  }
  activate({ button: 0, target: plainTarget, ctrlKey: true });
  activate({ button: 0, target: plainTarget, metaKey: true });
  activate({ button: 1, target: plainTarget });
  activate({ button: 0, target: plainTarget, defaultPrevented: true });
  expect(activations).toBe(0);
  expect(shouldActivateRow({ button: 0, target: plainTarget }, "trecho selecionado")).toBe(false);
  activate({ button: 0, target: plainTarget });
  expect(activations).toBe(1);
});
