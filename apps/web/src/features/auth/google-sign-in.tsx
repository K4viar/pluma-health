import { useQuery } from "@tanstack/react-query";
import { getEnvironment, queryKeys } from "../../lib/api";

export function GoogleSignIn() {
  // Google rejects embedded user agents; use normal browser login until the native
  // system-browser handoff is implemented. Local password login remains available.
  const browser = !/Electron\//u.test(navigator.userAgent);
  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    enabled: browser,
  });
  if (!browser || !environment.data?.environment.capabilities.googleSignIn) return null;
  return (
    <div className="grid gap-2">
      {new URLSearchParams(window.location.search).get("google") === "failed" && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          Não foi possível entrar com Google. Confira o vínculo da conta ou use sua senha.
        </p>
      )}
      <a
        className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-clinical-border px-4 text-sm font-medium"
        href="/api/auth/google/start"
      >
        Entrar com Google
      </a>
    </div>
  );
}
