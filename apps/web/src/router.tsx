import { parseCalculatorSearch, parseHubSearch } from "@pluma/medcalc-ui/registry/searchParams";
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Link,
  Navigate,
  Outlet,
  redirect,
  useLocation,
  useMatchRoute,
} from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { lazy, Suspense } from "react";
import { RootLayout } from "./components/app-shell";
import { PageSkeleton } from "./components/page-skeleton";
import { Panel } from "./components/ui/primitives";
import { LoginPage, PairingPage, SetupPage } from "./features/auth-pages";
import { DashboardPage } from "./features/dashboard-page";
import {
  parseAgendaSearch,
  parsePendingSearch,
  parseAssistantSearch,
  parsePatientDetailSearch,
  parsePatientsSearch,
  parseSettingsSearch,
} from "./lib/route-search";
const AgendaPage = lazy(async () => ({
  default: (await import("./features/agenda-page")).AgendaPage,
}));
const EncountersPage = lazy(async () => ({
  default: (await import("./features/encounters/encounters-page")).EncountersPage,
}));
const LibraryHubPage = lazy(async () => ({
  default: (await import("./features/library/library-hub-page")).LibraryHubPage,
}));
const LibraryPromptsPage = lazy(async () => ({
  default: (await import("./features/library/prompts-section")).LibraryPromptsPage,
}));
const AssistantPage = lazy(async () => ({
  default: (await import("./features/assistant/assistant-page")).AssistantPage,
}));
const AssistantHistoryPage = lazy(async () => ({
  default: (await import("./features/assistant/assistant-page")).AssistantHistoryPage,
}));
const PendingPage = lazy(async () => ({
  default: (await import("./features/pending/pending-page")).PendingPage,
}));
const NativeVaultLayout = lazy(async () => ({
  default: (await import("./features/native-vault/layout")).NativeVaultLayout,
}));
const NativePatientsPage = lazy(async () => ({
  default: (await import("./features/native-vault/patients")).NativePatientsPage,
}));
const NativePatientPage = lazy(async () => ({
  default: (await import("./features/native-vault/patients")).NativePatientPage,
}));
const AuditPage = lazy(async () => ({
  default: (await import("./features/audit-page")).AuditPage,
}));
const PatientDetailPage = lazy(async () => ({
  default: (await import("./features/patient-detail/index")).PatientDetailPage,
}));
const PatientsPage = lazy(async () => ({
  default: (await import("./features/patients-page")).PatientsPage,
}));
const PrintPage = lazy(async () => ({
  default: (await import("./features/print-page")).PrintPage,
}));
const SettingsPage = lazy(async () => ({
  default: (await import("./features/settings-page")).SettingsPage,
}));

const MobileCapturePage = lazy(async () => ({
  default: (await import("./features/mobile-capture/mobile-capture-page")).MobileCapturePage,
}));
const MicrophoneModePage = lazy(async () => ({
  default: (await import("./features/mobile-capture/microphone-mode-page")).MicrophoneModePage,
}));

const rootRoute = createRootRoute({
  component: AppRoot,
  notFoundComponent: NotFoundPage,
});

function useCaptureToken() {
  const search = useLocation({ select: (location) => location.searchStr });
  return new URLSearchParams(search).get("captureToken")?.trim() || null;
}

function AppRoot() {
  const matchRoute = useMatchRoute();
  const captureToken = useCaptureToken();
  return captureToken && matchRoute({ to: mobileCaptureRoute.fullPath, fuzzy: false }) ? (
    <Outlet />
  ) : (
    <RootLayout />
  );
}

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: DashboardPage,
});

const agendaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/agenda",
  validateSearch: parseAgendaSearch,
  component: () => {
    const search = agendaRoute.useSearch();
    return (
      <RouteSuspense>
        <AgendaPage
          date={search.date}
          status={search.status}
          newAppointment={search.new === 1}
          requestedPatientId={search.patientId}
        />
      </RouteSuspense>
    );
  },
});

const encountersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/encounters",
  component: () => (
    <RouteSuspense>
      <EncountersPage />
    </RouteSuspense>
  ),
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  component: () => (
    <RouteSuspense>
      <LibraryHubPage />
    </RouteSuspense>
  ),
});

const libraryPromptsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library/prompts",
  component: () => (
    <RouteSuspense>
      <LibraryPromptsPage />
    </RouteSuspense>
  ),
});

const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat",
  validateSearch: parseAssistantSearch,
  component: () => (
    <RouteSuspense>
      <AssistantPage />
    </RouteSuspense>
  ),
});

const assistantHistoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat/list",
  component: () => (
    <RouteSuspense>
      <AssistantHistoryPage />
    </RouteSuspense>
  ),
});

const pendingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pending",
  validateSearch: parsePendingSearch,
  component: () => {
    const { patientId } = pendingRoute.useSearch();
    return (
      <RouteSuspense>
        <PendingPage key={patientId ?? "all"} patientId={patientId} />
      </RouteSuspense>
    );
  },
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  component: SetupPage,
});

const pairingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pairing",
  component: PairingPage,
});

const patientsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/patients",
  validateSearch: parsePatientsSearch,
  component: () => {
    const search = patientsRoute.useSearch();
    return (
      <RouteSuspense>
        <PatientsPage newPatient={search.new === 1} />
      </RouteSuspense>
    );
  },
});

const calculatorsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculators",
  validateSearch: parseHubSearch,
  component: lazyRouteComponent(
    () => import("./features/medcalc/medcalc-hub-page"),
    "MedCalcHubPage",
  ),
  pendingComponent: PageSkeleton,
});

const calculatorsAboutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculators/about",
  component: lazyRouteComponent(
    () => import("./features/medcalc/medcalc-about-page"),
    "MedCalcAboutPage",
  ),
  pendingComponent: PageSkeleton,
});

const calculatorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculators/$calculatorId",
  validateSearch: parseCalculatorSearch,
  component: lazyRouteComponent(
    () => import("./features/medcalc/medcalc-calculator-page"),
    "MedCalcCalculatorPage",
  ),
  pendingComponent: PageSkeleton,
});

const legacyCalculatorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculator/$id",
  validateSearch: parseCalculatorSearch,
  beforeLoad: ({ params, search, location }) => {
    throw redirect({
      to: "/calculators/$calculatorId",
      params: { calculatorId: params.id },
      search,
      hash: location.hash,
      state: location.state,
      replace: true,
    });
  },
});

const patientDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/patients/$patientId",
  validateSearch: parsePatientDetailSearch,
  component: () => {
    const { patientId } = patientDetailRoute.useParams();
    const { tab } = patientDetailRoute.useSearch();
    return (
      <RouteSuspense>
        <PatientDetailPage key={patientId} patientId={patientId} tab={tab ?? "resumo"} />
      </RouteSuspense>
    );
  },
});

const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit",
  component: () => (
    <RouteSuspense>
      <AuditPage />
    </RouteSuspense>
  ),
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  validateSearch: parseSettingsSearch,
  component: () => (
    <RouteSuspense>
      <SettingsPage />
    </RouteSuspense>
  ),
});

const settingsTrashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/trash",
  component: () => (
    <RouteSuspense>
      <SettingsPage />
    </RouteSuspense>
  ),
});

const mobileCaptureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/capture/$encounterId",
  component: CaptureRoutePage,
});

const microphoneRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/microphone",
  component: () => (
    <RouteSuspense>
      <MicrophoneModePage />
    </RouteSuspense>
  ),
});

function CaptureRoutePage() {
  const { encounterId } = mobileCaptureRoute.useParams();
  const captureToken = useCaptureToken();
  return (
    <RouteSuspense>
      <MobileCapturePage encounterId={encounterId} captureToken={captureToken} />
    </RouteSuspense>
  );
}

const printPrescriptionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/prescriptions/$id",
  component: () => {
    const { id } = printPrescriptionRoute.useParams();
    return (
      <RouteSuspense>
        <PrintPage kind="prescription" id={id} />
      </RouteSuspense>
    );
  },
});

const printExamRequestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/exam-requests/$id",
  component: () => {
    const { id } = printExamRequestRoute.useParams();
    return (
      <RouteSuspense>
        <PrintPage kind="examRequest" id={id} />
      </RouteSuspense>
    );
  },
});

const printCertificateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/certificates/$id",
  component: () => {
    const { id } = printCertificateRoute.useParams();
    return (
      <RouteSuspense>
        <PrintPage kind="certificate" id={id} />
      </RouteSuspense>
    );
  },
});

const printChartSummaryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/patients/$id/summary",
  component: () => {
    const { id } = printChartSummaryRoute.useParams();
    return (
      <RouteSuspense>
        <PrintPage kind="chartSummary" id={id} />
      </RouteSuspense>
    );
  },
});

export function createPlumaRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultNotFoundComponent: NotFoundPage,
    // Intent preload fetches only the route chunk on hover/focus; route data
    // still loads through queries after navigation, never ahead of it.
    defaultPreload: "intent",
  });
}

function NotFoundPage() {
  return (
    <div className="mx-auto max-w-xl">
      <Panel>
        <h1 className="text-xl font-semibold text-clinical-text">Página não encontrada</h1>
        <p className="mt-2 text-sm text-clinical-muted">
          O endereço acessado não corresponde a nenhuma tela ativa deste prontuário.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to="/"
            className="btn-primary inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium"
          >
            Voltar ao painel
          </Link>
          <Link
            to="/patients"
            className="inline-flex min-h-10 items-center rounded-md border border-clinical-border-strong bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle"
          >
            Ir para pacientes
          </Link>
        </div>
      </Panel>
    </div>
  );
}

function NativeNotFoundPage() {
  return (
    <div className="mx-auto max-w-xl">
      <Panel>
        <h1 className="text-xl font-semibold text-clinical-text">Página não encontrada</h1>
        <p className="mt-2 text-sm text-clinical-muted">
          O endereço acessado não existe no módulo de cofre nativo.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to="/vault/patients"
            className="btn-primary inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium"
          >
            Voltar para pacientes
          </Link>
          <Link
            to="/"
            className="inline-flex min-h-10 items-center rounded-md border border-clinical-border-strong bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle"
          >
            Ir para o painel clínico
          </Link>
        </div>
      </Panel>
    </div>
  );
}

function RouteSuspense({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<PageSkeleton />}>{children}</Suspense>;
}
const nativeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/vault",
  component: () => (
    <RouteSuspense>
      <NativeVaultLayout />
    </RouteSuspense>
  ),
  notFoundComponent: NativeNotFoundPage,
});
const nativeIndexRoute = createRoute({
  getParentRoute: () => nativeRoute,
  path: "/",
  component: () => <Navigate to="/vault/patients" replace />,
});
const nativePatientsRoute = createRoute({
  getParentRoute: () => nativeRoute,
  path: "/patients",
  component: () => (
    <RouteSuspense>
      <NativePatientsPage />
    </RouteSuspense>
  ),
});
const nativePatientRoute = createRoute({
  getParentRoute: () => nativeRoute,
  path: "/patients/$patientId",
  component: () => (
    <RouteSuspense>
      <NativePatientPage patientId={nativePatientRoute.useParams().patientId} />
    </RouteSuspense>
  ),
});
const nativeSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/vault/settings",
  component: () => <Navigate to="/settings" search={{ section: "vault" }} replace />,
});
const routeTree = rootRoute.addChildren([
  nativeRoute.addChildren([nativeIndexRoute, nativePatientsRoute, nativePatientRoute]),
  nativeSettingsRoute,
  dashboardRoute,
  agendaRoute,
  encountersRoute,
  libraryRoute,
  libraryPromptsRoute,
  assistantRoute,
  assistantHistoryRoute,
  pendingRoute,
  loginRoute,
  setupRoute,
  pairingRoute,
  patientsRoute,
  patientDetailRoute,
  calculatorsRoute,
  calculatorsAboutRoute,
  calculatorRoute,
  legacyCalculatorRoute,
  auditRoute,
  settingsRoute,
  settingsTrashRoute,
  mobileCaptureRoute,
  microphoneRoute,
  printPrescriptionRoute,
  printExamRequestRoute,
  printCertificateRoute,
  printChartSummaryRoute,
]);
