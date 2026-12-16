import { expect, test } from "bun:test";
import { chromium, expect as browserExpect } from "@playwright/test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Avatar, Dialog, Drawer, Switch, Tabs, ToastProvider } from "../src";

test("renders the supplied labels and selected state", () => {
  const html = renderToStaticMarkup(
    <ToastProvider>
      <Avatar name="Álvaro de Sá" />
      <Avatar name="Dra. Marina Silva" />
      <Dialog title="Revisão" description="Revise o cadastro" open onClose={() => {}}>
        <p>Cadastro</p>
      </Dialog>
      <Drawer title="Filtros" open={false} onClose={() => {}}>
        <p>Selecionar o período</p>
      </Drawer>
      <Tabs
        label="Prontuário"
        value="resumo"
        onChange={() => {}}
        tabs={[
          { value: "resumo", label: "Resumo", content: "Resumo do cadastro" },
          { value: "historico", label: "Histórico", content: "Histórico do cadastro" },
        ]}
      />

      <Switch label="Modo performance" checked onChange={() => {}} />
    </ToastProvider>,
  );
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain(">ÁS</span>");
  expect(html).toContain(">MS</span>");
  expect(html).toContain('<dialog aria-modal="true"');
  expect(html).toContain("Revise o cadastro");
  expect(html).not.toContain("Selecionar o período");
  expect(html).toContain('aria-selected="true" tabindex="0"');
  expect(html).toContain('aria-selected="false" tabindex="-1"');
  expect(html).toContain('role="switch" aria-checked="true"');
});

const resolve = (specifier: string) => fileURLToPath(import.meta.resolve(specifier));

