import type { UserSession } from "@medsuite/contracts/auth";
import { MyPasswordPanel, MyPinPanel, MyProfilePanel } from "./profile-security";

/**
 * Segurança do próprio perfil: dados clínicos, PIN rápido e senha. O cofre
 * (trancar, auto-desbloqueio, inatividade, chave de recuperação, senha mestra)
 * vive em Administração (`VaultSecurityPanel`, `?section=vault`).
 */
export function SecuritySection({ user }: { user: UserSession }) {
  return (
    <div className="grid gap-6">
      <div className="grid gap-6 xl:grid-cols-2">
        <MyProfilePanel user={user} />
        <MyPinPanel user={user} />
      </div>
      <MyPasswordPanel />
    </div>
  );
}
