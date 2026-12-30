import {
  CalculatorDocumentation,
  CalculatorLayout,
  PatientTransferNavigation,
  PatientTransferProvider,
  catalogKey,
  getCalculatorMetadata,
  lazyCalculators,
  isCalculatorId,
  parseHubReturn,
  recordCalculatorOpened,
  useCalculatorPreferences,
  type CalculatorId,
} from "@pluma/medcalc-ui";
import { CatchBoundary, Link, getRouteApi, useLocation } from "@tanstack/react-router";
import { Suspense, useCallback, useEffect } from "react";
import { Skeleton } from "@pluma/ui";
import { isEngineCalculatorId } from "@pluma/medcalc-core";
import { EmptyState } from "../../components/ui/primitives";
import { ClinicalReviewPanel } from "../library/clinical-review-panel";
import { Delayed } from "../ui-feedback";
import { CalculatorFavoriteButton } from "./calculator-favorite-button";

const route = getRouteApi("/calculators/$calculatorId");
// Shell-shaped skeleton (inputs | result) so the documentation below is not
// pushed when the calculator chunk arrives. Bars imply no clinical value.
const calculatorLoading = (
  <div className="relative" aria-busy="true">
    <output className="absolute" aria-label="Carregando calculadora">
      <span className="sr-only">Carregando calculadora…</span>
    </output>
    <Delayed className="grid min-h-[28rem] items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="grid content-start gap-3 rounded-2xl border border-clinical-border bg-clinical-surface p-4">
        <Skeleton className="h-5 w-48 max-w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-2/3" />
        <Skeleton className="h-11 w-full" />
      </div>
      <div className="grid content-start gap-3 rounded-2xl border border-clinical-border bg-clinical-surface p-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-10 w-36 max-w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    </Delayed>
  </div>
);

function CalculatorLoadError() {
  return (
    <p role="alert" className="rounded-lg border border-clinical-border bg-clinical-surface p-4">
      Não foi possível abrir a calculadora. Atualize a página para tentar novamente.
    </p>
  );
}

export function MedCalcCalculatorPage() {
  const { calculatorId } = route.useParams();
  if (isCalculatorId(calculatorId)) {
    return <CalculatorPage key={calculatorId} calculatorId={calculatorId} />;
  }
  return (
    <EmptyState>
      <h1 className="text-lg font-semibold text-clinical-text">Calculadora não encontrada</h1>
      <p className="mt-1">Confira o endereço ou escolha uma ferramenta no MedCalc.</p>
      <Link
        to="/calculators"
        className="mt-3 inline-flex min-h-11 items-center font-semibold text-sage-800 underline dark:text-sage-200"
      >
        Voltar ao MedCalc
      </Link>
    </EmptyState>
  );
}

function CalculatorPage({ calculatorId }: { calculatorId: CalculatorId }) {
  const { tool: toolId } = route.useSearch();
  const navigate = route.useNavigate();
  const hubReturn = parseHubReturn(useLocation({ select: (location) => location.state.hubReturn }));
  const meta = getCalculatorMetadata(calculatorId);
  const tool = meta.tools?.find(({ id }) => id === toolId) ?? meta.tools?.[0];
  const engineCalculatorId =
    tool?.mode && isEngineCalculatorId(tool.mode)
      ? tool.mode
      : tool?.id && isEngineCalculatorId(tool.id)
        ? tool.id
        : meta.id;
  const hasEngineReview = isEngineCalculatorId(engineCalculatorId);
  const key = catalogKey(meta.id, tool?.id);
  const name = tool?.name ?? meta.name;
  const activeVersion = tool?.version ?? meta.version;
  const defaultSourceReference = (tool?.references ?? meta.references)[0];
  const { favorites, loaded: preferencesLoaded } = useCalculatorPreferences();
  const App = lazyCalculators[calculatorId];

  useEffect(() => {
    void recordCalculatorOpened(key);
  }, [key]);

  const changeTool = useCallback(
    async (id: string) => {
      if (!meta.tools?.some((candidate) => candidate.id === id)) return false;
      await navigate({
        search: { tool: id },
        state: (previous) => previous,
        resetScroll: false,
      });
      return true;
    },
    [meta.tools, navigate],
  );

  if (!App) throw new Error("A calculadora não foi registrada.");

  return (
    <CalculatorLayout
      title={name}
      subtitle={tool?.description ?? meta.description}
      version={activeVersion}
      hubReturn={hubReturn}
      actions={
        <CalculatorFavoriteButton
          entryKey={key}
          name={name}
          favorite={favorites.includes(key)}
          loading={!preferencesLoaded}
        />
      }
    >
      <CatchBoundary getResetKey={() => key} errorComponent={CalculatorLoadError}>
        <Suspense fallback={calculatorLoading}>
          <PatientTransferNavigation.Provider value={changeTool}>
            <PatientTransferProvider suite={meta.id} caseId={meta.id} activeTool={tool?.id}>
              <App meta={meta} tool={tool} onToolChange={changeTool} />
            </PatientTransferProvider>
          </PatientTransferNavigation.Provider>
        </Suspense>
      </CatchBoundary>
      <div className="mt-4">
        <CalculatorDocumentation key={key} meta={meta} tool={tool} />
      </div>
      {hasEngineReview ? (
        <div className="mx-auto mt-4 max-w-6xl">
          <ClinicalReviewPanel
            key={`${engineCalculatorId}/${activeVersion}`}
            itemKind="medcalc"
            itemId={engineCalculatorId}
            currentVersion={activeVersion}
            defaultSourceReference={defaultSourceReference}
            defaultAssociatedCalculatorId={engineCalculatorId}
          />
        </div>
      ) : null}
    </CalculatorLayout>
  );
}