test.skipIf(!existsSync(chromium.executablePath()))(
  "supports native keyboard, backdrop and toast actions in Chromium",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-ui-primitives-"));
    const entry = join(directory, "entry.tsx");

    try {
      await Bun.write(
        entry,
        `
      import React, { useState } from ${JSON.stringify(resolve("react"))};
      import { createRoot } from ${JSON.stringify(resolve("react-dom/client"))};
      import { Dialog, Drawer, DropdownMenu, DropdownMenuItem, Popover, Switch, Tabs, ToastProvider, useToast } from ${JSON.stringify(resolve("../src/index.ts"))};

      function Example() {
        const [modal, setModal] = useState(null);
        const [tab, setTab] = useState("resumo");
        const [checked, setChecked] = useState(false);
        const [archived, setArchived] = useState(false);
        const [chosenAction, setChosenAction] = useState("");
        const { toast } = useToast();

        return <>
          <button onClick={() => setModal("dialog")}>Revisar</button>
          <button onClick={() => setModal("drawer")}>Abrir filtros</button>
          <Dialog open={modal === "dialog"} title="Revisão" description="Revise o cadastro" onClose={() => setModal(null)}>
            <button data-dialog-initial-focus>Conferir</button>
          </Dialog>
          <Drawer open={modal === "drawer"} title="Filtros" side="left" onClose={() => setModal(null)}>
            <label>Período <input /></label>
          </Drawer>
          <Tabs label="Prontuário" value={tab} onChange={setTab} variant="pill" tabs={[
            { value: "resumo", label: "Resumo", content: "Resumo do cadastro" },
            { value: "historico", label: "Histórico", content: "Histórico do cadastro" },
          ]} />
          <Switch label="Modo performance" checked={checked} onChange={setChecked} />
          <DropdownMenu label="Ações" trigger="Abrir ações">
            <DropdownMenuItem onClick={() => setChosenAction("Primeira ação")}>Primeira ação</DropdownMenuItem>
            <DropdownMenuItem disabled>Indisponível</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setChosenAction("Última ação")}>Última ação</DropdownMenuItem>
          </DropdownMenu>
          <p data-testid="chosen-action">{chosenAction}</p>
          <Popover label="Detalhes" trigger="Ver detalhes">
            <button>Detalhe secundário</button>
          </Popover>
          <button>Fora do painel</button>
          <button onClick={() => {
            setArchived(true);
            toast({ title: "Registro arquivado", tone: "success", action: { label: "Desfazer", onClick: () => setArchived(false) } });
          }}>Arquivar</button>
          <p>{archived ? "Arquivado" : "Ativo"}</p>
        </>;
      }

      createRoot(document.querySelector("#root")).render(<ToastProvider><Example /></ToastProvider>);
    `,
      );

      const build = await Bun.build({
        entrypoints: [entry],
        target: "browser",
        format: "iife",
        plugins: [
          {
            name: "resolve-react-for-temp-entry",
            setup(buildLocal) {
              buildLocal.onResolve({ filter: /^react\/jsx(?:-dev)?-runtime$/u }, ({ path }) => ({
                path: resolve(path),
              }));
            },
          },
        ],
      });
      const bundle = build.outputs[0];
      if (!bundle) throw new Error("Bundle do teste indisponível");

      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.setContent('<div id="root"></div>');
        await page.addScriptTag({ content: await bundle.text() });
        const opener = page.getByRole("button", { name: "Revisar" });
        await opener.click();
        const dialog = page.getByRole("dialog", { name: "Revisão" });
        await browserExpect(dialog).toHaveAccessibleDescription("Revise o cadastro");
        await browserExpect(dialog.getByRole("button", { name: "Conferir" })).toBeFocused();
        await page.keyboard.press("Tab");
        await browserExpect(dialog.getByRole("button", { name: "Fechar" })).toBeFocused();
        await page.keyboard.press("Escape");
        await browserExpect(dialog).toBeHidden();
        await browserExpect(opener).toBeFocused();

        const drawerOpener = page.getByRole("button", { name: "Abrir filtros" });
        await drawerOpener.click();
        const drawer = page.getByRole("dialog", { name: "Filtros" });
        await browserExpect(drawer.getByRole("textbox", { name: "Período" })).toBeVisible();
        await page.mouse.click(0, 0);
        await browserExpect(drawer).toBeHidden();
        await browserExpect(drawerOpener).toBeFocused();

        await page.getByRole("tab", { name: "Resumo" }).press("ArrowRight");
        await browserExpect(page.getByRole("tab", { name: "Histórico" })).toBeFocused();
        await browserExpect(page.getByRole("tabpanel", { name: "Histórico" })).toHaveText(
          "Histórico do cadastro",
        );
        const toggle = page.getByRole("switch", { name: "Modo performance" });
        await toggle.press("Space");
        await browserExpect(toggle).toBeChecked();

        const menuOpener = page.getByRole("button", { name: "Ações", exact: true });
        await menuOpener.press("ArrowUp");
        const menu = page.getByRole("menu", { name: "Ações" });
        await browserExpect(menu.getByRole("menuitem", { name: "Última ação" })).toBeFocused();
        await page.keyboard.press("Home");
        await browserExpect(menu.getByRole("menuitem", { name: "Primeira ação" })).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await browserExpect(menu.getByRole("menuitem", { name: "Última ação" })).toBeFocused();
        await page.keyboard.press("Enter");
        await browserExpect(page.getByTestId("chosen-action")).toHaveText("Última ação");
        await browserExpect(menu).toBeHidden();
        await browserExpect(menuOpener).toBeFocused();
        await menuOpener.press("ArrowDown");
        await page.keyboard.press("Escape");
        await browserExpect(menu).toBeHidden();
        await browserExpect(menuOpener).toBeFocused();

        const popoverOpener = page.getByRole("button", { name: "Detalhes", exact: true });
        await popoverOpener.click();
        const popover = page.getByRole("dialog", { name: "Detalhes", exact: true });
        await browserExpect(popover).toBeFocused();
        await page.keyboard.press("Tab");
        await browserExpect(
          popover.getByRole("button", { name: "Detalhe secundário" }),
        ).toBeFocused();
        await page.keyboard.press("Tab");
        await browserExpect(popover).toBeHidden();
        await browserExpect(page.getByRole("button", { name: "Fora do painel" })).toBeFocused();
        await popoverOpener.click();
        await page.keyboard.press("Escape");
        await browserExpect(popover).toBeHidden();
        await browserExpect(popoverOpener).toBeFocused();

        await page.getByRole("button", { name: "Arquivar" }).click();
        await browserExpect(page.getByRole("status")).toHaveText("Registro arquivado");
        await page.getByRole("button", { name: "Desfazer" }).press("Enter");
        await browserExpect(page.getByText("Ativo", { exact: true })).toBeVisible();
        await browserExpect(page.getByRole("status")).toBeHidden();
      } finally {
        await browser.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  15_000,
);
