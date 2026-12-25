import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { LockKeyhole, UserPlus } from "lucide-react";
import {
  getSetupStatus,
  listAuthProfiles,
  queryKeys,
  signInWithPassword,
  signInWithPin,
} from "../../lib/api";
import { AuthFrame } from "./auth-frame";
import { LoginForm } from "./login-form";
import { loginTitle } from "../use-login-profile";

const allowedNextPaths = new Set(["/", "/microphone", "/encounters", "/agenda", "/patients"]);

export function LoginPage() {
  const navigate = useNavigate();
  const searchStr = useLocation({ select: (location) => location.searchStr });
  const requestedNext = new URLSearchParams(searchStr).get("next")?.trim() ?? "";
  const postLoginPath = allowedNextPaths.has(requestedNext) ? requestedNext : "/";
  const queryClient = useQueryClient();
  const setupQuery = useQuery({ queryKey: queryKeys.setup, queryFn: getSetupStatus });
  const profilesQuery = useQuery({
    queryKey: queryKeys.authProfiles,
    queryFn: listAuthProfiles,
    enabled: setupQuery.data?.needsSetup === false,
  });

  if (setupQuery.data?.needsSetup) {
    return (
      <AuthFrame icon={<UserPlus size={24} />} title="Primeiro acesso" stagger>
        <p className="mb-4 text-sm text-clinical-muted">
          O cofre está aberto, mas ainda não há um perfil profissional cadastrado.
        </p>
        <Link
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md btn-primary px-4 text-sm font-medium"
          to="/setup"
        >
          Cadastrar perfil clínico administrador
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame icon={<LockKeyhole size={24} />} title={loginTitle(profilesQuery.data)}>
      <LoginForm
        profiles={profilesQuery.data}
        profilesError={setupQuery.isError || profilesQuery.isError}
        profilesPending={profilesQuery.isPending}
        onRetryProfiles={() => {
          void setupQuery.refetch();
          void profilesQuery.refetch();
        }}
        signInWithPin={signInWithPin}
        signInWithPassword={signInWithPassword}
        onSignedIn={async () => {
          await queryClient.invalidateQueries({ queryKey: queryKeys.session });
          await queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles });
          await navigate({ to: postLoginPath });
        }}
        onPinError={() => {
          void queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles });
        }}
        footer={
          <Link
            className="inline-flex min-h-10 items-center font-medium text-clinical-muted hover:underline"
            to="/pairing"
          >
            Pareamento LAN/Tailscale
          </Link>
        }
      />
    </AuthFrame>
  );
}
