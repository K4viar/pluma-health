import { DurableObject } from "cloudflare:workers";
import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import {
  defaultRelayLimits,
  quotaOperations,
  type Reservation,
} from "../../../tooling/telemetry-quota-core";
import { makeRelayHandler } from "../../../tooling/telemetry-relay-core";

type Env = { QUOTA: DurableObjectNamespace; UPSTREAM_ORIGIN: string; UPSTREAM_TOKEN: string };
const schema =
  "CREATE TABLE IF NOT EXISTS telemetry_quota (period TEXT NOT NULL, scope TEXT NOT NULL, subject TEXT NOT NULL, used INTEGER NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(period,scope,subject)) STRICT";
export class Quota extends DurableObject<Env> {
  private initialized = false;
  private initialize() {
    if (this.initialized) return;
    this.ctx.storage.sql.exec(schema);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS quota_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL)",
    );
    this.initialized = true;
  }
  private reserve(rows: Reservation[], now: number): boolean {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      // Prune at UTC day boundary; bounded counters and at most one cleanup per day.
      const day = new Date(now).toISOString().slice(0, 10);
      const last = sql
        .exec<{ value: string }>("SELECT value FROM quota_meta WHERE key='pruned'")
        .toArray()[0]?.value;
      if (last !== day) {
        sql.exec("DELETE FROM telemetry_quota WHERE expires<=?", now);
        sql.exec(
          "INSERT INTO quota_meta VALUES ('pruned',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          day,
        );
      }
      if (
        rows.some(
          (r) =>
            (sql
              .exec<{ used: number }>(
                "SELECT used FROM telemetry_quota WHERE period=? AND scope=? AND subject=?",
                r.period,
                r.scope,
                r.subject,
              )
              .toArray()[0]?.used ?? 0) +
              r.amount >
            r.limit,
        )
      )
        return false;
      for (const r of rows)
        sql.exec(
          "INSERT INTO telemetry_quota VALUES(?,?,?,?,?) ON CONFLICT(period,scope,subject) DO UPDATE SET used=used+excluded.used",
          r.period,
          r.scope,
          r.subject,
          r.amount,
          r.expires,
        );
      return true;
    });
  }
  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (req.method !== "POST" || (path !== "/request" && path !== "/events"))
      return new Response(null, { status: 404 });
    if (req.headers.get("content-type") !== "application/json")
      return new Response(null, { status: 415 });
    let body: unknown;
    try {
      const reader = req.body?.getReader();
      if (!reader) return new Response(null, { status: 400 });
      const decoder = new TextDecoder();
      let size = 0;
      let raw = "";
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- Bound the body before reading another chunk.
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 512) {
          // eslint-disable-next-line no-await-in-loop -- Cancel the oversized stream before rejecting.
          await reader.cancel();
          return new Response(null, { status: 413 });
        }
        raw += decoder.decode(next.value, { stream: true });
      }
      body = JSON.parse(raw + decoder.decode());
    } catch {
      return new Response(null, { status: 400 });
    }
    if (
      !body ||
      typeof body !== "object" ||
      !("subject" in body) ||
      typeof body.subject !== "string" ||
      !body.subject ||
      body.subject.length > 128
    )
      return new Response(null, { status: 400 });
    this.initialize();
    const now = Date.now();
    const quota = quotaOperations(this.env.UPSTREAM_TOKEN, defaultRelayLimits, (rows, time) =>
      this.reserve(rows, time),
    );
    let allowed: boolean;
    if (path === "/request") allowed = quota.request(body.subject, now);
    else if (
      path === "/events" &&
      "ai" in body &&
      typeof body.ai === "boolean" &&
      "amount" in body &&
      typeof body.amount === "number" &&
      Number.isInteger(body.amount) &&
      body.amount > 0 &&
      body.amount <= 20
    )
      allowed = quota.events(body.subject, body.ai, body.amount, now);
    else return new Response(null, { status: 400 });
    return new Response(null, { status: allowed ? 204 : 429 });
  }
}
const admission = { inFlight: 0 };
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const stub = env.QUOTA.get(env.QUOTA.idFromName("global-v1"));
    try {
      const reserve = async (path: string, body: Record<string, unknown>) => {
        const res = await stub.fetch("https://quota.internal" + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.status === 204) return true;
        if (res.status === 429) return false;
        throw Error("Quota unavailable");
      };
      const handler = makeRelayHandler({
        admission,
        origin: env.UPSTREAM_ORIGIN,
        token: env.UPSTREAM_TOKEN,
        diagnostic: (reason, status) =>
          console.warn(JSON.stringify({ event: "relay_failure", reason, status })),
        quota: {
          request: (subject) => reserve("/request", { subject }),
          events: (subject, ai, amount) => reserve("/events", { subject, ai, amount }),
        },
      });
      return await handler(req, req.headers.get("CF-Connecting-IP") || "unknown");
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
