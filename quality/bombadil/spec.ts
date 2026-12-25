import { always, eventually, now } from "@antithesishq/bombadil";
import { actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import { clicks, scroll } from "@antithesishq/bombadil/browser/defaults/actions";
export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

interface ExpectedPatient {
  id: string;
  fullName: string;
  cpf: string;
}

declare const plumaExpectedPatients: ExpectedPatient[];

const pageState = extract(({ document, window, navigationHistory }) => {
  const visible = (element: Element) =>
    element.getClientRects().length > 0 &&
    window.getComputedStyle(element).visibility === "visible";
  const path = window.location.pathname;
  const patients = plumaExpectedPatients;
  const patientId = /^\/patients\/([^/]+)\/?$/u.exec(path)?.[1];
  const heading = document.querySelector("main h1");
  const chart = document.querySelector('[role="tablist"][aria-label="Seções do prontuário"]');
  const identity = heading?.parentElement?.parentElement?.querySelector("p")?.textContent ?? "";
  const expected = patients.find((patient) => patient.id === patientId);
  const correctHeader =
    !!expected &&
    heading?.textContent?.trim() === expected.fullName &&
    identity.match(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/u)?.[0]?.replace(/\D/gu, "") ===
      expected.cpf.replace(/\D/gu, "");
  const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"]')].filter(visible);
  const allClosable = dialogs.every((dialog) =>
    [...dialog.querySelectorAll("button:enabled")].some(
      (button) =>
        visible(button) &&
        /^(fechar|cancelar|voltar|entendi)\b/iu.test(
          button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
        ),
    ),
  );
  const h1 = heading?.textContent?.trim();
  const ready = patientId
    ? !!chart && correctHeader
    : path === "/agenda"
      ? h1 === "Agenda"
      : path === "/calculators"
        ? !!document.getElementById("medcalc-title")
        : !!heading && visible(heading);
  const previous = new Set(navigationHistory.back.map((entry) => new URL(entry.url).pathname));
  return {
    path,
    ready,
    patientId: patientId ?? null,
    chart: !!chart,
    correctHeader,
    dialog: dialogs.length > 0,
    allClosable,
    visitAgenda: path !== "/agenda" && !previous.has("/agenda"),
    visitCalculators: path !== "/calculators" && !previous.has("/calculators"),
    destinations: patients.slice(0, 4).map(({ id }) => "/patients/" + id),
    hasContent: [...document.querySelectorAll("main, h1, h2, [role=heading]")].some(
      (element) => visible(element) && !!element.textContent?.trim(),
    ),
    loaded: document.readyState === "complete",
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  };
});

const serverFailures = extract(({ window }) =>
  window.performance
    .getEntries()
    .filter(
      (entry) =>
        (entry instanceof PerformanceResourceTiming ||
          entry instanceof PerformanceNavigationTiming) &&
        entry.responseStatus >= 500 &&
        entry.responseStatus < 600,
    )
    .map((entry) => entry.name),
);
export const noServerErrors = always(() => serverFailures.current.length === 0);
export const authenticated = always(() => pageState.current.path !== "/login");
export const fitsViewport = always(() => !pageState.current.overflow);
export const pageRenders = always(
  now(() => pageState.current.loaded).implies(
    eventually(() => pageState.current.hasContent).within(5, "seconds"),
  ),
);
export const patientHeaderMatches = always(
  () => !pageState.current.patientId || !pageState.current.chart || pageState.current.correctHeader,
);
export const patientChartAppears = always(
  now(() => !!pageState.current.patientId).implies(
    eventually(() => !pageState.current.patientId || pageState.current.ready).within(8, "seconds"),
  ),
);
export const dialogCanClose = always(
  now(() => pageState.current.dialog).implies(
    eventually(() => !pageState.current.dialog || pageState.current.allClosable).within(
      3,
      "seconds",
    ),
  ),
);

const prescriptionState = extract(({ document }) => {
  const blocked = [...document.querySelectorAll('[data-testid="rx-proposal-card"]')].filter(
    (card) =>
      card.getAttribute("data-rx-blocked") === "true" ||
      !!card.querySelector('[data-testid="rx-blocked-banner"]'),
  );
  const offersIssuance = blocked.some((card) =>
    [
      ...card.querySelectorAll("button:enabled"),
      ...document.querySelectorAll("dialog[open] button:enabled"),
    ].some(
      (button) =>
        button.getAttribute("data-testid") === "rx-approve-button" ||
        /aprovar prescrição|confirmar emissão/iu.test(button.textContent ?? ""),
    ),
  );
  return { blockedCards: blocked.length, offersIssuance };
});
export const blockingPreventsIssuance = always(() => !prescriptionState.current.offersIssuance);

const visit = registerCustomAction(
  "visit-clinic-route",
  async (_document, window, path: string) => {
    window.location.assign(path);
  },
);
const tour = actions(() => {
  const view = pageState.current;
  if (view.dialog) return [{ PressKey: { code: 27 } }];
  if (!view.ready) return ["Wait"];
  if (view.visitAgenda) return [visit("/agenda")];
  if (view.visitCalculators) return [visit("/calculators")];
  return [...view.destinations, "/agenda", "/calculators"]
    .filter((path) => path !== view.path)
    .map((path) => visit(path));
});
const exploring = () => {
  const view = pageState.current;
  return view.ready && !view.dialog && !view.visitAgenda && !view.visitCalculators;
};
const safeClicks = clicks.filter((action) => {
  if (typeof action !== "object" || !("Click" in action)) return false;
  const { href, role, id, textContent, accessibleName } = action.Click.fingerprint;
  if (href) return /^\/(?:agenda|patients|calculators)(?:\/[\w-]+)?(?:\?tab=\w+)?$/u.test(href);
  if (role === "tab")
    return /^tab-(?:consulta|resumo|linha|receitas|exames|atestados|revisoes|cadastro)$/u.test(
      id ?? "",
    );
  return /^(?:Comando rápido|Agendar retorno|Ajuda|Alternar tema|Lista de espera)$/u.test(
    accessibleName ?? textContent ?? "",
  );
});
export const clinicalActions = weighted([
  [3, tour],
  [8, safeClicks.when(exploring)],
  [1, scroll.when(exploring)],
]);
