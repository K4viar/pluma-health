import { localSigningResponseTimeoutSeconds } from "@medsuite/contracts/patient-document";
import { isOcrExtractionPath } from "./native-ocr-routes";
import { websocket } from "@hono/bun";
import type { Hono } from "hono";

export const isPatientOverviewSummaryPath = (path: string) =>
  /^\/api\/assistant\/patients\/[^/]+\/overview-summary$/u.test(path);

export interface BunListenerOptions {
  app: Pick<Hono, "fetch">;
  hostname: string;
  port: number;
  closeWebSockets: () => Promise<void>;
  dispose: () => Promise<void>;
  shutdownTimeoutMs?: number;
}

export interface BunListener {
  readonly url: string;
  readonly port: number;
  shutdown(this: void): Promise<void>;
}

export async function startBunListener(options: BunListenerOptions): Promise<BunListener> {
  let server: ReturnType<typeof listen>;
  try {
    server = listen(options);
  } catch (error) {
    await options.dispose();
    throw error;
  }
  let shutdownPromise: Promise<void> | undefined;
  const performShutdown = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const stopped = server.stop(false);
      await Promise.race([
        Promise.all([stopped, options.closeWebSockets()]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Graceful shutdown timed out")),
            options.shutdownTimeoutMs ?? 10000,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      try {
        await server.stop(true);
      } finally {
        await options.dispose();
      }
    }
  };
  return {
    url: server.url.origin,
    port: server.port!,
    shutdown() {
      shutdownPromise ??= performShutdown();
      return shutdownPromise;
    },
  };
}

function listen(options: BunListenerOptions) {
  return Bun.serve({
    hostname: options.hostname,
    port: options.port,
    fetch(request, server) {
      if (request.method === "POST") {
        const path = new URL(request.url).pathname;
        if (isOcrExtractionPath(path) || isPatientOverviewSummaryPath(path))
          server.timeout(request, 135);
        else if (/^\/api\/vidaas\/attempts\/[0-9a-f-]{36}\/finish-local$/u.test(path))
          server.timeout(request, localSigningResponseTimeoutSeconds);
      }
      return options.app.fetch(request, server);
    },
    websocket: {
      ...websocket,
      maxPayloadLength: 256 * 1024,
      backpressureLimit: 512 * 1024,
      closeOnBackpressureLimit: true,
    },
  });
}
