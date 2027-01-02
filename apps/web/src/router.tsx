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
import { lazy, Suspense, type ComponentType } from "react";
import { RootLayout } from "./components/app-shell";
import { PageSkeleton, type PageSkeletonVariant } from "./components/page-skeleton";
import { Panel } from "./components/ui/primitives";
import { LoginPage, PairingPage, SetupPage } from "./features/auth-pages";
import { DashboardPage } from "./features/dashboard-page";
import {
  parseAgendaSearch,
  parsePendingSearch,
  parseAssistantSearch,
  parseLibrarySearch,
  parsePatientDetailSearch,
  parsePatientsSearch,
  parseSettingsSearch,
} from "./lib/route-search";

const loadAgendaPage = () => import("./features/agenda-page");
const loadEncountersPage = () => import("./features/encounters/encounters-page");
const loadLibraryHubPage = () => import("./features/library/library-hub-page");
const loadAssistantPage = () => import("./features/assistant/assistant-page");
const loadPendingPage = () => import("./features/pending/pending-page");
const loadNativeVaultLayout = () => import("./features/native-vault/layout");
const loadNativePatientsPage = () => import("./features/native-vault/patients");
const loadAuditPage = () => import("./features/audit-page");
const loadPatientDetailPage = () => import("./features/patient-detail/index");
const loadPatientsPage = () => import("./features/patients-page");
const loadPrintPage = () => import("./features/print-page");
const loadSettingsPage = () => import("./features/settings-page");
const loadMobileCapturePage = () => import("./features/mobile-capture/mobile-capture-page");
const loadMicrophoneModePage = () => import("./features/mobile-capture/microphone-mode-page");

const AgendaPage = lazy(async () => ({
  default: (await loadAgendaPage()).AgendaPage,
}));
const EncountersPage = lazy(async () => ({
  default: (await loadEncountersPage()).EncountersPage,
}));
const LibraryHubPage = lazy(async () => ({
  default: (await loadLibraryHubPage()).LibraryHubPage,
}));
const AssistantPage = lazy(async () => ({
  default: (await loadAssistantPage()).AssistantPage,
}));
const AssistantHistoryPage = lazy(async () => ({
  default: (await loadAssistantPage()).AssistantHistoryPage,
}));
const PendingPage = lazy(async () => ({
  default: (await loadPendingPage()).PendingPage,
}));
const NativeVaultLayout = lazy(async () => ({
  default: (await loadNativeVaultLayout()).NativeVaultLayout,
}));
const NativePatientsPage = lazy(async () => ({
  default: (await loadNativePatientsPage()).NativePatientsPage,
}));
const NativePatientPage = lazy(async () => ({
  default: (await loadNativePatientsPage()).NativePatientPage,
}));
const AuditPage = lazy(async () => ({
  default: (await loadAuditPage()).AuditPage,
}));
const PatientDetailPage = lazy(async () => ({
  default: (await loadPatientDetailPage()).PatientDetailPage,
}));
const PatientsPage = lazy(async () => ({
  default: (await loadPatientsPage()).PatientsPage,
}));
const PrintPage = lazy(async () => ({
  default: (await loadPrintPage()).PrintPage,
}));
const SettingsPage = lazy(async () => ({
  default: (await loadSettingsPage()).SettingsPage,
}));
const MobileCapturePage = lazy(async () => ({
  default: (await loadMobileCapturePage()).MobileCapturePage,
}));
const MicrophoneModePage = lazy(async () => ({
  default: (await loadMicrophoneModePage()).MicrophoneModePage,
}));

