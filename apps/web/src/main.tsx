import { RegistryContext } from "@effect/atom-react";
import { ThemeProvider } from "@pluma/medcalc-ui/shared/contexts/ThemeProvider.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopResizeEdge } from "./components/desktop-window-chrome";
import { clientRuntime } from "./connection/runtime";
import { createPlumaRouter } from "./router";
import interLatinFont from "./assets/fonts/inter-normal-400-700-latin.woff2?url";
import newsreaderLatinFont from "./assets/fonts/newsreader-normal-400-600-latin.woff2?url";
import "./styles.css";

// Preload only the two latin faces used by the shell (UI + serif headings);
// mono, italic and latin-ext still load on demand via unicode-range.
for (const href of [interLatinFont, newsreaderLatinFont]) {
  const link = document.createElement("link");
  link.rel = "preload";
  link.as = "font";
  link.type = "font/woff2";
  link.href = href;
  link.crossOrigin = "anonymous";
  document.head.append(link);
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      retry: 1,
    },
  },
});

const router = createPlumaRouter(queryClient);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("O elemento de montagem da aplicação não está disponível.");
createRoot(root).render(
  <StrictMode>
    <RegistryContext.Provider value={clientRuntime.atoms}>
      <ThemeProvider>
        <DesktopResizeEdge />
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </ThemeProvider>
    </RegistryContext.Provider>
  </StrictMode>,
);
