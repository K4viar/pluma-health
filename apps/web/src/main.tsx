import { RegistryContext } from "@effect/atom-react";
import { ThemeProvider } from "@pluma/medcalc-ui/shared/contexts/ThemeProvider.tsx";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopResizeEdge } from "./components/desktop-window-chrome";
import { clientRuntime } from "./connection/runtime";
import { createPlumaRouter } from "./router";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      retry: 1,
      networkMode: "always",
    },
    mutations: {
      retry: false,
      networkMode: "always",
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
