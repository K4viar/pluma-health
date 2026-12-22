import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import { defineConfig, normalizePath } from "vite";
import { listWebAssets } from "../../tooling/web-assets.ts";

const assetContentTypes = new Map([
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".wasm", "application/wasm"],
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
      transformIndexHtml(_html, ctx) {
        // Emit the UI sans-serif preload in HTML so the browser preload scanner
        // fetches it in parallel with the entry script instead of waiting for JS.
        const interAsset = Object.values(ctx.bundle ?? {}).find(
          (entry) =>
            entry.type === "asset" &&
            /^assets\/inter-normal-400-700-latin-.*\.woff2$/u.test(entry.fileName),
        );
        if (!interAsset) return [];
        return [
          {
            tag: "link",
            attrs: {
              rel: "preload",
              as: "font",
              type: "font/woff2",
              href: "/" + interAsset.fileName,
              crossorigin: "anonymous",
            },
            injectTo: "head",
          },
        ];
      },
    },
  ],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "prosemirror", test: /\/node_modules\/prosemirror-[^/]+\//u },
            // No calculator group: forcing every schema/metadata module into
            // one chunk also pulled its shared dependencies (Effect) into
            // that chunk and made the entry preload it. Metadata now travels
            // with the lazy catalog surfaces (hub, Omni, settings) and each
            // schema with its own lazy calculator.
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
