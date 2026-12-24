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
import { EmptyState, LoadingNotice } from "../../components/ui/primitives";
import { CalculatorFavoriteButton } from "./calculator-favorite-button";

const route = getRouteApi("/calculators/$calculatorId");
const calculatorLoading = (
  <LoadingNotice kind="load" size={24} className="py-4 text-sm text-clinical-muted">
    Carregando calculadora...
  </LoadingNotice>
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
  const key = catalogKey(meta.id, tool?.id);
  const name = tool?.name ?? meta.name;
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
      version={tool?.version ?? meta.version}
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
    </CalculatorLayout>
  );
}
