import { chromium } from "@playwright/test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

declare global {
  interface Window {
    renderGallery: (count: number, gallery: boolean) => void;
    oxynPaintCounts: () => number[];
  }
}

const directory = mkdtempSync(join(tmpdir(), "pluma-oxyn-bench-"));
const output = resolve(process.env.OXYN_AUDIT_OUT ?? "output/oxyn-audit");
mkdirSync(output, { recursive: true });
const source = (specifier: string) =>
  specifier.startsWith(".")
    ? fileURLToPath(import.meta.resolve(specifier))
    : Bun.resolveSync(specifier, resolve("packages/ui"));
const entry = join(directory, "gallery.tsx");
try {
  await Bun.write(
    entry,
    `
    import React from ${JSON.stringify(source("react"))};
    import { createRoot } from ${JSON.stringify(source("react-dom/client"))};
    import { ArcRings, DotCircle, DotSquare, NoiseRings, WaveBars } from ${JSON.stringify(source("../../packages/ui/src/index.ts"))};
    const root = createRoot(document.querySelector('#root'));
    const kinds = ['load', 'search', 'ping', 'upload', 'process', 'await', 'read', 'edit', 'analyze', 'listen', 'respond', 'sync', 'download', 'vault', 'transfer', 'assemble', 'wave', 'wave-ping', 'wave-upload', 'voice'];
    function Indicator({ kind, size }) {
      const props = { size, decorative: true, color: 'currentColor' };
      switch (kind) {
        case 'read': case 'edit': return <DotSquare {...props} animation={kind}/>;
        case 'analyze': case 'listen': case 'respond': return <NoiseRings {...props} animation={kind}/>;
        case 'sync': case 'download': return <NoiseRings {...props} animation="transfer" direction={kind === 'sync' ? 'out' : 'in'}/>;
        case 'voice': return <NoiseRings {...props} animation="voice" size={128} lines={4} amplitude={9} lineWidth={1.5} lineSpacing={4} level={.7}/>;
        case 'vault': return <ArcRings {...props} animation="work"/>;
        case 'transfer': case 'assemble': return <ArcRings {...props} animation={kind}/>;
        case 'wave': case 'wave-ping': case 'wave-upload': return <WaveBars {...props} animation={kind === 'wave' ? 'think' : kind.slice(5)}/>;
        default: return <DotCircle {...props} animation={kind}/>;
      }
    }
    window.renderGallery = (count, gallery = false) => root.render(<div className="gallery">{Array.from({ length: count }, (_, i) => {
      const kind = kinds[i % kinds.length];
      return <div className="tile" key={i}><Indicator kind={kind} size={gallery ? 42 : 20}/>{gallery && <span>{kind}</span>}</div>
    })}</div>);
    window.renderGallery(0);
  `,
  );
  const build = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "iife",
    plugins: [
      {
        name: "react-runtime",
        setup(builder) {
          builder.onResolve({ filter: /^react\/jsx(?:-dev)?-runtime$/u }, ({ path }) => ({
            path: source(path),
          }));
        },
      },
    ],
  });
  const bundle = build.outputs[0];
  if (!bundle) throw new Error("Oxyn gallery bundle unavailable");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1000, height: 850 },
      deviceScaleFactor: 2,
    });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(`<style>
      html { background: #fafaf8; color: #144d46; font: 14px system-ui; }
      html.dark { background: #171b1b; color: #8dd1bc; }
      body { margin: 24px; } .gallery { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; }
      .tile { display: flex; gap: 12px; min-height: 76px; align-items: center; justify-content: center; border: 1px solid #818b8560; border-radius: 12px; }
      #root.offscreen { transform: translateY(3000px); }
      </style><div id="root"></div>`);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the canvas context via apply
      const original = CanvasRenderingContext2D.prototype.clearRect;
      const counts = new Map<HTMLCanvasElement, number>();
      CanvasRenderingContext2D.prototype.clearRect = function (
        ...args: Parameters<typeof original>
      ) {
        if (this.canvas.isConnected) counts.set(this.canvas, (counts.get(this.canvas) ?? 0) + 1);
        return original.apply(this, args);
      };
      Object.assign(window, {
        oxynPaintCounts: () =>
          [...counts].filter(([canvas]) => canvas.isConnected).map(([, n]) => n),
      });
    });
    await page.addScriptTag({ content: await bundle.text() });
    const render = async (count: number, gallery = false) => {
      await page.evaluate(({ count: n, gallery: g }) => window.renderGallery(n, g), {
        count,
        gallery,
      });
      await page.waitForFunction(
        (n) => document.querySelectorAll("#root canvas").length === n,
        count,
      );
      await page.waitForTimeout(350);
    };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () =>
      Object.fromEntries(
        (await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]),
      );
    const paints = async () => page.evaluate(() => window.oxynPaintCounts());
    const measure = async (label: string, duration = 2500) => {
      const before = await metrics();
      const p0 = await paints();
      const result = await page.evaluate(async (ms) => {
        const gaps: number[] = [];
        const start = performance.now();
        let prev = start;
        await new Promise<void>((done) => {
          function tick(now: number) {
            gaps.push(now - prev);
            prev = now;
            if (now - start >= ms) done();
            else requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
        });
        const sorted = gaps.toSorted((a, b) => a - b);
        return {
          elapsedMs: performance.now() - start,
          frames: gaps.length,
          p95FrameMs: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0,
          over33ms: gaps.filter((gap) => gap > 33.5).length,
        };
      }, duration);
      const after = await metrics();
      const p1 = await paints();
      const delta = (key: string) => Math.round(((after[key] ?? 0) - (before[key] ?? 0)) * 1000);
      return {
        label,
        ...result,
        canvasPaints: p1.reduce((sum, n, i) => sum + n - (p0[i] ?? 0), 0),
        taskMs: delta("TaskDuration"),
        scriptMs: delta("ScriptDuration"),
        layoutMs: delta("LayoutDuration"),
        usedJsHeapBytes: after.JSHeapUsedSize,
      };
    };
    const results = [];
    for (const count of [0, 1, 8, 20]) {
      // eslint-disable-next-line no-await-in-loop -- each measurement must use the same browser in isolation
      await render(count);
      // eslint-disable-next-line no-await-in-loop -- do not overlap the measurement intervals
      results.push(await measure(`visible-${count}`));
    }
    await page.locator("#root").evaluate((root) => root.classList.add("offscreen"));
    await page.waitForTimeout(350);
    results.push(await measure("offscreen-20"));
    await page.locator("#root").evaluate((root) => root.classList.remove("offscreen"));
    await page.waitForTimeout(350);
    results.push(await measure("resumed-20"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForTimeout(350);
    results.push(await measure("reduced-20"));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator("html").evaluate((root) => root.classList.add("performance-mode"));
    await page.waitForTimeout(350);
    results.push(await measure("performance-mode-20"));
    await page.locator("html").evaluate((root) => root.classList.remove("performance-mode"));
    await render(20, true);
    await page.screenshot({ path: join(output, "web-light.png") });
    await page.locator("html").evaluate((root) => root.classList.add("dark"));
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(output, "web-dark.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addStyleTag({
      content: ".gallery { grid-template-columns: repeat(2, minmax(0, 1fr)); }",
    });
    await page.screenshot({ path: join(output, "web-mobile.png"), fullPage: true });
    await render(0);
    results.push(await measure("unmounted"));
    const report = { browser: browser.version(), cpu: process.arch, results, errors };
    await Bun.write(join(output, "web-performance.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    if (
      errors.length ||
      results.some(
        (r) =>
          ["offscreen-20", "reduced-20", "performance-mode-20", "unmounted"].includes(r.label) &&
          r.canvasPaints !== 0,
      ) ||
      !results.some((r) => r.label === "resumed-20" && r.canvasPaints > 0)
    )
      throw new Error("Oxyn lifecycle check failed");
  } finally {
    await browser.close();
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
