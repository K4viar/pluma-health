import type { PublicAuthProfile } from "@pluma/contracts/auth";
import { useState } from "react";

type Method = "pin" | "password";
type ProfileSelection = { profileId: string; method: Method };
type LoginProfile =
  | { kind: "identifier" }
  | { kind: "select"; profiles: readonly PublicAuthProfile[] }
  | {
      kind: "profile";
      profile: PublicAuthProfile;
      profiles: readonly PublicAuthProfile[];
      method: Method;
      canUsePin: boolean;
    };

function defaultMethod(profile: PublicAuthProfile): Method {
  return profile.hasPin && !profile.pinLocked ? "pin" : "password";
}

export function useLoginProfile(data?: {
  profiles: readonly PublicAuthProfile[];
  profileSelectorEnabled: boolean;
}) {
  const [selection, setSelection] = useState<ProfileSelection | null>(null);
  const profiles = data?.profiles ?? [];
  const profile =
    profiles.find((entry) => entry.id === selection?.profileId) ??
    (profiles.length === 1 ? profiles[0] : undefined);
  let login: LoginProfile;
  if (data?.profileSelectorEnabled === false) login = { kind: "identifier" };
  else if (!profile) login = { kind: "select", profiles };
  else {
    const canUsePin = defaultMethod(profile) === "pin";
    const preferred = selection?.profileId === profile.id ? selection.method : "pin";
    login = {
      kind: "profile",
      profile,
      profiles,
      canUsePin,
      method: canUsePin ? preferred : "password",
    };
  }

  return {
    login,
    selectProfile: (profileLocal: PublicAuthProfile, method = defaultMethod(profileLocal)) =>
      setSelection({ profileId: profileLocal.id, method }),
  };
}

export function loginTitle(
  profiles: { profiles: readonly PublicAuthProfile[]; profileSelectorEnabled: boolean } | undefined,
): string {
  if (profiles?.profileSelectorEnabled === false) return "Entrar no prontuário";
  if (profiles?.profiles.length === 1) return "Entrar no prontuário";
  return "Selecionar perfil";
}
