export interface DesktopShutdownImpact {
  readonly totalConnections: number;
  readonly remoteConnections: number;
  readonly distinctSessions: number;
  readonly distinctUsers: number;
  readonly encounterConnections: number;
  readonly activeRecordings: number;
  readonly activeJobs: number;
}

export interface HostCloseWarning {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly confirmLabel: "Encerrar servidor e desconectar";
  readonly cancelLabel: "Cancelar";
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseImpact(value: unknown): DesktopShutdownImpact | null {
  if (
    !value ||
    typeof value !== "object" ||
    !("totalConnections" in value) ||
    !("remoteConnections" in value) ||
    !("distinctSessions" in value) ||
    !("distinctUsers" in value) ||
    !("encounterConnections" in value) ||
    !("activeRecordings" in value) ||
    !("activeJobs" in value)
  ) {
    return null;
  }
  const {
    totalConnections,
    remoteConnections,
    distinctSessions,
    distinctUsers,
    encounterConnections,
    activeRecordings,
    activeJobs,
  } = value;
  if (
    !isNonNegativeInt(totalConnections) ||
    !isNonNegativeInt(remoteConnections) ||
    !isNonNegativeInt(distinctSessions) ||
    !isNonNegativeInt(distinctUsers) ||
    !isNonNegativeInt(encounterConnections) ||
    !isNonNegativeInt(activeRecordings) ||
    !isNonNegativeInt(activeJobs)
  ) {
    return null;
  }
  return {
    totalConnections,
    remoteConnections,
    distinctSessions,
    distinctUsers,
    encounterConnections,
    activeRecordings,
    activeJobs,
  };
}

export function shouldWarnOnHostClose(impact: DesktopShutdownImpact): boolean {
  return (
    impact.remoteConnections > 0 ||
    impact.activeRecordings > 0 ||
    impact.activeJobs > 0 ||
    impact.totalConnections > 1 ||
    impact.distinctSessions > 1
  );
}

export function formatHostCloseWarning(impact: DesktopShutdownImpact): HostCloseWarning {
  const items: string[] = [];
  if (impact.remoteConnections > 0) {
    items.push(
      impact.remoteConnections === 1
        ? "1 dispositivo remoto conectado"
        : `${impact.remoteConnections} dispositivos remotos conectados`,
    );
  }
  if (impact.distinctSessions > 1) {
    items.push(`${impact.distinctSessions} sessões ativas`);
  } else if (impact.totalConnections > 1 && impact.remoteConnections === 0) {
    items.push(`${impact.totalConnections} conexões ativas neste servidor`);
  }
  if (impact.encounterConnections > 0) {
    items.push(
      impact.encounterConnections === 1
        ? "1 atendimento aberto em tempo real"
        : `${impact.encounterConnections} atendimentos abertos em tempo real`,
    );
  }
  if (impact.activeRecordings > 0) {
    items.push(
      impact.activeRecordings === 1
        ? "1 gravação de áudio em andamento"
        : `${impact.activeRecordings} gravações de áudio em andamento`,
    );
  }
  if (impact.activeJobs > 0) {
    items.push(
      impact.activeJobs === 1
        ? "1 operação de backup ou restauração em andamento"
        : `${impact.activeJobs} operações de backup ou restauração em andamento`,
    );
  }
  const summary = items.length > 0 ? items.join(" • ") : "Há atividade conectada ao servidor local";
  return {
    title: "Encerrar servidor local?",
    message: "Fechar esta janela encerrará o servidor local e desconectará todos os dispositivos.",
    detail: `${summary}. Atividades em andamento podem ser interrompidas.`,
    confirmLabel: "Encerrar servidor e desconectar",
    cancelLabel: "Cancelar",
  };
}

export function formatUnknownHostCloseWarning(): HostCloseWarning {
  return {
    title: "Encerrar servidor local?",
    message:
      "Não foi possível verificar se há dispositivos remotos, gravações ou backups em andamento.",
    detail:
      "Fechar esta janela encerrará o servidor local e poderá interromper atividades em andamento em outros dispositivos.",
    confirmLabel: "Encerrar servidor e desconectar",
    cancelLabel: "Cancelar",
  };
}

export function resolveHostCloseWarning(
  impact: DesktopShutdownImpact | null,
): HostCloseWarning | null {
  if (!impact) return formatUnknownHostCloseWarning();
  return shouldWarnOnHostClose(impact) ? formatHostCloseWarning(impact) : null;
}

export function shouldGuardVoluntaryQuit(state: {
  readonly isQuitting: boolean;
  readonly remote: boolean;
  readonly hasServerOrigin: boolean;
  readonly hasActiveWindow: boolean;
  readonly closeConfirmed: boolean;
}): boolean {
  return (
    !state.isQuitting &&
    !state.remote &&
    state.hasServerOrigin &&
    state.hasActiveWindow &&
    !state.closeConfirmed
  );
}

export type ShutdownImpactFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export async function fetchDesktopShutdownImpact(
  origin: string,
  fetchImpl: ShutdownImpactFetch = fetch,
): Promise<DesktopShutdownImpact | null> {
  try {
    const target = `${new URL(origin).origin}/api/desktop/shutdown-impact`;
    const response = await fetchImpl(target, {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(800),
    });
    if (!response.ok) return null;
    return parseImpact(await response.json());
  } catch {
    return null;
  }
}
