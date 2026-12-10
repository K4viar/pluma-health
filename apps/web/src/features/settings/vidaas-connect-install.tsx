import { useMutation } from "@tanstack/react-query";
import { Button } from "../../components/ui/primitives";

export function VidaasConnectInstall() {
  const desktop = (
    window as Window & {
      medsuiteDesktop?: { downloadVidaasConnect?: () => Promise<"saved" | "cancelled"> };
    }
  ).medsuiteDesktop;
  const download = useMutation({
    mutationFn: async () => {
      if (!desktop?.downloadVidaasConnect) throw new Error("Abra o Pluma Desktop no Windows.");
      return desktop.downloadVidaasConnect();
    },
  });
  return (
    <div className="grid gap-2 rounded-md border border-clinical-border p-2.5">
      <strong>VIDaaS Connect</strong>
      <p>Middleware gratuito da Valid para usar o certificado pessoal, sem contratar uma API.</p>
      {desktop?.downloadVidaasConnect ? (
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={download.isPending}
            onClick={() => download.mutate()}
          >
            {download.isPending ? "Baixando e verificando…" : "Baixar instalador do VIDaaS Connect"}
          </Button>
          <p className="text-clinical-muted">
            Windows · versão 1.5.1 · 125 MB. O instalador oficial não tem assinatura Authenticode. O
            Pluma verifica sua integridade, mas não o executa automaticamente. Verifique a origem
            antes de abri-lo e siga os avisos do Windows.
          </p>
          {download.data === "saved" && (
            <output>
              Download verificado. O arquivo está na pasta escolhida. Abra-o manualmente, conclua a
              instalação, pareie o certificado e atualize a lista de certificados.
            </output>
          )}
          {download.isError && (
            <p role="alert">
              Não foi possível salvar ou verificar o instalador. Tente outro nome de arquivo ou
              consulte o site oficial.
            </p>
          )}
        </>
      ) : (
        <p className="text-clinical-muted">
          Para baixar diretamente pelo Pluma, abra o aplicativo desktop local no Windows. No macOS,
          use o site oficial; assinatura nativa ainda não homologada.
        </p>
      )}
      <a
        className="underline"
        href="https://validcertificadora.com.br/pages/certificado-em-nuvem"
        target="_blank"
        rel="noopener noreferrer"
      >
        Site oficial e instruções de instalação
      </a>
    </div>
  );
}
