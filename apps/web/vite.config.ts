import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { defineConfig, normalizePath } from "vite";
import { listWebAssets } from "../../tooling/web-assets.ts";

const assetContentTypes = new Map([
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
]);

export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset({ target: "19", panicThreshold: "all_errors" })] }),
    tailwindcss(),
    {
      name: "pluma-static-assets",
      configureServer(server) {
        const assets = new Map(
          listWebAssets().map((asset) => ["/" + normalizePath(asset.name), asset]),
        );
        server.middlewares.use((req, res, next) => {
          if (req.method !== "GET" && req.method !== "HEAD") {
            next();
            return;
          }
          const pathname = req.url?.split("?")[0];
          const asset = pathname && assets.get(pathname);
          if (!asset) {
            next();
            return;
          }
          try {
            const bytes = asset.read();
            const extension = pathname.match(/\.[^./]+$/)?.[0] ?? "";
            res.setHeader(
              "Content-Type",
              assetContentTypes.get(extension) ?? "application/octet-stream",
            );
            res.setHeader("Content-Length", bytes.byteLength);
            res.setHeader("Cache-Control", "no-store");
            res.end(req.method === "HEAD" ? undefined : bytes);
          } catch (error) {
            next(error);
          }
        });
      },
      generateBundle() {
        for (const asset of listWebAssets()) {
          this.emitFile({
            type: "asset",
            fileName: normalizePath(asset.name),
            source: asset.read(),
          });
        }
      },
    },
  ],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "prosemirror", test: /\/node_modules\/prosemirror-[^/]+\//u },
            {
              name: "calculator-schemas",
              test: /\/packages\/medcalc-core\/src\/apps\/.*\/(?:schema|metadata)\.ts$/u,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
});
