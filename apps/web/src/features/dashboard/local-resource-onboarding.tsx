import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Package } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/primitives";
import { localResourceQuery } from "../settings/local-resource-query";

export function LocalResourceOnboarding({ userId }: { userId: string }) {
  const storageKey = "pluma-local-resource-setup-dismissed:" + userId;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "true";
    } catch {
      return false;
    }
  });
  const { data } = useQuery({
    ...localResourceQuery,
    enabled: !dismissed,
    retry: false,
    refetchInterval: ({ state }) => (state.data?.installingAll ? 1000 : false),
  });
  if (
    dismissed ||
    !data?.supported ||
    data.resources.every((item) => item.enabled && item.verification?.ready)
  )
    return null;
  const inactive = data.resources.filter((item) => item.verification?.ready && !item.enabled);

  return (
    <section
      aria-label="Configuração inicial de recursos locais"
      className="no-print flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-clinical-border bg-clinical-surface p-3 md:p-4"
    >
      <div className="flex min-w-0 flex-[1_1_20rem] items-start gap-3">
        <Package size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-clinical-primary" />
        <div>
          <h2 className="text-sm font-semibold">
            {inactive.length && !data.installingAll
              ? "Ative os recursos instalados"
              : "Prepare os recursos locais"}
          </h2>
          <p className="mt-0.5 text-sm text-clinical-muted">
            {inactive.length && !data.installingAll
              ? "Há recursos testados e ainda inativos. Escolha quais deseja usar na clínica."
              : "Escolha, instale e ative os recursos de IA para este computador. Você pode continuar usando o prontuário durante a instalação."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/settings"
          search={{ section: "resources" }}
          className="btn-primary btn-tactile inline-flex min-h-9 items-center justify-center rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
        >
          {data.installingAll
            ? "Acompanhar instalação"
            : inactive.length
              ? "Escolher recursos"
              : "Preparar recursos locais"}
        </Link>
        <Button
          variant="ghost"
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(storageKey, "true");
            } catch {
              return;
            }
          }}
        >
          Agora não
        </Button>
      </div>
    </section>
  );
}
