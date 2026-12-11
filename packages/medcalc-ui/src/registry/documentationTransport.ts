import type { PreparedDocumentationMap } from "@pluma/medcalc-core/registry/documentationTypes";

export type DocumentationWorkerReply =
  { status: "ready"; entries: PreparedDocumentationMap } | { status: "failed"; message: string };

export function loadDocumentationCategory(url: string): Promise<PreparedDocumentationMap> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./documentationWorker.ts", import.meta.url), {
      type: "module",
    });
    const cleanup = () => {
      clearTimeout(deadline);
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      worker.removeEventListener("messageerror", onMessageError);
      worker.terminate();
    };
    const fail = (error: unknown) => {
      cleanup();
      reject(error);
    };
    const onMessage = (event: MessageEvent<DocumentationWorkerReply>) => {
      cleanup();
      if (event.data.status === "ready") resolve(event.data.entries);
      else reject(new Error(event.data.message));
    };
    const onError = (event: Event) => {
      event.preventDefault();
      fail(new Error("Não foi possível iniciar o carregamento da documentação."));
    };
    const onMessageError = () => fail(new Error("Não foi possível receber a documentação."));
    const deadline = setTimeout(
      () =>
        fail(
          new DOMException("O tempo de carregamento da documentação foi excedido.", "TimeoutError"),
        ),
      15000,
    );
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.addEventListener("messageerror", onMessageError);
    try {
      worker.postMessage(url, { transfer: [] });
    } catch (error: unknown) {
      fail(error);
    }
  });
}
