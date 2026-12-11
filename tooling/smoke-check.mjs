const apiBaseUrl = process.env.PLUMA_SMOKE_API_URL ?? "http://127.0.0.1:8787";
const webBaseUrl = process.env.PLUMA_SMOKE_WEB_URL ?? "http://127.0.0.1:5173";

const checks = [];

await checkJson("API health", `${apiBaseUrl}/healthz`, 200, (json) => json.ok === true);
await checkHtml("Web shell", `${webBaseUrl}/`, 200);

for (const check of checks) {
  const status = check.ok ? "PASS" : "FAIL";
  console.log(`${status} ${check.name} ${check.durationMs.toFixed(1)}ms`);
  if (!check.ok) {
    console.log(`  ${check.detail}`);
  }
}

const failed = checks.filter((check) => !check.ok);
if (failed.length > 0) {
  process.exitCode = 1;
}

async function checkJson(name, url, expectedStatus, validate) {
  const started = performance.now();
  try {
    const response = await fetch(url);
    const json = await response.json();
    const ok = response.status === expectedStatus && validate(json);
    checks.push({
      name,
      ok,
      durationMs: performance.now() - started,
      detail: ok ? "" : `Expected ${expectedStatus} and valid JSON, got ${response.status}.`,
    });
  } catch (error) {
    checks.push({
      name,
      ok: false,
      durationMs: performance.now() - started,
      detail: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

async function checkHtml(name, url, expectedStatus) {
  const started = performance.now();
  try {
    const response = await fetch(url);
    const html = await response.text();
    const hasRoot = html.includes('<div id="root">');
    const hasTitle = html.includes("<title>Pluma Health</title>");
    const ok = response.status === expectedStatus && hasRoot && hasTitle;
    checks.push({
      name,
      ok,
      durationMs: performance.now() - started,
      detail: ok
        ? ""
        : `Expected ${expectedStatus}, root mount, and title; got ${response.status}.`,
    });
  } catch (error) {
    checks.push({
      name,
      ok: false,
      durationMs: performance.now() - started,
      detail: error instanceof Error ? error.message : "Unknown error",
    });
  }
}
