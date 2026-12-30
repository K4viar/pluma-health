import * as React from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { Calculator, ChevronLeft } from "lucide-react";
import type { HubReturn } from "../../../registry/searchParams";
import {
  CalculatorQuickSearch,
  type QuickSearchDestination,
} from "../../../components/CalculatorQuickSearch";

export interface CalculatorLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle: string;
  version: string;
  logoUrl?: string;
  hubReturn?: HubReturn | undefined;
  onQuickSearchSelect?: ((destination: QuickSearchDestination) => boolean) | undefined;
  actions?: React.ReactNode;
}

const CalculatorLayout: React.FC<CalculatorLayoutProps> = ({
  children,
  title,
  subtitle,
  version,
  logoUrl,
  hubReturn,
  onQuickSearchSelect,
  actions,
}) => {
  const hubFocusId = useRouterState({ select: (state) => state.location.state.hubFocusId });
  return (
    <div className="mx-auto max-w-6xl pb-3 font-sans text-clinical-text">
      <header className="mb-3 space-y-1.5 print:block print:border-b print:border-clinical-border print:pb-2">
        <div className="flex items-center justify-between gap-2 print:hidden">
          <Link
            to="/calculators"
            search={hubReturn?.search ?? {}}
            state={{ hubReturn, hubFocusId }}
            className="inline-flex min-h-10 items-center gap-1 rounded-md px-1 -ml-1 lg:min-h-8 text-xs font-medium text-clinical-muted transition-[color,transform] duration-[var(--motion-duration-fast)] hover:text-clinical-text active:translate-y-[0.5px] active:scale-[0.98]"
          >
            <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
            Voltar ao MedCalc
          </Link>
          <div className="flex items-center gap-1.5">
            {actions}
            <CalculatorQuickSearch
              hubReturn={hubReturn}
              onSelectDestination={onQuickSearchSelect}
            />
          </div>
        </div>
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-clinical-border bg-clinical-surface p-1 text-clinical-primary print:hidden">
            {logoUrl ? (
              <img src={logoUrl} alt="" className="h-full w-full object-contain" />
            ) : (
              <Calculator className="size-[18px]" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h1
              id="calculator-title"
              tabIndex={-1}
              className="break-words font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text sm:text-[26px]"
            >
              {title}
            </h1>
            <p className="mt-0.5 text-sm leading-relaxed text-clinical-muted">{subtitle}</p>
            <p className="mt-0.5 hidden text-xs text-clinical-muted print:block">
              MedCalc • versão {version}
            </p>
          </div>
        </div>
      </header>

      <div id="calculator-content">{children}</div>

      <footer className="mt-3.5 flex flex-wrap items-center justify-center gap-x-4 border-t border-clinical-border py-2 text-clinical-muted">
        <p className="text-xs font-medium">
          MedCalc • versão {version} • Apoio à avaliação clínica
        </p>
        <a href="#references" className="inline-block min-h-11 py-3 text-xs underline print:hidden">
          Método e referências
        </a>
        <Link
          to="/calculators/about"
          state={{ hubReturn, hubFocusId, hubAboutSearch: hubReturn?.search }}
          className="inline-block min-h-11 py-3 text-xs underline print:hidden"
        >
          Sobre o MedCalc
        </Link>
      </footer>
    </div>
  );
};

export default CalculatorLayout;
