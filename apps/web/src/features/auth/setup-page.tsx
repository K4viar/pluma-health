import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Shield } from "lucide-react";
import { useState } from "react";
import { ActivityIcon, Button, Field, Input } from "../../components/ui/primitives";
import { queryKeys, setupAdmin, signInWithPassword } from "../../lib/api";
import { AuthFrame } from "./auth-frame";
import { authErrorMessage } from "./auth-error";

export function SetupPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [crm, setCrm] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [pin, setPin] = useState("");
  const passwordsMatch = password === passwordConfirmation;
  const pinValid = pin.length === 0 || /^\d{4,6}$/u.test(pin);

  const setupMutation = useMutation({
    mutationFn: async () => {
      const created = await setupAdmin({
        name: name.trim(),
        ...(crm.trim() ? { crm: crm.trim() } : {}),
        ...(specialty.trim() ? { specialty: specialty.trim() } : {}),
        password,
        ...(pin.length > 0 ? { pin } : {}),
      });
      await signInWithPassword({ userId: created.user.id, password });
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.setup }),
        queryClient.invalidateQueries({ queryKey: queryKeys.session }),
        queryClient.invalidateQueries({ queryKey: queryKeys.authProfiles }),
      ]);
      await navigate({ to: "/" });
    },
  });

  return (
    <AuthFrame icon={<Shield size={24} />} title="Perfil clínico inicial">
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (passwordsMatch && pinValid) setupMutation.mutate();
        }}
      >
        <Field label="Nome completo">
          <Input value={name} required onChange={(event) => setName(event.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="CRM / UF (opcional)">
            <Input
              value={crm}
              placeholder="CRM/SP 123456"
              onChange={(event) => setCrm(event.target.value)}
            />
          </Field>
          <Field label="Especialidade (opcional)">
            <Input
              value={specialty}
              placeholder="Clínica Médica"
              onChange={(event) => setSpecialty(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Senha do perfil">
          <Input
            value={password}
            type="password"
            minLength={8}
            required
            onChange={(event) => setPassword(event.target.value)}
          />
        </Field>
        <Field label="Confirmar senha">
          <Input
            value={passwordConfirmation}
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            aria-invalid={passwordConfirmation.length > 0 && !passwordsMatch}
            onChange={(event) => setPasswordConfirmation(event.target.value)}
          />
        </Field>
        <Field label="PIN rápido opcional (4 a 6 dígitos)">
          <Input
            value={pin}
            type="password"
            inputMode="numeric"
            maxLength={6}
            placeholder="Ex.: 2468"
            aria-invalid={!pinValid}
            onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
          />
        </Field>
        {passwordConfirmation.length > 0 && !passwordsMatch ? (
          <p className="text-sm text-clinical-danger-ink" role="alert">
            As senhas não coincidem.
          </p>
        ) : null}
        {setupMutation.error ? (
          <p className="text-sm text-clinical-danger-ink" role="alert">
            {authErrorMessage(
              setupMutation.error,
              "Não foi possível criar o administrador. Se o perfil já existir, volte para a seleção de perfis.",
            )}
          </p>
        ) : null}
        <Button type="submit" disabled={!passwordsMatch || !pinValid || setupMutation.isPending}>
          {setupMutation.isPending ? (
            <ActivityIcon kind="vault" size={16} className="text-current" />
          ) : null}
          {setupMutation.isPending ? "Criando administrador..." : "Criar administrador"}
        </Button>
      </form>
    </AuthFrame>
  );
}
