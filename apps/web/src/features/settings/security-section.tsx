import type { UserSession } from "@medsuite/contracts/auth";
import { MyPasswordPanel, MyPinPanel, MyProfilePanel } from "./profile-security";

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
