import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Shield } from "lucide-react";
import { queryKeys, setupAdmin, signInWithPassword } from "../../lib/api";
import { AuthFrame } from "./auth-frame";
import { SetupForm } from "./setup-form";

export function SetupPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return (
    <AuthFrame icon={<Shield size={24} />} title="Perfil clínico inicial" stagger>
      <SetupForm
        errorFallback="Não foi possível criar o administrador. Se o perfil já existir, volte para a seleção de perfis."
        onSetup={async (values) => {
          const created = await setupAdmin(values);
          await signInWithPassword({ userId: created.user.id, password: values.password });
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.setup }),
            queryClient.invalidateQueries({ queryKey: queryKeys.session }),
            queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles }),
          ]);
          await navigate({ to: "/" });
        }}
      />
    </AuthFrame>
  );
}
