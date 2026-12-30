import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIcon, Button, Field, Input } from "../../components/ui/primitives";
import { authErrorMessage } from "./auth-error";
import { isValidOptionalPin, setupPasswordsMatch } from "./setup-validation";

export type SetupValues = {
  name: string;
  crm?: string;
  specialty?: string;
  password: string;
  pin?: string;
};

/**
 * Single initial-admin setup form for the clinical shell and the native
 * vault, parametrized by API: password confirmation and PIN validation with
 * a visible message. On error nothing typed is cleared, so the clinician
 * only fixes what failed; secrets are cleared only after success.
 */
const profilePasswordMaxLength = 128;

export function SetupForm({
  nameLabel = "Nome completo",
  submitLabel = "Criar administrador",
  pendingLabel = "Criando administrador...",
  errorFallback = "Não foi possível criar o administrador. Confira os dados e tente novamente.",
  onSetup,
}: {
  nameLabel?: string;
  submitLabel?: string;
  pendingLabel?: string;
  errorFallback?: string;
  onSetup: (values: SetupValues) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [crm, setCrm] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [pin, setPin] = useState("");
  const passwordTooLong = password.length > profilePasswordMaxLength;
  const confirmationTooLong = passwordConfirmation.length > profilePasswordMaxLength;
  const passwordLengthValid = !passwordTooLong && !confirmationTooLong;
  const passwordsMatch = setupPasswordsMatch(password, passwordConfirmation);
  const pinValid = isValidOptionalPin(pin);

  const setupMutation = useMutation({
    gcTime: 0,
    mutationFn: () =>
      onSetup({
        name: name.trim(),
        ...(crm.trim() ? { crm: crm.trim() } : {}),
        ...(specialty.trim() ? { specialty: specialty.trim() } : {}),
        password,
        ...(pin.length > 0 ? { pin } : {}),
      }),
    onSuccess: () => {
      setPassword("");
      setPasswordConfirmation("");
      setPin("");
    },
  });

  return (
    <form
      autoComplete="off"
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (passwordsMatch && passwordLengthValid && pinValid) setupMutation.mutate();
      }}
    >
      <Field label={nameLabel}>
        <Input
          value={name}
          required
          minLength={2}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="CRM / UF (opcional)">
          <Input
            value={crm}
            maxLength={120}
            placeholder="Ex.: CRM/SP 123456"
            onChange={(event) => setCrm(event.target.value)}
          />
        </Field>
        <Field label="Especialidade (opcional)">
          <Input
            value={specialty}
            maxLength={120}
            placeholder="Ex.: Clínica Médica"
            onChange={(event) => setSpecialty(event.target.value)}
          />
        </Field>
      </div>
      <Field label="Senha do perfil (mínimo 8 caracteres)">
        <Input
          value={password}
          type="password"
          autoComplete="new-password"
          minLength={8}
          required
          aria-invalid={passwordTooLong}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      {passwordTooLong ? (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          A senha do perfil pode ter no máximo {profilePasswordMaxLength} caracteres.
        </p>
      ) : null}
      <Field label="Confirmar senha">
        <Input
          value={passwordConfirmation}
          type="password"
          autoComplete="new-password"
          minLength={8}
          required
          aria-invalid={confirmationTooLong || (passwordConfirmation.length > 0 && !passwordsMatch)}
          onChange={(event) => setPasswordConfirmation(event.target.value)}
        />
      </Field>
      {confirmationTooLong && !passwordTooLong ? (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          A confirmação da senha pode ter no máximo {profilePasswordMaxLength} caracteres.
        </p>
      ) : null}
      <Field label="PIN rápido opcional (4 a 6 dígitos)">
        <Input
          value={pin}
          type="password"
          inputMode="numeric"
          maxLength={6}
          placeholder="4 a 6 dígitos"
          aria-invalid={!pinValid}
          onChange={(event) => setPin(event.target.value.replaceAll(/\D/gu, "").slice(0, 6))}
        />
      </Field>
      {passwordConfirmation.length > 0 && !passwordsMatch ? (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          As senhas não coincidem.
        </p>
      ) : null}
      {!pinValid ? (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          Use entre 4 e 6 dígitos numéricos no PIN ou deixe o campo em branco.
        </p>
      ) : null}
      {setupMutation.error ? (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          {authErrorMessage(setupMutation.error, errorFallback)}
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={
          !passwordsMatch ||
          !passwordLengthValid ||
          !pinValid ||
          setupMutation.isPending ||
          name.trim().length < 2
        }
      >
        {setupMutation.isPending ? (
          <ActivityIcon kind="vault" size={16} className="text-current" />
        ) : null}
        {setupMutation.isPending ? pendingLabel : submitLabel}
      </Button>
    </form>
  );
}
