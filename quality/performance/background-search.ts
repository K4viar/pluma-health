import type { Page } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientSearchResultSchema } from "@pluma/contracts/native-patient";
import type { ChaoticClinicManifest } from "../seed/contract";
import { clinicRequest, sessionCookie } from "../seed/server";

export function backgroundStats(requestedClients: 1 | 5) {
  return {
    requestedClients,
    distinctSessions: 0,
    peakBackgroundRequestsInFlight: 0,
    searches: Array.from({ length: requestedClients - 1 }, () => ({
      attempted: 0,
      completed: 0,
      failed: 0,
      timeouts: 0,
      error: null as string | null,
    })),
  };
}

export async function startBackgroundSearches(
  page: Page,
  origin: string,
  manifest: ChaoticClinicManifest,
  stats: ReturnType<typeof backgroundStats>,
) {
  const admin = (await page.context().cookies(origin))
    .map(({ name, value }) => name + "=" + value)
    .join("; ");
  if (!admin) throw new Error("Sessão do primeiro cliente não confirmada.");
  stats.distinctSessions = 1;
  if (stats.requestedClients === 1) return async () => {};

  const send = clinicRequest(origin, admin);
  const additions = await Promise.all(
    [3, 4].map(async (i) => {
      const account = { email: "perf-" + i + "@example.invalid", password: crypto.randomUUID() };
      await (
        await send("/api/users", "POST", {
          ...account,
          name: "Clínico sintético " + i,
          role: "clinician",
        })
      ).json();
      return account;
    }),
  );
  const clients = await Promise.all(
    [...manifest.accounts.clinicians, ...additions].map(async ({ email, password }) => {
      const response = await clinicRequest(origin)("/api/auth/sign-in/password", "POST", {
        email,
        password,
      });
      const cookie = sessionCookie(response);
      await response.arrayBuffer();
      return cookie;
    }),
  );
  stats.distinctSessions = new Set([admin, ...clients]).size;
  if (stats.distinctSessions !== stats.requestedClients)
    throw new Error("As cinco sessões precisam ser distintas.");
  let running = true;
  let inFlight = 0;
  const workers = clients.map(async (cookie, index) => {
    const worker = stats.searches[index]!;
    const search = async (): Promise<void> => {
      if (!running) return;
      const patient =
        manifest.patients[(index * 503 + worker.attempted * 53) % manifest.patients.length]!;
      worker.attempted++;
      inFlight++;
      stats.peakBackgroundRequestsInFlight = Math.max(
        stats.peakBackgroundRequestsInFlight,
        inFlight,
      );
      try {
        const response = await fetch(origin + "/api/patients/search", {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: JSON.stringify({ search: patient.cpf, limit: 50, offset: 0 }),
          signal: AbortSignal.timeout(120_000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error("HTTP " + response.status);
        }
        const result = Schema.decodeUnknownSync(NativePatientSearchResultSchema)(
          await response.json(),
        );
        if (result.total !== 1 || result.patients[0]?.id !== patient.id)
          throw new Error("Busca concorrente retornou paciente incorreto.");
        worker.completed++;
      } catch (error) {
        worker.failed++;
        if (error instanceof Error && error.name === "TimeoutError") worker.timeouts++;
        worker.error = error instanceof Error ? error.message : String(error);
        return;
      } finally {
        inFlight--;
      }
      return search();
    };
    await search();
  });
  return async () => {
    running = false;
    await Promise.all(workers);
    if (stats.searches.some((worker) => !worker.completed || worker.failed))
      throw new Error("Carga concorrente incompleta. Consulte load.searches.");
  };
}