// Expose `.preload()` so TanStack Router `defaultPreload: "intent"` fetches
// route JS chunks on hover/focus (code only, zero PHI) without using
// `lazyRouteComponent`'s auto-reload fallback that could discard open drafts.
function preloadableRoute(
  loader: () => Promise<unknown>,
  Component: ComponentType,
  skeleton: PageSkeletonVariant = "page",
) {
  let loaded = false;
  let pending: Promise<void> | null = null;
  const preload = () => {
    if (loaded) return Promise.resolve();
    if (!pending) {
      pending = (async () => {
        try {
          await loader();
          loaded = true;
        } catch {
          // Defer load error recovery to actual navigation so hover preload
          // failures never force a page reload over unsaved clinical drafts.
        } finally {
          pending = null;
        }
      })();
    }
    return pending;
  };
  return Object.assign(
    function PreloadableRouteComponent() {
      return (
        <RouteSuspense variant={skeleton}>
          <Component />
        </RouteSuspense>
      );
    },
    { preload },
  );
}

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

function AgendaRoutePage() {
  const search = agendaRoute.useSearch();
  return (
    <AgendaPage
      date={search.date}
      status={search.status}
      newAppointment={search.new === 1}
      requestedPatientId={search.patientId}
    />
  );
}

const agendaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/agenda",
  validateSearch: parseAgendaSearch,
  component: preloadableRoute(loadAgendaPage, AgendaRoutePage, "list"),
});

const encountersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/encounters",
  component: preloadableRoute(loadEncountersPage, EncountersPage, "list"),
});

function LibraryRoutePage() {
  const search = libraryRoute.useSearch();
  return <LibraryHubPage section={search.section} createIntent={search.new} />;
}

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  validateSearch: parseLibrarySearch,
  component: preloadableRoute(loadLibraryHubPage, LibraryRoutePage),
});

// Prompts have one home: the Prompts tab of the library hub.
const libraryPromptsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library/prompts",
  beforeLoad: () => {
    throw redirect({ to: "/library", search: { section: "prompts" }, replace: true });
  },
});

const assistantRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat",
  validateSearch: parseAssistantSearch,
  component: preloadableRoute(loadAssistantPage, AssistantPage),
});

const assistantHistoryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chat/list",
  component: preloadableRoute(loadAssistantPage, AssistantHistoryPage),
});

function PendingRoutePage() {
  const { patientId, tab } = pendingRoute.useSearch();
  return (
    <PendingPage
      key={`${patientId ?? "all"}:${tab ?? "pending"}`}
      patientId={patientId}
      initialTab={tab}
    />
  );
}

const pendingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pending",
  validateSearch: parsePendingSearch,
  component: preloadableRoute(loadPendingPage, PendingRoutePage),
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

function PatientsRoutePage() {
  const search = patientsRoute.useSearch();
  return <PatientsPage newPatient={search.new === 1} />;
}

const patientsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/patients",
  validateSearch: parsePatientsSearch,
  component: preloadableRoute(loadPatientsPage, PatientsRoutePage, "list"),
});

const calculatorsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculators",
  validateSearch: parseHubSearch,
  component: lazyRouteComponent(
    () => import("./features/medcalc/medcalc-hub-page"),
    "MedCalcHubPage",
  ),
  pendingComponent: CalculatorPageSkeleton,
});

const calculatorsAboutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculators/about",
  component: lazyRouteComponent(
    () => import("./features/medcalc/medcalc-about-page"),
    "MedCalcAboutPage",
  ),
  pendingComponent: CalculatorPageSkeleton,
});

const calculatorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calculators/$calculatorId",
  validateSearch: parseCalculatorSearch,
  component: lazyRouteComponent(
    () => import("./features/medcalc/medcalc-calculator-page"),
    "MedCalcCalculatorPage",
  ),
  pendingComponent: CalculatorPageSkeleton,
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

function PatientDetailRoutePage() {
  const { patientId } = patientDetailRoute.useParams();
  const { tab } = patientDetailRoute.useSearch();
  return <PatientDetailPage key={patientId} patientId={patientId} tab={tab ?? "resumo"} />;
}

const patientDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/patients/$patientId",
  validateSearch: parsePatientDetailSearch,
  component: preloadableRoute(loadPatientDetailPage, PatientDetailRoutePage, "detail"),
});

const auditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/audit",
  component: preloadableRoute(loadAuditPage, AuditPage),
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  validateSearch: parseSettingsSearch,
  component: preloadableRoute(loadSettingsPage, SettingsPage),
});

const settingsTrashRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/trash",
  component: preloadableRoute(loadSettingsPage, SettingsPage),
});

const mobileCaptureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/capture/$encounterId",
  component: preloadableRoute(loadMobileCapturePage, CaptureRoutePage),
});

const microphoneRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/microphone",
  component: preloadableRoute(loadMicrophoneModePage, MicrophoneModePage),
});

function CaptureRoutePage() {
  const { encounterId } = mobileCaptureRoute.useParams();
  const captureToken = useCaptureToken();
  return <MobileCapturePage encounterId={encounterId} captureToken={captureToken} />;
}

function PrintPrescriptionRoutePage() {
  const { id } = printPrescriptionRoute.useParams();
  return <PrintPage kind="prescription" id={id} />;
}

const printPrescriptionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/prescriptions/$id",
  component: preloadableRoute(loadPrintPage, PrintPrescriptionRoutePage),
});

function PrintExamRequestRoutePage() {
  const { id } = printExamRequestRoute.useParams();
  return <PrintPage kind="examRequest" id={id} />;
}

const printExamRequestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/exam-requests/$id",
  component: preloadableRoute(loadPrintPage, PrintExamRequestRoutePage),
});

function PrintCertificateRoutePage() {
  const { id } = printCertificateRoute.useParams();
  return <PrintPage kind="certificate" id={id} />;
}

const printCertificateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/certificates/$id",
  component: preloadableRoute(loadPrintPage, PrintCertificateRoutePage),
});

function PrintChartSummaryRoutePage() {
  const { id } = printChartSummaryRoute.useParams();
  return <PrintPage kind="chartSummary" id={id} />;
}

const printChartSummaryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/print/patients/$id/summary",
  component: preloadableRoute(loadPrintPage, PrintChartSummaryRoutePage),
});

export function createPlumaRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultNotFoundComponent: NotFoundPage,
    // Intent preload fetches only the route chunk on hover/focus; route data
    // still loads through queries after navigation, never ahead of it.
    defaultPreload: "intent",
    // Details #7 prerequisite: returning from a detail restores the list
    // position instead of losing context. No shared-element expansion —
    // chart/encounter details are work pages, not quick-look cards.
    scrollRestoration: true,
  });
}

function NotFoundPage() {
  return (
    <div className="mx-auto max-w-xl">
      <Panel>
        <h1 className="text-xl font-semibold text-clinical-text">Página não encontrada</h1>
        <p className="mt-2 text-sm text-clinical-muted">Esta página não existe.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to="/"
            className="btn-primary inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium"
          >
            Voltar ao painel
          </Link>
          <Link
            to="/patients"
            className="inline-flex min-h-11 items-center rounded-md border border-clinical-border-strong bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle"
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
            className="inline-flex min-h-11 items-center rounded-md border border-clinical-border-strong bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle"
          >
            Ir para o painel clínico
          </Link>
        </div>
      </Panel>
    </div>
  );
}

function RouteSuspense({
  children,
  variant = "page",
}: {
  children: React.ReactNode;
  variant?: PageSkeletonVariant;
}) {
  return <Suspense fallback={<PageSkeleton variant={variant} />}>{children}</Suspense>;
}

function CalculatorPageSkeleton() {
  return <PageSkeleton variant="calculator" />;
}
const nativeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/vault",
  component: preloadableRoute(loadNativeVaultLayout, NativeVaultLayout),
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
  component: preloadableRoute(loadNativePatientsPage, NativePatientsPage),
});
function NativePatientRoutePage() {
  return <NativePatientPage patientId={nativePatientRoute.useParams().patientId} />;
}
const nativePatientRoute = createRoute({
  getParentRoute: () => nativeRoute,
  path: "/patients/$patientId",
  component: preloadableRoute(loadNativePatientsPage, NativePatientRoutePage),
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
