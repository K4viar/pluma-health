export function PasswordRecoveryHelp() {
  return (
    <details className="rounded-md border border-clinical-border p-3 text-sm text-clinical-muted">
      <summary className="cursor-pointer font-medium text-clinical-text">
        Esqueci minha senha
      </summary>
      <p className="mt-2">
        Solicite a um administrador local para redefinir sua senha. Se esta for a única conta
        administrativa, siga as instruções para o administrador abaixo.
      </p>
      <details className="mt-2">
        <summary className="cursor-pointer font-medium text-clinical-text">
          Instruções para o administrador
        </summary>
        <p className="mt-2">Pare o servidor e execute no computador principal:</p>
        <code className="mt-2 block overflow-x-auto rounded bg-clinical-surface-subtle p-2 text-xs text-clinical-text">
          bun run recover:admin --confirm-local-recovery --vault clinic.plumavault
        </code>
      </details>
    </details>
  );
}
