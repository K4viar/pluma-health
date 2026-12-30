export interface UnconfirmedWriteNotice {
  readonly count: number;
  readonly recordedAt: string;
  readonly identity: string | null;
}

export const unconfirmedWriteDisconnectTitle = "Conexão interrompida com envio pendente";

export const unconfirmedWriteDisconnectMessage =
  "Um envio em andamento foi interrompido antes da confirmação do servidor. O aplicativo não repete escritas automaticamente ao reconectar para evitar duplicidade clínica. Reconecte e confira o prontuário antes de repetir a ação.";

export const unconfirmedWriteReconnectNotice =
  "A conexão anterior caiu durante um envio não confirmado. Nenhuma escrita foi reenviada automaticamente; confira no prontuário se a última alteração foi registrada.";

export const cleanDisconnectOfflineMessage =
  "Este computador está sem conexão de rede. Nenhum envio estava pendente; os dados privados foram removidos desta tela e voltam quando a conexão retornar.";

export const cleanDisconnectServerMessage =
  "A conexão com o servidor local foi interrompida sem envios pendentes. Os dados privados foram removidos desta tela. Reconecte para continuar.";

export interface PendingWriteTracker {
  readonly markInterrupted: (
    pendingCount: number,
    identity?: string | null,
    now?: Date,
  ) => UnconfirmedWriteNotice;
  readonly trackInFlight: <T>(promise: Promise<T>) => Promise<T>;
  readonly inFlightCount: () => number;
  readonly current: () => UnconfirmedWriteNotice | null;
  readonly clear: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createPendingWriteTracker(): PendingWriteTracker {
  let notice: UnconfirmedWriteNotice | null = null;
  let inFlight = 0;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    markInterrupted(pendingCount, identity = null, now = new Date()) {
      const increment = Math.max(1, Math.trunc(pendingCount));
      const previousCount = notice !== null && notice.identity === identity ? notice.count : 0;
      notice = {
        count: previousCount + increment,
        recordedAt: now.toISOString(),
        identity,
      };
      emit();
      return notice;
    },
    trackInFlight<T>(promise: Promise<T>): Promise<T> {
      inFlight += 1;
      return promise.finally(() => {
        inFlight = Math.max(0, inFlight - 1);
      });
    },
    inFlightCount: () => inFlight,
    current: () => notice,
    clear() {
      if (!notice) return;
      notice = null;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
