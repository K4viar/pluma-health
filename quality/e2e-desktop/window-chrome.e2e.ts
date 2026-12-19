import { _electron as electron, expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import { NativeServerReadySchema } from "@pluma/contracts/native-auth";
import { setupFirstAdmin, signInAsAdmin } from "../e2e/helpers";

const root = resolve(import.meta.dir, "../..");
const desktop = join(root, "apps/desktop");

const readyEvent = Schema.fromJsonString(NativeServerReadySchema);

function cleanEnv(resourceDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PLUMA_|ELECTRON_RUN_AS_NODE$|MEDCALC_LEAN_)/iu.test(key)) {
      env[key] = value;
    }
  }
  env["PLUMA_DISABLE_OS_KEYRING"] = "1";
  env["PLUMA_TELEMETRY_ENABLED"] = "false";
  env["MEDCALC_LEAN_POOL_SIZE"] = "1";
  env["PLUMA_DEV_DATA_DIR"] = resourceDir;
  return env;
}

function waitReady(app: ElectronApplication) {
  return new Promise<typeof NativeServerReadySchema.Type>((resolveReady, rejectReady) => {
    const stdout = app.process().stdout;
    if (!stdout) {
      rejectReady(new Error("Missing Electron stdout"));
      return;
    }
    const timer = setTimeout(() => rejectReady(new Error("Timed out waiting for server")), 20_000);
    const lines = createInterface({ input: stdout });
    lines.on("line", (line) => {
      try {
        const parsed = Schema.decodeUnknownSync(readyEvent)(line);
        clearTimeout(timer);
        lines.close();
        resolveReady(parsed);
      } catch {
        // Ignore unrelated log lines.
      }
    });
  });
}

async function waitBounds(
  app: ElectronApplication,
  page: Page,
  predicate: (bounds: { x: number; y: number; width: number; height: number }) => boolean,
) {
  const win = await app.browserWindow(page);
  await expect
    .poll(async () => predicate(await win.evaluate((browserWin) => browserWin.getBounds())), {
      timeout: 5000,
    })
    .toBe(true);
  return win.evaluate((browserWin) => browserWin.getBounds());
}

async function captureNativeWindow(app: ElectronApplication, page: Page, outputPath: string) {
  if (process.platform !== "win32") {
    await page.screenshot({ path: outputPath });
    return;
  }
  const win = await app.browserWindow(page);
  const hwndHex = await win.evaluate((browserWin) =>
    browserWin.getNativeWindowHandle().readBigUInt64LE(0).toString(),
  );
  const escaped = outputPath.replace(/'/gu, "''");
  const script = `
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinCap {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT rect, int size);
  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")]
  public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
}
"@
$hwnd = [IntPtr]::new([Int64]'${hwndHex}')
$rect = New-Object WinCap+RECT
if ([WinCap]::DwmGetWindowAttribute($hwnd, 9, [ref]$rect, [Runtime.InteropServices.Marshal]::SizeOf($rect)) -ne 0) {
  [void][WinCap]::GetWindowRect($hwnd, [ref]$rect)
}
$w = [Math]::Max(1, $rect.Right - $rect.Left)
$h = [Math]::Max(1, $rect.Bottom - $rect.Top)
$fullRect = New-Object WinCap+RECT
[void][WinCap]::GetWindowRect($hwnd, [ref]$fullRect)
$fw = [Math]::Max(1, $fullRect.Right - $fullRect.Left)
$fh = [Math]::Max(1, $fullRect.Bottom - $fullRect.Top)
$bmp = New-Object System.Drawing.Bitmap $fw, $fh
$gfx = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $gfx.GetHdc()
[void][WinCap]::PrintWindow($hwnd, $hdc, 2)
$gfx.ReleaseHdc($hdc)
$gfx.Dispose()
$cropX = [Math]::Max(0, $rect.Left - $fullRect.Left)
$cropY = [Math]::Max(0, $rect.Top - $fullRect.Top)
$cropW = [Math]::Min($w, $fw - $cropX)
$cropH = [Math]::Min($h, $fh - $cropY)
$cropped = $bmp.Clone((New-Object System.Drawing.Rectangle $cropX, $cropY, $cropW, $cropH), $bmp.PixelFormat)
$cropped.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)
$cropped.Dispose()
$bmp.Dispose()
`;
  const result = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", script], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`PrintWindow failed: ${result.stderr.toString("utf8")}`);
  }
}

