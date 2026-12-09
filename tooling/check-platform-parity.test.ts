import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const { checkPlatformParity }: { checkPlatformParity: (root: string) => string[] } = await import(
  import.meta.resolve("./check-platform-parity.mjs")
);

const row = (webKeys: string, androidKeys: string) =>
  "| Fluxos | " + webKeys + " | " + androidKeys + " |\n";

test("the parity inventory requires nested routes and clinical sections on both clients", () => {
  const root = mkdtempSync(join(tmpdir(), "medsuite-parity-"));
  const web = "apps/web/src/";
  const android = "apps/android/src/";
  const docs = "docs/architecture/multiplatform-parity.md";
  const files = {
    [web + "router.tsx"]: `
      const chart = createRoute({getParentRoute: () => rootRoute, path: "/chart"});
      const trials = createRoute({getParentRoute: () => chart, path: "/reviews"});
      chart.addChildren([trials, createRoute({getParentRoute: () => chart, path: "labs"})]);
    `,
    [web + "features/patient-detail/index.tsx"]:
      'const patientTabs = [{id: "notes"}, {id: "results"}];',
    [web + "features/library/library-hub-page.tsx"]:
      'const sections = [{id: "templates"}] as const;',
    [web + "features/settings/settings-page.tsx"]:
      'const dailySections = [{id: "backups"}]; const adminSections = [{id: "backups"}];',
    [android + "navigation.ts"]: 'type Route = {name: "chart" | "reviews"} | {name: "settings"};',
    [android + "App.tsx"]: 'type Gate = {kind: "login"} | {kind: "ready"};',
    [android + "screens/patients/chart.tsx"]:
      'const tabs = [["notes", "Notas"], ["results", "Resultados"]] as const;',
    [android + "screens/library.tsx"]: 'const sections = [{id: "templates"}];',
    [android + "screens/settings.tsx"]: 'const pages = [["backups", "Backup"]];',
  };
  const write = (path: string, content: string) => {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  try {
    for (const [path, content] of Object.entries(files)) write(path, content);
    const title = "## Rotas e capacidades\n";
    const existing = row(
      "`rota:/chart` `prontuario:notes` `biblioteca:templates` `configuracoes:backups`",
      "`rota:chart` `rota:settings` `acesso:login` `acesso:ready` `prontuario:notes` `biblioteca:templates` `configuracoes:backups`",
    );
    write(docs, title + existing);
    expect(checkPlatformParity(root)).toEqual([
      "Web missing from parity matrix: rota:/chart/reviews",
      "Web missing from parity matrix: rota:/chart/labs",
      "Web missing from parity matrix: prontuario:results",
      "Android missing from parity matrix: rota:reviews",
      "Android missing from parity matrix: prontuario:results",
    ]);
    write(
      docs,
      title +
        existing +
        row(
          "`rota:/chart/reviews` `rota:/chart/labs` `prontuario:results`",
          "`rota:reviews` `prontuario:results`",
        ),
    );
    expect(checkPlatformParity(root)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
