import type { Page } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientSearchResultSchema } from "@pluma/contracts/native-patient";
import {
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
} from "@pluma/contracts/ws";
import type { ChaoticClinicManifest } from "../seed/contract";
import { clinicRequest, sessionCookie } from "../seed/server";

export function backgroundStats(requestedClients: 1 | 5) {
  return {
    requestedClients,
    distinctSessions: 0,
    peakBackgroundRequestsInFlight: 0,
    activeWebSockets: 0,
    peakActiveWebSockets: 0,
    webSocketsOpened: 0,
    webSocketErrors: 0,
    searches: Array.from({ length: requestedClients - 1 }, () => ({
      attempted: 0,
      completed: 0,
      failed: 0,
      timeouts: 0,
      error: null as string | null,
    })),
  };
}

function openEventWebSocket(
  origin: string,
  cookie: string,
  stats: ReturnType<typeof backgroundStats>,
): Promise<WebSocket> {
  return (async () => {
    const ticketResponse = await fetch(origin + webSocketTicketPath, {
      method: "POST",
      headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ purpose: "events" }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!ticketResponse.ok) {
      await ticketResponse.body?.cancel();
      throw new Error("Ticket WebSocket retornou HTTP " + ticketResponse.status);
    }
    const { ticket } = Schema.decodeUnknownSync(webSocketTicketSchema)(await ticketResponse.json());
    const wsUrl = new URL("/ws", origin);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(wsUrl, {
      // @ts-expect-error -- Bun's runtime WebSocket accepts { protocols, headers }; lib.dom.d.ts only declares string | string[].
      protocols: [webSocketTicketProtocol + ticket],
      headers: { Origin: origin, Cookie: cookie },
    });
    let counted = false;
    const release = () => {
      if (!counted) return;
      counted = false;
      stats.activeWebSockets = Math.max(0, stats.activeWebSockets - 1);
    };
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stats.webSocketErrors += 1;
        release();
        try {
          socket.close(1000, "handshake-failed");
        } catch {
          /* Socket may already be closed. */
        }
        reject(new Error(message));
      };
      const timer = setTimeout(() => {
        fail("Tempo esgotado ao conectar WebSocket /ws.");
      }, 15_000);
      socket.addEventListener("open", () => {
        counted = true;
        stats.activeWebSockets += 1;
        stats.webSocketsOpened += 1;
        stats.peakActiveWebSockets = Math.max(stats.peakActiveWebSockets, stats.activeWebSockets);
        socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
      });
      socket.addEventListener("message", (event) => {
        if (typeof event.data !== "string") return;
        try {
          const parsed: unknown = JSON.parse(event.data);
          const type =
            typeof parsed === "object" && parsed !== null && "type" in parsed
              ? parsed.type
              : undefined;
          if (type === "connection.ready") {
            finishResolve();
          } else if (type === "connection.error") {
            fail("Erro no protocolo WebSocket /ws.");
          }
        } catch {
          fail("Resposta WebSocket inválida.");
        }
      });
      socket.addEventListener("error", () => {
        fail("Falha na conexão WebSocket /ws.");
      });
      socket.addEventListener("close", () => {
        release();
        if (!settled) fail("Conexão WebSocket /ws encerrada antes de ficar pronta.");
      });
    });
    return socket;
  })();
}

function closeWebSocket(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2_000);
    socket.addEventListener(
      "close",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    try {
      socket.close(1000, "perf-done");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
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
  const sockets: WebSocket[] = [];
  const results = await Promise.allSettled(
    clients.map((cookie) => openEventWebSocket(origin, cookie, stats)),
  );
  let firstError: unknown;
  for (const result of results) {
    if (result.status === "fulfilled") sockets.push(result.value);
    else if (firstError === undefined) firstError = result.reason;
  }
  if (firstError !== undefined) {
    await Promise.all(sockets.map(closeWebSocket));
    throw firstError;
  }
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
    try {
      await Promise.all(workers);
    } finally {
      await Promise.all(sockets.map(closeWebSocket));
    }
    if (stats.searches.some((worker) => !worker.completed || worker.failed))
      throw new Error("Carga concorrente incompleta. Consulte load.searches.");
  };
}
