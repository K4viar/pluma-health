import { expect, test } from "bun:test";
import { chromium, expect as browserExpect } from "@playwright/test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Avatar,
  CheckmarkDraw,
  Dialog,
  Drawer,
  RollingNumber,
  NoiseRings,
  WaveBars,
  ArcRings,
  StaggerItem,
  Switch,
  Tabs,
  ToastProvider,
} from "../src";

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
      <CheckmarkDraw />
      <RollingNumber value={7} />
      <StaggerItem index={2}>Boas-vindas</StaggerItem>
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
  expect(html).toContain("app-check-path");
  expect(html).toContain("animation-delay:100ms");
});

test("loaders announce progress only when they carry a status", () => {
  const status = renderToStaticMarkup(<NoiseRings animation="think" size={32} />);
  expect(status).toContain("<output");
  expect(status).toContain('aria-label="Processando"');
  for (const loader of [
    <NoiseRings animation="voice" size={40} decorative />,
    <WaveBars animation="upload" size={18} decorative />,
    <ArcRings animation="transfer" size={20} decorative />,
  ]) {
    const markup = renderToStaticMarkup(loader);
    expect(markup).not.toContain("<output");
    expect(markup).toContain('aria-hidden="true"');
  }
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
      import { BlurSwap, CollapseItem, Dialog, Drawer, DropdownMenu, DropdownMenuItem, DropdownMenuSubmenu, ErrorShake, HoldToDeleteButton, Popover, PulseOnChange, RollingNumber, Switch, Tabs, ToastProvider, Tooltip, TooltipProvider, useToast } from ${JSON.stringify(resolve("../src/index.ts"))};

      function Example() {
        const [modal, setModal] = useState(null);
        const [tab, setTab] = useState("resumo");
        const [checked, setChecked] = useState(false);
        const [archived, setArchived] = useState(false);
        const [chosenAction, setChosenAction] = useState("");
        const [held, setHeld] = useState(false);
        const [leaving, setLeaving] = useState(false);
        const [collapsed, setCollapsed] = useState(false);
        const [count, setCount] = useState(2);
        const [copied, setCopied] = useState(false);
        const [shakes, setShakes] = useState(0);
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
          <DropdownMenu label="Exportar" trigger="Abrir exportar">
            <DropdownMenuItem>Item um</DropdownMenuItem>
            <DropdownMenuSubmenu label="Compartilhar">
              <DropdownMenuItem onClick={() => setChosenAction("Por e-mail")}>Por e-mail</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setChosenAction("Copiar link")}>Copiar link</DropdownMenuItem>
            </DropdownMenuSubmenu>
            <DropdownMenuSubmenu label="Imprimir à esquerda" side="left">
              <DropdownMenuItem onClick={() => setChosenAction("Resumo PDF")}>Resumo PDF</DropdownMenuItem>
            </DropdownMenuSubmenu>
            <DropdownMenuItem>Item final</DropdownMenuItem>
          </DropdownMenu>
          <Tooltip label="Negrito"><button aria-label="Negrito">B</button></Tooltip>
          <Tooltip label="Itálico"><button aria-label="Itálico">I</button></Tooltip>
          <HoldToDeleteButton label="Segure para apagar item" onConfirm={() => setHeld(true)} />
          <p data-testid="held">{held ? "Apagado" : "Mantido"}</p>
          <button onClick={() => setLeaving(true)}>Remover linha</button>
          <CollapseItem leaving={leaving} onCollapsed={() => setCollapsed(true)}>
            <p>Linha removível</p>
          </CollapseItem>
          <p data-testid="collapsed">{collapsed ? "Colapsou" : "Aberta"}</p>
          <button onClick={() => { toast({ title: "Aviso um" }); toast({ title: "Aviso dois" }); toast({ title: "Aviso três", action: { label: "Desfazer aviso", onClick: () => {} } }); }}>Disparar avisos</button>
          <Popover label="Detalhes" trigger="Ver detalhes">
            <button>Detalhe secundário</button>
          </Popover>
          <button>Fora do painel</button>
          <button onClick={() => {
            setArchived(true);
            toast({ title: "Registro arquivado", tone: "success", action: { label: "Desfazer", onClick: () => setArchived(false) } });
          }}>Arquivar</button>
          <p>{archived ? "Arquivado" : "Ativo"}</p>
          <button onClick={() => setCount(count + 1)}>Adicionar favorito</button>
          <p>Favoritos <PulseOnChange value={count}><span data-testid="fav-count">{count}</span></PulseOnChange></p>
          <p>Pendências <RollingNumber value={count} /></p>
          <button onClick={() => setCopied(!copied)}><BlurSwap swapKey={copied ? "copiado" : "copiar"}>{copied ? "Copiado" : "Copiar"}</BlurSwap></button>
          <button onClick={() => setShakes(shakes + 1)}>Tentar PIN</button>
          <ErrorShake shakeKey={shakes}><label>PIN <input aria-invalid={shakes > 0} /></label>{shakes > 0 ? <p role="alert">PIN inválido.</p> : null}</ErrorShake>
        </>;
      }

      createRoot(document.querySelector("#root")).render(<ToastProvider><TooltipProvider><Example /></TooltipProvider></ToastProvider>);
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

        // Safe triangle: diagonal from the submenu trigger to the far item
        // keeps the submenu open; the item still activates.
        await page.getByRole("button", { name: "Exportar", exact: true }).click();
        const submenuTrigger = page.getByRole("menuitem", { name: "Compartilhar" });
        const triggerBox = await submenuTrigger.boundingBox();
        if (!triggerBox) throw new Error("Submenu trigger sem caixa");
        await page.mouse.move(
          triggerBox.x + triggerBox.width / 2,
          triggerBox.y + triggerBox.height / 2,
        );
        const farItem = page.getByRole("menuitem", { name: "Copiar link" });
        await browserExpect(farItem).toBeVisible();
        const farBox = await farItem.boundingBox();
        if (!farBox) throw new Error("Item do submenu sem caixa");
        await page.mouse.move(farBox.x + farBox.width / 2, farBox.y + farBox.height / 2, {
          steps: 12,
        });
        await browserExpect(farItem).toBeVisible();
        await farItem.click();
        await browserExpect(page.getByTestId("chosen-action")).toHaveText("Copiar link");

        // Clicking a submenu trigger toggles it without closing the parent menu (touch/click),
        // and side="left" opens with ArrowLeft and closes back with ArrowRight.
        await page.getByRole("button", { name: "Exportar", exact: true }).click();
        const leftSubTrigger = page.getByRole("menuitem", { name: "Imprimir à esquerda" });
        await leftSubTrigger.click();
        const pdfItem = page.getByRole("menuitem", { name: "Resumo PDF" });
        await browserExpect(pdfItem).toBeVisible();
        await leftSubTrigger.focus();
        await page.keyboard.press("Escape");
        await browserExpect(pdfItem).toBeHidden();
        await browserExpect(leftSubTrigger).toBeFocused();
        await page.keyboard.press("ArrowLeft");
        await browserExpect(pdfItem).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await browserExpect(pdfItem).toBeHidden();
        await browserExpect(leftSubTrigger).toBeFocused();
        await leftSubTrigger.click();
        await browserExpect(page.getByRole("menu", { name: "Exportar" })).toHaveClass(
          /\bsm:overflow-visible\b/u,
        );
        await pdfItem.click();
        await browserExpect(page.getByTestId("chosen-action")).toHaveText("Resumo PDF");

        // Instant tooltips: first waits, neighbour inside the grace window is instant,
        // and Escape dismisses a hovered tooltip even without keyboard focus.
        const bold = page.getByRole("button", { name: "Negrito" });
        await bold.hover();
        await browserExpect(page.getByRole("tooltip", { name: "Negrito" })).toBeHidden();
        await browserExpect(page.getByRole("tooltip", { name: "Negrito" })).toBeVisible({
          timeout: 2000,
        });
        await page.getByRole("button", { name: "Itálico" }).hover();
        await browserExpect(page.getByRole("tooltip", { name: "Itálico" })).toBeVisible({
          timeout: 300,
        });
        await page.keyboard.press("Escape");
        await browserExpect(page.getByRole("tooltip", { name: "Itálico" })).toBeHidden();

        // Hold to delete: a quick press cancels, a sustained press confirms.
        const hold = page.getByRole("button", { name: "Segure para apagar item" });
        const holdBox = await hold.boundingBox();
        if (!holdBox) throw new Error("Hold sem caixa");
        await page.mouse.move(holdBox.x + holdBox.width / 2, holdBox.y + holdBox.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(200);
        await page.mouse.up();
        await browserExpect(page.getByTestId("held")).toHaveText("Mantido");
        await page.mouse.down();
        await page.waitForTimeout(1200);
        await page.mouse.up();
        await browserExpect(page.getByTestId("held")).toHaveText("Apagado");

        // Delete collapse completes and reports back.
        await page.getByRole("button", { name: "Remover linha" }).click();
        await browserExpect(page.getByTestId("collapsed")).toHaveText("Colapsou", {
          timeout: 2000,
        });

        // Toast stack: front legible, behind hidden until hover expands;
        // interacting outside dismisses plain confirmations while keeping action toasts.
        await page.getByRole("button", { name: "Disparar avisos" }).click();
        await browserExpect(page.getByText("Aviso três")).toBeVisible();
        await browserExpect(page.getByRole("button", { name: "Desfazer aviso" })).toBeVisible();
        await page.getByText("Aviso três").hover();
        await browserExpect(page.getByText("Aviso um")).toBeVisible();
        await browserExpect(page.getByText("Aviso dois")).toBeVisible();
        // Confirmation feedback: pulse once, rolling delta as text, blur
        // swap label, shake beside a persistent error message.
        await page.getByRole("button", { name: "Adicionar favorito" }).click();
        await browserExpect(page.getByText("Aviso um")).toBeHidden();
        await browserExpect(page.getByText("Aviso dois")).toBeHidden();
        await browserExpect(page.getByText("Aviso três")).toBeVisible();
        await browserExpect(page.getByTestId("fav-count")).toHaveText("3");
        await browserExpect(page.locator("[data-pulse-count='1']")).toBeVisible();
        await browserExpect(page.getByText("↑1")).toBeVisible();
        await page.getByRole("button", { name: "Copiar", exact: true }).click();
        await browserExpect(page.getByRole("button", { name: "Copiado" })).toBeVisible();
        // ErrorShake keeps the wrapped input mounted and focused across consecutive refusals.
        const pinInput = page.getByLabel("PIN");
        await pinInput.focus();
        await pinInput.fill("1234");
        await page.getByRole("button", { name: "Tentar PIN" }).dispatchEvent("click");
        await browserExpect(page.getByRole("alert")).toHaveText("PIN inválido.");
        await browserExpect(page.locator(".app-error-shake")).toBeVisible();
        await browserExpect(pinInput).toBeFocused();
        await page.getByRole("button", { name: "Tentar PIN" }).dispatchEvent("click");
        await browserExpect(page.locator(".app-error-shake-alt")).toBeVisible();
        await browserExpect(pinInput).toBeFocused();
      } finally {
        await browser.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);
