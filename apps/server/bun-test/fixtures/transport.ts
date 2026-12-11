import { Hono } from "hono";
import { startBunListener } from "../../src/bun-listener";

const app = new Hono();
app.get("/healthz", (c) =>
  c.json({
    fixture: "transport-only",
    runtime: "bun",
    version: Bun.version,
    loadedDotenv: process.env.PLUMA_TRANSPORT_DOTENV_SENTINEL !== undefined,
  }),
);
const listener = await startBunListener({
  app,
  hostname: "127.0.0.1",
  port: 0,
  closeWebSockets: async () => {},
  dispose: async () => {},
});
console.log(JSON.stringify({ url: listener.url }));
async function stop() {
  process.stdin.pause();
  await listener.shutdown();
}
process.stdin.once("data", () => void stop());
process.stdin.once("end", () => void stop());