async function probeWin32HitTest(app: ElectronApplication, page: Page) {
  const win = await app.browserWindow(page);
  const hwndHex = await win.evaluate((browserWin) =>
    browserWin.getNativeWindowHandle().readBigUInt64LE(0).toString(),
  );
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinHit {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("dwmapi.dll")]
  public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT rect, int size);
  [DllImport("user32.dll")]
  public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
  public static int Hit(IntPtr hwnd, int x, int y) {
    IntPtr lp = (IntPtr)((y << 16) | (x & 0xFFFF));
    return SendMessage(hwnd, 0x0084, IntPtr.Zero, lp).ToInt32();
  }
}
"@
$hwnd = [IntPtr]::new([Int64]'${hwndHex}')
$r = New-Object WinHit+RECT
[void][WinHit]::DwmGetWindowAttribute($hwnd, 9, [ref]$r, [Runtime.InteropServices.Marshal]::SizeOf($r))
$mx = [int](($r.Left + $r.Right) / 2)
$my = [int](($r.Top + $r.Bottom) / 2)
[pscustomobject]@{
  top = [WinHit]::Hit($hwnd, $mx, $r.Top + 1)
  left = [WinHit]::Hit($hwnd, $r.Left - 3, $my)
  right = [WinHit]::Hit($hwnd, $r.Right + 2, $my)
  bottom = [WinHit]::Hit($hwnd, $mx, $r.Bottom + 2)
  topLeft = [WinHit]::Hit($hwnd, $r.Left + 2, $r.Top + 2)
  bottomRight = [WinHit]::Hit($hwnd, $r.Right + 2, $r.Bottom + 2)
  caption = [WinHit]::Hit($hwnd, $mx, $r.Top + 18)
  client = [WinHit]::Hit($hwnd, $mx, $r.Top + 120)
} | ConvertTo-Json -Compress
`;
  const result = Bun.spawnSync(["pwsh", "-NoProfile", "-Command", script], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`WM_NCHITTEST failed: ${result.stderr.toString("utf8")}`);
  }
  const hitSchema = Schema.Struct({
    top: Schema.Int,
    left: Schema.Int,
    right: Schema.Int,
    bottom: Schema.Int,
    topLeft: Schema.Int,
    bottomRight: Schema.Int,
    caption: Schema.Int,
    client: Schema.Int,
  });
  return Schema.decodeUnknownSync(hitSchema)(JSON.parse(result.stdout.toString("utf8").trim()));
}

test("Electron custom window chrome syncs theme and resizes, maximizes, and restores reliably", async () => {
  test.setTimeout(90_000);
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "pluma-chrome-e2e-")));
  const vault = join(directory, "clinical.plumavault");
  const userData = join(directory, "profile");
  const env = cleanEnv(join(directory, "resources"));
  const executablePath = resolve(String(createRequire(join(desktop, "package.json"))("electron")));
  const args = [desktop, `--user-data-dir=${userData}`, `--vault=${vault}`, "--port=0"];
  const shotDir = process.env["PLUMA_CHROME_SCREENSHOT_DIR"];
  if (shotDir) mkdirSync(shotDir, { recursive: true });

  const app = await electron.launch({
    executablePath,
    args,
    cwd: root,
    env,
    chromiumSandbox: true,
  });
  try {
    const readyPromise = waitReady(app);
    const page = await app.firstWindow();
    const { origin } = await readyPromise;
    await expect(page.getByRole("heading", { name: "Configurar cofre local" })).toBeVisible();

    const win = await app.browserWindow(page);
    const capabilities = await win.evaluate((browserWin) => ({
      resizable: browserWin.isResizable(),
      maximizable: browserWin.isMaximizable(),
      minimizable: browserWin.isMinimizable(),
    }));
    expect(capabilities).toEqual({
      resizable: true,
      maximizable: true,
      minimizable: true,
    });
    if (process.platform !== "darwin") {
      // Electron exposes the per-window menu bar only on Windows and Linux.
      expect(await win.evaluate((browserWin) => browserWin.isMenuBarVisible())).toBe(false);
      // Dispatch through webContents.sendInputEvent so keys traverse Electron's before-input-event.
      const pressCtrl = (keyCode: string) =>
        win.evaluate(({ webContents }, code) => {
          webContents.sendInputEvent({ type: "keyDown", keyCode: code, modifiers: ["control"] });
          webContents.sendInputEvent({ type: "keyUp", keyCode: code, modifiers: ["control"] });
        }, keyCode);
      await page.evaluate(() => Reflect.set(window, "__plumaReloadGuard", true));
      await pressCtrl("R");
      await pressCtrl("=");
      await expect
        .poll(() => win.evaluate(({ webContents }) => webContents.getZoomLevel()))
        .toBeCloseTo(0.5, 2);
      await pressCtrl("-");
      await expect
        .poll(() => win.evaluate(({ webContents }) => webContents.getZoomLevel()))
        .toBeCloseTo(0, 2);
      await pressCtrl("=");
      await pressCtrl("0");
      await expect
        .poll(() => win.evaluate(({ webContents }) => webContents.getZoomLevel()))
        .toBeCloseTo(0, 2);
      expect(await page.evaluate(() => Reflect.get(window, "__plumaReloadGuard"))).toBe(true);
    }

    const expectedChrome = process.platform === "darwin" ? "inset" : "overlay";
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset["desktopChrome"]))
      .toBe(expectedChrome);

    if (shotDir) {
      await captureNativeWindow(app, page, join(shotDir, "electron-gate-light.png"));
    }

    await setupFirstAdmin(page, { origin, axeLegacyMode: true });
    await signInAsAdmin(page, origin);
    await expect(page.getByTestId("header-lock-session")).toBeVisible();

    const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
    const wide = {
      width: Math.max(640, Math.min(1200, workArea.width - 24)),
      height: Math.max(520, Math.min(760, workArea.height - 24)),
    };
    await win.evaluate((browserWin, size) => browserWin.setBounds(size), wide);
    await waitBounds(
      app,
      page,
      (b) => Math.abs(b.width - wide.width) <= 4 && Math.abs(b.height - wide.height) <= 4,
    );

    // Sync light/dark theme to window background color via theme-color meta tag.
    await expect
      .poll(() => win.evaluate((browserWin) => browserWin.getBackgroundColor().toLowerCase()))
      .toBe("#f6f3ea");

    if (shotDir) {
      await page.waitForTimeout(200);
      await captureNativeWindow(app, page, join(shotDir, "electron-shell-light.png"));
    }

    // Check responsive breakpoints for zero horizontal overflow and clear caption button zone.
    const sizes = (
      [
        [1024, 700],
        [780, 620],
        [640, 520],
      ] as const
    ).map(([w, h]) => [Math.min(w, workArea.width), Math.min(h, workArea.height)] as const);
    for (const [width, height] of sizes) {
      await win.evaluate((browserWin, size) => browserWin.setBounds(size), { width, height });
      await waitBounds(
        app,
        page,
        (b) => Math.abs(b.width - width) <= 4 && Math.abs(b.height - height) <= 4,
      );
      await page.waitForTimeout(150);
      const layout = await page.evaluate((chromeMode) => {
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const lock = document.querySelector('[data-testid="header-lock-session"]');
        const lockRight = lock ? lock.getBoundingClientRect().right : 0;
        const insetRight = Number.parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--desktop-inset-right"),
        );
        return {
          overflow,
          innerWidth: window.innerWidth,
          lockRight,
          insetRight: Number.isFinite(insetRight) ? insetRight : 0,
          chromeMode,
        };
      }, expectedChrome);
      expect(layout.overflow, `horizontal overflow at ${width}x${height}`).toBeLessThanOrEqual(0);
      if (expectedChrome === "overlay") {
        expect(
          layout.innerWidth - layout.lockRight,
          `lock button overlapped caption overlay at ${width}x${height}`,
        ).toBeGreaterThanOrEqual(136);
      }
      if (shotDir && width === 640) {
        await captureNativeWindow(app, page, join(shotDir, "electron-shell-narrow.png"));
      }
    }

    // Enforce minimum size (640x520).
    await win.evaluate((browserWin) => browserWin.setBounds({ width: 400, height: 300 }));
    await page.waitForTimeout(150);
    const clamped = await win.evaluate((browserWin) => browserWin.getBounds());
    expect(clamped.width).toBeGreaterThanOrEqual(638);
    expect(clamped.height).toBeGreaterThanOrEqual(518);

    // Resize to a custom size, probe Windows hit-test handles, maximize/unmaximize, and verify persistence.
    const targetCustom = {
      x: workArea.x + 24,
      y: workArea.y + 24,
      width: Math.max(640, Math.min(880, workArea.width - 64)),
      height: Math.max(520, Math.min(620, workArea.height - 64)),
    };
    await win.evaluate((browserWin, next) => browserWin.setBounds(next), targetCustom);
    const custom = await waitBounds(
      app,
      page,
      (b) =>
        Math.abs(b.width - targetCustom.width) <= 4 &&
        Math.abs(b.height - targetCustom.height) <= 4,
    );

    if (process.platform === "win32") {
      await page.waitForTimeout(200);
      const hit = await probeWin32HitTest(app, page);
      // HTLEFT=10, HTRIGHT=11, HTTOP=12, HTTOPLEFT=13, HTBOTTOM=15, HTBOTTOMRIGHT=17, HTCAPTION=2, HTCLIENT=1
      expect(hit.top, `WM_NCHITTEST top: ${JSON.stringify(hit)}`).toBe(12);
      expect(hit.left, `WM_NCHITTEST left: ${JSON.stringify(hit)}`).toBe(10);
      expect(hit.right, `WM_NCHITTEST right: ${JSON.stringify(hit)}`).toBe(11);
      expect(hit.bottom, `WM_NCHITTEST bottom: ${JSON.stringify(hit)}`).toBe(15);
      expect(hit.topLeft, `WM_NCHITTEST topLeft: ${JSON.stringify(hit)}`).toBe(13);
      expect(hit.bottomRight, `WM_NCHITTEST bottomRight: ${JSON.stringify(hit)}`).toBe(17);
      expect(hit.caption, `WM_NCHITTEST caption: ${JSON.stringify(hit)}`).toBe(2);
      expect(hit.client, `WM_NCHITTEST client: ${JSON.stringify(hit)}`).toBe(1);
    }

    await win.evaluate((browserWin) => browserWin.maximize());
    await expect.poll(() => win.evaluate((browserWin) => browserWin.isMaximized())).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset["desktopMaximized"]))
      .toBe("true");

    await win.evaluate((browserWin) => browserWin.unmaximize());
    await expect.poll(() => win.evaluate((browserWin) => browserWin.isMaximized())).toBe(false);
    await waitBounds(
      app,
      page,
      (b) => Math.abs(b.width - custom.width) <= 4 && Math.abs(b.height - custom.height) <= 4,
    );

    // Switch to dark theme and confirm main-process backgroundColor tracks it.
    await page.evaluate(() => localStorage.setItem("theme", "dark"));
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
    await expect
      .poll(() => win.evaluate((browserWin) => browserWin.getBackgroundColor().toLowerCase()))
      .toBe("#0f1a15");

    if (shotDir) {
      await page.waitForTimeout(200);
      await captureNativeWindow(app, page, join(shotDir, "electron-shell-dark.png"));
    }

    await page.waitForTimeout(350);
    await Promise.all([
      app.waitForEvent("close"),
      win.evaluate((browserWin) => browserWin.close()),
    ]);

    // Relaunch with the same profile and confirm saved window dimensions did not drift.
    const reopened = await electron.launch({
      executablePath,
      args,
      cwd: root,
      env,
      chromiumSandbox: true,
    });
    try {
      const reopenedPage = await reopened.firstWindow();
      const reopenedWin = await reopened.browserWindow(reopenedPage);
      const restored = await reopenedWin.evaluate((browserWin) => browserWin.getBounds());
      expect(Math.abs(restored.width - custom.width)).toBeLessThanOrEqual(4);
      expect(Math.abs(restored.height - custom.height)).toBeLessThanOrEqual(4);
      expect(await reopenedWin.evaluate((browserWin) => browserWin.isMaximized())).toBe(false);
    } finally {
      await reopened.close();
    }
  } finally {
    await app.close().catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  }
});
