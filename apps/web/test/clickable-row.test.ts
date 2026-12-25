import { describe, expect, it } from "bun:test";
import { rowActivationHandler, shouldActivateRow } from "../src/components/ui/clickable-row";

const plainTarget = { closest: () => null };
const secondaryTarget = {
  closest: (selector: string) => (selector.includes("button") ? {} : null),
};

describe("clickable row activation", () => {
  it("activates on a plain click on dead row area", () => {
    expect(shouldActivateRow({ button: 0, target: plainTarget })).toBe(true);
  });

  it("does not activate from a secondary action inside the row", () => {
    expect(shouldActivateRow({ button: 0, target: secondaryTarget })).toBe(false);
  });

  it("does not activate on modified, non-primary, or prevented clicks", () => {
    expect(shouldActivateRow({ button: 0, metaKey: true, target: plainTarget })).toBe(false);
    expect(shouldActivateRow({ button: 0, ctrlKey: true, target: plainTarget })).toBe(false);
    expect(shouldActivateRow({ button: 1, target: plainTarget })).toBe(false);
    expect(shouldActivateRow({ button: 0, defaultPrevented: true, target: plainTarget })).toBe(
      false,
    );
  });

  it("does not navigate when the click finishes a text selection", () => {
    expect(shouldActivateRow({ button: 0, target: plainTarget }, "trecho selecionado")).toBe(false);
    expect(shouldActivateRow({ button: 0, target: plainTarget }, "  ")).toBe(true);
  });

  it("handler runs the row action only for row clicks, not secondary actions", () => {
    let activations = 0;
    const handler = rowActivationHandler(() => {
      activations += 1;
    });
    handler({ button: 0, target: secondaryTarget });
    expect(activations).toBe(0);
    handler({ button: 0, target: plainTarget });
    expect(activations).toBe(1);
  });

  it("blocks clicks inside embedded forms and details elements", () => {
    const formTarget = {
      closest: (selector: string) => (selector.includes("form") ? {} : null),
    };
    const detailsTarget = {
      closest: (selector: string) => (selector.includes("details") ? {} : null),
    };
    expect(shouldActivateRow({ button: 0, target: formTarget })).toBe(false);
    expect(shouldActivateRow({ button: 0, target: detailsTarget })).toBe(false);
  });
});
