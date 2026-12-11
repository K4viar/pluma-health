import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Badge, Button } from "../../components/ui/primitives";
import { clinicalApi } from "../../lib/api";
import { dataSize } from "./local-resource-progress";

export function StrataCatalog({ managedAssistantActive }: { managedAssistantActive: boolean }) {
  const catalog = useMutation({ mutationFn: clinicalApi.strataModelCatalog });
  const hardware = catalog.data?.hardware;
  return (
    <section
      aria-label="Modelos do Strata"
      className="grid gap-3 rounded-lg border border-clinical-border p-3 md:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Modelos do Strata</h3>
          <p className="text-sm text-clinical-muted">
            Compare as versões do Inkling 2 Mini disponíveis para usar no Strata.
          </p>
        </div>
        <Button variant="secondary" disabled={catalog.isPending} onClick={() => catalog.mutate()}>
          {catalog.isPending
            ? "Consultando catálogo..."
            : catalog.data
              ? "Atualizar catálogo"
              : "Consultar catálogo do Strata"}
        </Button>
      </div>
      {catalog.error && (
        <p role="alert" className="text-sm">
          {catalog.error.message}
        </p>
      )}
      {catalog.data && (
        <>
          <p className="text-sm text-clinical-muted">
            {hardware?.kind === "nvidia"
              ? `GPU NVIDIA com ${hardware.vramGiB.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GiB de VRAM.`
              : hardware?.kind === "appleSilicon"
                ? `Apple Silicon com ${hardware.memoryGiB.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} GiB de memória unificada.`
                : "Confira os requisitos no Strata para a GPU deste computador."}
            {hardware?.kind !== "unknown" && catalog.data.recommendedModel === null
              ? " Nenhuma das opções disponíveis atende à memória recomendada."
              : ""}
          </p>
          {catalog.data.models.length === 0 ? (
            <p className="text-sm">Nenhuma versão nativa do Inkling foi encontrada no catálogo.</p>
          ) : (
            <ul className="grid gap-2 sm:grid-cols-3">
              {catalog.data.models.map((model) => (
                <li key={model.id} className="rounded-md border border-clinical-border p-2.5">
                  <h4 className="text-sm font-medium">Inkling 2 Mini {model.id}</h4>
                  <p className="text-xs text-clinical-muted">
                    {dataSize(model.downloadBytes)} ·{" "}
                    {hardware?.kind === "appleSilicon"
                      ? `${model.recommendedUnifiedGiB} GiB em Apple Silicon`
                      : `${model.recommendedVramGiB} GiB de VRAM`}
                  </p>
                  {catalog.data?.recommendedModel === model.id && (
                    <Badge>Sugerido para este computador</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-clinical-muted">
            A sugestão usa a capacidade de memória recomendada pelo fornecedor; a memória livre pode
            variar conforme os outros programas abertos. Instale e carregue a versão escolhida no
            Strata e conecte-a ao Pluma Health.
            {managedAssistantActive &&
              " Desative o Assistente gerenciado acima antes de usar outro modelo."}
          </p>
        </>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
        <a
          href="https://github.com/Niko1221/Strata/blob/main/docs/MODELS.md"
          target="_blank"
          rel="noreferrer"
          className="underline"
        >
          Ver todos os modelos do Strata
        </a>
        <Link to="/settings" search={{ section: "ai" }} className="underline">
          Conectar modelo em Preparar IA
        </Link>
      </div>
    </section>
  );
}
