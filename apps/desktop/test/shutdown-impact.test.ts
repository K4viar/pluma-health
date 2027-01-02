import { describe, expect, test } from "bun:test";
import {
  fetchDesktopShutdownImpact,
  formatHostCloseWarning,
  formatUnknownHostCloseWarning,
  resolveHostCloseWarning,
  shouldGuardVoluntaryQuit,
  shouldWarnOnHostClose,
  type DesktopShutdownImpact,
} from "../src/shutdown-impact";

const idleLocal: DesktopShutdownImpact = {
  totalConnections: 1,
  remoteConnections: 0,
  distinctSessions: 1,
  distinctUsers: 1,
  encounterConnections: 0,
  activeRecordings: 0,
  activeJobs: 0,
};

describe("shouldWarnOnHostClose", () => {
  test("does not warn when no clients or a single idle local window is connected", () => {
    expect(
      shouldWarnOnHostClose({
        ...idleLocal,
        totalConnections: 0,
        distinctSessions: 0,
        distinctUsers: 0,
      }),
    ).toBe(false);
    expect(shouldWarnOnHostClose(idleLocal)).toBe(false);
  });

  test("warns for remote clients, multiple tabs/sessions, active recordings, or active jobs", () => {
    expect(shouldWarnOnHostClose({ ...idleLocal, remoteConnections: 1 })).toBe(true);
    expect(shouldWarnOnHostClose({ ...idleLocal, totalConnections: 2 })).toBe(true);
    expect(shouldWarnOnHostClose({ ...idleLocal, distinctSessions: 2 })).toBe(true);
    expect(shouldWarnOnHostClose({ ...idleLocal, activeRecordings: 1 })).toBe(true);
    expect(shouldWarnOnHostClose({ ...idleLocal, activeJobs: 1 })).toBe(true);
  });
});

describe("formatHostCloseWarning", () => {
  test("summarizes singular counts in Brazilian Portuguese with expected button labels", () => {
    const warning = formatHostCloseWarning({
      totalConnections: 3,
      remoteConnections: 1,
      distinctSessions: 2,
      distinctUsers: 2,
      encounterConnections: 1,
      activeRecordings: 1,
      activeJobs: 1,
    });
    expect(warning.title).toBe("Encerrar servidor local?");
    expect(warning.confirmLabel).toBe("Encerrar servidor e desconectar");
    expect(warning.cancelLabel).toBe("Cancelar");
    expect(warning.detail).toContain("1 dispositivo remoto conectado");
    expect(warning.detail).toContain("2 sessões ativas");
    expect(warning.detail).toContain("1 atendimento aberto em tempo real");
    expect(warning.detail).toContain("1 gravação de áudio em andamento");
    expect(warning.detail).toContain("1 operação de backup ou restauração em andamento");
  });

  test("summarizes plural counts and extra local tabs cleanly", () => {
    const warning = formatHostCloseWarning({
      totalConnections: 3,
      remoteConnections: 0,
      distinctSessions: 1,
      distinctUsers: 1,
      encounterConnections: 2,
      activeRecordings: 2,
      activeJobs: 3,
    });
    expect(warning.detail).toContain("3 conexões ativas neste servidor");
    expect(warning.detail).toContain("2 atendimentos abertos em tempo real");
    expect(warning.detail).toContain("2 gravações de áudio em andamento");
    expect(warning.detail).toContain("3 operações de backup ou restauração em andamento");
  });
});

describe("fetchDesktopShutdownImpact", () => {
  test("reads valid shutdown impact with no-store cache mode", async () => {
    let seenUrl = "";
    let seenCache: RequestCache | undefined;
    const impact = await fetchDesktopShutdownImpact(
      "http://127.0.0.1:43123/some/path",
      async (input, init) => {
        seenUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        seenCache = init?.cache;
        return new Response(JSON.stringify(idleLocal), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    );
    expect(seenUrl).toBe("http://127.0.0.1:43123/api/desktop/shutdown-impact");
    expect(seenCache).toBe("no-store");
    expect(impact).toEqual(idleLocal);
  });

  test("fails open (null) on HTTP error, invalid payloads, network failure, or invalid origin", async () => {
    expect(
      await fetchDesktopShutdownImpact(
        "http://127.0.0.1:43123",
        async () => new Response("forbidden", { status: 403 }),
      ),
    ).toBeNull();
    expect(
      await fetchDesktopShutdownImpact(
        "http://127.0.0.1:43123",
        async () =>
          new Response(JSON.stringify({ ...idleLocal, remoteConnections: -1 }), {
            status: 200,
          }),
      ),
    ).toBeNull();
    expect(
      await fetchDesktopShutdownImpact(
        "http://127.0.0.1:43123",
        async () =>
          new Response(JSON.stringify({ totalConnections: 1.5 }), {
            status: 200,
          }),
      ),
    ).toBeNull();
    expect(
      await fetchDesktopShutdownImpact("http://127.0.0.1:43123", async () => {
        throw new Error("ECONNREFUSED");
      }),
    ).toBeNull();
    expect(await fetchDesktopShutdownImpact("not a url")).toBeNull();
  });
});

describe("resolveHostCloseWarning and voluntary quit guard", () => {
  test("returns an explicit uncertainty warning when impact cannot be verified instead of closing silently", () => {
    const unknown = resolveHostCloseWarning(null);
    expect(unknown).toEqual(formatUnknownHostCloseWarning());
    expect(unknown?.title).toBe("Encerrar servidor local?");
    expect(unknown?.message).toContain("Não foi possível verificar");
    expect(unknown?.cancelLabel).toBe("Cancelar");
    expect(unknown?.confirmLabel).toBe("Encerrar servidor e desconectar");

    expect(resolveHostCloseWarning(idleLocal)).toBeNull();
    expect(resolveHostCloseWarning({ ...idleLocal, remoteConnections: 1 })?.detail).toContain(
      "1 dispositivo remoto conectado",
    );
  });

  test("guards voluntary app.quit() until host close is confirmed, while allowing forced shutdowns", () => {
    expect(
      shouldGuardVoluntaryQuit({
        isQuitting: false,
        remote: false,
        hasServerOrigin: true,
        hasActiveWindow: true,
        closeConfirmed: false,
      }),
    ).toBe(true);
    expect(
      shouldGuardVoluntaryQuit({
        isQuitting: false,
        remote: false,
        hasServerOrigin: true,
        hasActiveWindow: true,
        closeConfirmed: true,
      }),
    ).toBe(false);
    expect(
      shouldGuardVoluntaryQuit({
        isQuitting: true,
        remote: false,
        hasServerOrigin: true,
        hasActiveWindow: true,
        closeConfirmed: false,
      }),
    ).toBe(false);
    expect(
      shouldGuardVoluntaryQuit({
        isQuitting: false,
        remote: true,
        hasServerOrigin: true,
        hasActiveWindow: true,
        closeConfirmed: false,
      }),
    ).toBe(false);
    expect(
      shouldGuardVoluntaryQuit({
        isQuitting: false,
        remote: false,
        hasServerOrigin: true,
        hasActiveWindow: false,
        closeConfirmed: false,
      }),
    ).toBe(false);
  });
});
