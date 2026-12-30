import { Children, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "bun:test";
import {
  changeSelectedFormField,
  getEmptySelectOptionLabel,
  shouldRenderEmptySelectOption,
  type SimpleCalculatorField,
} from "@pluma/medcalc-presentation";
import type { CalculatorSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";
import type { CalculatorComponent, CalculatorMetadata } from "../../../registry/contracts";
import { CalculatorCheckItem } from "./CalculatorCheckItem";
import { CalculatorField } from "./CalculatorField";
import { CalculatorFormStatus } from "./CalculatorFormStatus";
import { CalculatorNumberInput } from "./CalculatorNumberInput";
import { CalculatorResult } from "./CalculatorResult";
import { CalculatorResultNavigation } from "./CalculatorResultNavigation";
import {
  getScoreScalePercent,
  resolveScoreScaleBand,
  type CalculatorScoreScaleBand,
} from "./CalculatorScoreScale.helpers";
import { CalculatorSegmentedControl } from "./CalculatorSegmentedControl";
import { SimpleCalculatorApp } from "./SimpleCalculatorApp";
import { SuiteCalculatorApp } from "./SuiteCalculatorApp";
import type { CalculatorReviewItem } from "./formStatus";

const metadata: CalculatorMetadata = {
  id: "test-calculator",
  name: "Calculadora de teste",
  category: "cardiovascular",
  description: "Usada apenas pelo teste de contrato.",
  version: "1.0.0",
  references: ["Referência"],
  tags: ["teste"],
};

describe("shared calculator components", () => {
  it("keeps untouched checkboxes, prefilled answers, incomplete and invalid forms from evaluating in SimpleCalculatorApp", () => {
    const original = Object.freeze({
      basis: "per-day",
      amount: "20,5",
      factor: true,
      unrelated: "7",
    });
    expect(changeSelectedFormField(original, "basis", "per-hour", ["amount"])).toEqual({
      basis: "per-hour",
      amount: "",
      factor: true,
      unrelated: "7",
    });
    expect(changeSelectedFormField(original, "basis", "per-day", ["amount"])).toBe(original);

    const units: Record<string, string> = { "per-day": "u/dia", "per-hour": "u/h" };
    for (const basis of ["per-day", "per-hour", ""]) {
      const html = renderToStaticMarkup(
        createElement(SimpleCalculatorApp, {
          meta: metadata,
          fields: [
            {
              kind: "select",
              name: "basis",
              label: "Base",
              defaultValue: basis,
              options: [
                { value: "per-day", label: "Dia" },
                { value: "per-hour", label: "Hora" },
              ],
              clearFieldsOnChange: ["amount"],
            },
            {
              kind: "number",
              name: "amount",
              label: "Quantidade",
              unitBy: { field: "basis", values: units },
            },
          ],
          parseInput: () => ({ input: null, status: "incomplete" as const, fieldErrors: {} }),
          evaluateAsync: async () => {
            throw new Error("No numeric data entered");
          },
        }),
      );
      if (basis) expect(html).toContain(`Unidade: ${units[basis]}`);
      else expect(html).not.toContain("Unidade:");
    }

    const incompleteHtml = renderToStaticMarkup(
      createElement(SimpleCalculatorApp, {
        meta: metadata,
        fields: [{ kind: "number", name: "value", label: "Valor" }],
        parseInput: () => ({
          input: null,
          status: "incomplete" as const,
          fieldErrors: { value: "Valor: preencha este campo." },
        }),
        evaluateAsync: async () => {
          throw new Error("must not evaluate incomplete input");
        },
      }),
    );
    expect(incompleteHtml).toContain('aria-label="Dados incompletos"');

    const longIncompleteReason =
      "Preencha todos os parâmetros. Se uma medida não puder ser obtida, documente incompleto.";
    const longIncompleteHtml = renderToStaticMarkup(
      createElement(SimpleCalculatorApp, {
        meta: metadata,
        fields: [
          { kind: "number", name: "a", label: "A" },
          { kind: "number", name: "b", label: "B" },
          { kind: "number", name: "c", label: "C" },
          { kind: "number", name: "d", label: "D" },
          { kind: "number", name: "e", label: "E" },
        ],
        invalidReason: longIncompleteReason,
        parseInput: () => ({ input: null, status: "incomplete" as const, fieldErrors: {} }),
        evaluateAsync: async () => {
          throw new Error("must not evaluate incomplete long form");
        },
      }),
    );
    expect(longIncompleteHtml).toContain(longIncompleteReason);

    const pendingHtml = renderToStaticMarkup(
      createElement(SimpleCalculatorApp, {
        meta: metadata,
        fields: [{ kind: "number", name: "value", label: "Valor", defaultValue: "1" }],
        parseInput: () => ({ input: { value: 1 }, status: "valid" as const, fieldErrors: {} }),
        evaluateAsync: async () => ({ ok: false as const, reason: "fora do escopo" }),
      }),
    );
    expect(pendingHtml).toContain('aria-busy="true"');
    expect(pendingHtml).not.toContain('data-calculator-result="current"');

    const checkboxHtml = renderToStaticMarkup(
      createElement(SimpleCalculatorApp, {
        meta: metadata,
        fields: [{ kind: "checkbox", name: "criterion", label: "Critério presente" }],
        parseInput: () => ({
          input: { criterion: false },
          status: "valid" as const,
          fieldErrors: {},
        }),
        evaluateAsync: async () => {
          throw new Error("must not evaluate unconfirmed checkboxes");
        },
      }),
    );
    expect(checkboxHtml).toContain('aria-label="Aguardando confirmação"');
    expect(checkboxHtml).toContain("Confirmar respostas");

    const evaluate = vi.fn(async () => ({ ok: false as const, reason: "unconfirmed" }));
    renderToStaticMarkup(
      createElement(SimpleCalculatorApp, {
        meta: metadata,
        fields: [{ kind: "yes-no", name: "criterion", label: "Critério", defaultValue: "no" }],
        yesNoPresentation: "buttons",
        requiresDefaultConfirmation: true,
        parseInput: () => ({
          input: { criterion: false },
          status: "valid" as const,
          fieldErrors: {},
        }),
        evaluateAsync: evaluate,
      }),
    );
    expect(evaluate).not.toHaveBeenCalled();

    const selectField: SimpleCalculatorField = {
      kind: "select",
      name: "gender",
      label: "Sexo",
      options: [
        { value: "male", label: "Masculino" },
        { value: "female", label: "Feminino" },
      ],
    };
    expect(shouldRenderEmptySelectOption(selectField)).toBe(true);
    expect(getEmptySelectOptionLabel(selectField)).toBe("Selecione...");
    expect(getEmptySelectOptionLabel({ ...selectField, placeholder: "Selecione o sexo" })).toBe(
      "Selecione o sexo",
    );
    expect(shouldRenderEmptySelectOption({ ...selectField, defaultValue: "male" })).toBe(false);
    expect(
      shouldRenderEmptySelectOption({
        ...selectField,
        defaultValue: "male",
        placeholder: "Selecione o sexo",
      }),
    ).toBe(true);
  });

  it("isolates mounted modes and nested tools in SuiteCalculatorApp", () => {
    const modes = [
      {
        id: "alpha",
        metadata: {
          ...modeMeta("alpha", "Alpha score"),
          tools: [
            { id: "alpha-one", name: "Alpha one", description: "One", tags: [], selection: "one" },
            { id: "alpha-two", name: "Alpha two", description: "Two", tags: [], selection: "two" },
          ],
        },
        Component: ({ tool }) => <div>Instrument: {tool?.selection ?? "alpha"}</div>,
      },
      {
        id: "beta",
        metadata: modeMeta("beta", "Beta score"),
        Component: () => <div>Beta app body</div>,
      },
    ] as const satisfies readonly CalculatorSuiteMode<CalculatorComponent>[];

    expect(renderToStaticMarkup(<SuiteCalculatorApp modes={[]} />)).toContain(
      "Calculadora indisponível",
    );
    const defaultHtml = renderToStaticMarkup(<SuiteCalculatorApp modes={modes} />);
    expect(defaultHtml).toContain("Instrument: one");
    expect(defaultHtml).not.toContain("Beta app body");
    expect(defaultHtml.match(/<select\b/g)).toHaveLength(1);

    const betaTool = { id: "beta", name: "Beta", description: "Beta", tags: [], mode: "beta" };
    expect(renderToStaticMarkup(<SuiteCalculatorApp modes={modes} tool={betaTool} />)).toContain(
      "Beta app body",
    );
    const invalidHtml = renderToStaticMarkup(
      <SuiteCalculatorApp modes={modes} tool={{ ...betaTool, mode: "missing" }} />,
    );
    expect(invalidHtml).not.toContain("Beta app body");

    const nestedTool = modes[0].metadata.tools[1];
    const nestedHtml = renderToStaticMarkup(
      <SuiteCalculatorApp modes={modes} tool={{ ...nestedTool, mode: "alpha" }} />,
    );
    expect(nestedHtml).toContain("Instrument: two");
    expect(nestedHtml).toContain('value="alpha-two" selected=""');
  });

  it("associates accessible labels, units, errors, clear actions and statuses across input controls", () => {
    const checkHtml = renderToStaticMarkup(
      <CalculatorCheckItem
        id="test-factor"
        label="Fator"
        description="Confirme a observação."
        error="Confirme a presença ou ausência."
        badge="Não confirmado"
        checked={false}
        onCheckedChange={() => {}}
      />,
    );
    expect(checkHtml).toContain('aria-invalid="true"');
    expect(checkHtml).toContain('id="test-factor-error" role="alert" aria-atomic="true"');
    expect(checkHtml).toContain("Não confirmado");
    expect(checkHtml).not.toContain('checked=""');

    const numHtml = renderToStaticMarkup(
      <CalculatorField
        label="Sódio"
        htmlFor="sodium"
        helper="Use a amostra atual."
        error="Revise o sódio."
      >
        <CalculatorNumberInput id="sodium" value="0" onChange={() => {}} unit="mEq/L" />
      </CalculatorField>,
    );
    expect(numHtml).toContain('aria-label="Limpar Sódio"');
    expect(numHtml).toContain('aria-invalid="true"');
    expect(numHtml).toContain("Unidade: mEq/L");
    expect(
      renderToStaticMarkup(
        <CalculatorField label="PAS (mmHg)" htmlFor="pas">
          <CalculatorNumberInput id="pas" value="120" onChange={() => {}} unit="mmHg" />
        </CalculatorField>,
      ),
    ).not.toContain("Unidade:");
    for (const locked of [
      { value: "" },
      { value: "1", disabled: true },
      { value: "1", readOnly: true },
    ]) {
      expect(
        renderToStaticMarkup(
          <CalculatorNumberInput aria-label="Valor" {...locked} onChange={() => {}} />,
        ),
      ).not.toContain('aria-label="Limpar Valor"');
    }

    const segmentedHtml = renderToStaticMarkup(
      <CalculatorSegmentedControl
        aria-label="Sexo"
        aria-describedby="existing-help"
        value={null}
        items={[
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ]}
        onChange={() => {}}
        error="Sexo: selecione uma opção."
      />,
    );
    expect(segmentedHtml).toContain('aria-invalid="true"');
    expect(segmentedHtml).toContain('aria-pressed="false"');

    const fieldsetHtml = renderToStaticMarkup(
      <CalculatorField as="fieldset" legend="Categoria" error="Categoria: selecione uma opção.">
        <div>
          <button type="button">A</button>
        </div>
      </CalculatorField>,
    );
    expect(fieldsetHtml).toContain('role="alert"');
    expect(fieldsetHtml).toContain('aria-invalid="true"');
  });

  it("handles review focus navigation, live result announcements and score scale bands", () => {
    type ElementProps = { children?: ReactNode; onClick?: () => void };
    const reviewClick = (item: CalculatorReviewItem) => {
      const root = CalculatorFormStatus({
        state: "invalid",
        items: [item],
      });
      if (!isValidElement<ElementProps>(root)) throw new Error("Missing review status");
      const list = Children.toArray(root.props.children)
        .filter(isValidElement<ElementProps>)
        .find((child) => child.type === "ul");
      const itemElement = Children.toArray(list?.props.children).find(isValidElement<ElementProps>);
      const control = Children.toArray(itemElement?.props.children).find(
        isValidElement<ElementProps>,
      );
      if (!control?.props.onClick) throw new Error("Missing review focus control");
      control.props.onClick();
    };

    let called = 0;
    let focused = "";
    const original = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        getElementById: (id: string) =>
          id === "input"
            ? {
                matches: () => true,
                focus: () => {
                  focused = "input";
                },
              }
            : {
                matches: () => false,
                querySelector: () => ({
                  focus: () => {
                    focused = "child";
                  },
                }),
              },
      },
    });
    try {
      reviewClick({
        controlId: "collapsed",
        label: "Collapsed",
        kind: "invalid",
        onReview: () => {
          called += 1;
        },
      });
      expect(called).toBe(1);
      reviewClick({ controlId: "input", label: "Input", kind: "missing" });
      expect(focused).toBe("input");
      reviewClick({ controlId: "fieldset", label: "Group", kind: "invalid" });
      expect(focused).toBe("child");
    } finally {
      if (original) Object.defineProperty(globalThis, "document", original);
      else Reflect.deleteProperty(globalThis, "document");
    }

    expect(
      renderToStaticMarkup(<CalculatorResultNavigation state="incomplete" resultId="result" />),
    ).not.toContain("Ver resultado");
    expect(
      renderToStaticMarkup(<CalculatorResultNavigation state="current" resultId="result" />),
    ).toContain("Ver resultado");

    const resultHtml = renderToStaticMarkup(
      createElement(CalculatorResult, {
        title: "Resultado",
        value: 42,
        unit: "pontos",
        summary: "Resumo clínico.",
        recommendations: ["Recomendação extensa."],
      }),
    );
    expect(resultHtml).toContain("<output");
    expect(resultHtml).toContain('aria-live="polite"');
    expect(resultHtml.indexOf("Recomendação extensa.")).toBeGreaterThan(
      resultHtml.indexOf("</output>"),
    );

    const bands: readonly CalculatorScoreScaleBand[] = [
      { key: "low", label: "Baixo", min: 0, max: 3, tone: "success" },
      { key: "moderate", label: "Moderado", min: 4, max: 6, tone: "warning" },
      { key: "high", label: "Alto", min: 7, max: null, tone: "danger" },
    ];
    expect(getScoreScalePercent(5, 0, 10)).toBe(50);
    expect(getScoreScalePercent(-1, 0, 10)).toBe(0);
    expect(getScoreScalePercent(12, 0, 10)).toBe(100);
    expect(getScoreScalePercent(null, 0, 10)).toBeNull();
    expect(resolveScoreScaleBand(3, bands)?.key).toBe("low");
    expect(resolveScoreScaleBand(4, bands)?.key).toBe("moderate");
    expect(resolveScoreScaleBand(7, bands)?.key).toBe("high");
    expect(resolveScoreScaleBand(3.5, bands)).toBeNull();
  });
});

const modeMeta = (id: string, name: string): CalculatorMetadata => ({ ...metadata, id, name });
