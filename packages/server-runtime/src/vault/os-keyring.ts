import { VaultLifecycleError } from "@pluma/contracts/vault";

export interface OsKeyringAvailability {
  readonly available: boolean;
  readonly reason: string | null;
}

export interface OsKeyringAdapter {
  checkAvailability(): Promise<OsKeyringAvailability>;
  storeKey(service: string, account: string, key: Uint8Array): Promise<void>;
  loadKey(service: string, account: string): Promise<Buffer | null>;
  deleteKey(service: string, account: string): Promise<void>;
}

function hasBunSecrets(): boolean {
  return (
    typeof Bun !== "undefined" &&
    typeof Bun.secrets === "object" &&
    Bun.secrets !== null &&
    typeof Bun.secrets.get === "function" &&
    typeof Bun.secrets.set === "function" &&
    typeof Bun.secrets.delete === "function"
  );
}

const checkAvailability = async (): Promise<OsKeyringAvailability> => {
  if (!hasBunSecrets()) {
    return {
      available: false,
      reason: "O runtime atual não expõe acesso ao cofre nativo do sistema operacional.",
    };
  }
  if (process.platform === "win32") {
    if (process.env.PLUMA_DISABLE_OS_KEYRING === "1") {
      return {
        available: false,
        reason: "Auto-desbloqueio pelo cofre do sistema desabilitado pela configuração local.",
      };
    }
    return { available: true, reason: null };
  }
  return {
    available: false,
    reason: "Cofre nativo do sistema operacional não suportado nesta plataforma.",
  };
};

export function createSystemOsKeyring(): OsKeyringAdapter {
  return {
    checkAvailability,
    async storeKey(service, account, key) {
      const availability = await checkAvailability();
      if (!availability.available) {
        throw new VaultLifecycleError({
          code: "os-keyring-unavailable",
          message: availability.reason ?? "Cofre do sistema operacional indisponível.",
        });
      }
      if (!(key instanceof Uint8Array) || key.length !== 32) {
        throw new VaultLifecycleError({
          code: "unavailable",
          message: "Chave inválida para armazenamento no cofre do sistema.",
        });
      }
      try {
        await Bun.secrets.set({
          service,
          name: account,
          value: Buffer.from(key).toString("base64url"),
        });
      } catch {
        throw new VaultLifecycleError({
          code: "os-keyring-unavailable",
          message: "Não foi possível gravar a chave no cofre do sistema operacional.",
        });
      }
    },
    async loadKey(service, account) {
      const availability = await checkAvailability();
      if (!availability.available) {
        throw new VaultLifecycleError({
          code: "os-keyring-unavailable",
          message: availability.reason ?? "Cofre do sistema operacional indisponível.",
        });
      }
      try {
        const value = await Bun.secrets.get({ service, name: account });
        if (!value) return null;
        const decoded = Buffer.from(value, "base64url");
        if (decoded.length !== 32) {
          decoded.fill(0);
          return null;
        }
        return decoded;
      } catch {
        throw new VaultLifecycleError({
          code: "os-keyring-unavailable",
          message: "Não foi possível consultar o cofre do sistema operacional.",
        });
      }
    },
    async deleteKey(service, account) {
      if (!hasBunSecrets()) return;
      try {
        await Bun.secrets.delete({ service, name: account });
      } catch {
        return;
      }
    },
  };
}
