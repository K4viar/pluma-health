import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import {
  telemetryDaySchema,
  type TelemetryDay,
  type TelemetryFeature,
} from "@pluma/contracts/settings";

const daysSchema = Schema.Array(telemetryDaySchema).check(Schema.isMaxLength(30));
const decode = Schema.decodeUnknownSync(daysSchema, { onExcessProperty: "error" });

export function makeTelemetryHistory(directory: string, enabled: boolean, now = () => new Date()) {
  const path = join(directory, "history-v1.json");
  let days: TelemetryDay[] = [];
  let dirty = false;
  let writable = true;
  let prunedOn: string | undefined;
  function prune(today = now().toISOString().slice(0, 10)) {
    if (prunedOn === today) return;
    prunedOn = today;
    const cutoff = new Date(Date.parse(today) - 29 * 86400000).toISOString().slice(0, 10);
    const retained = days
      .filter((day) => day.day >= cutoff && day.day <= today)
      .toSorted((a, b) => a.day.localeCompare(b.day))
      .slice(-30);
    if (retained.length !== days.length || retained.some((item, index) => item !== days[index])) {
      days = retained;
      dirty = true;
    }
  }
  function flush() {
    prune();
    if (!dirty) return;
    const temporary = path + "." + randomUUID();
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(temporary, JSON.stringify(days), { mode: 0o600, flag: "wx" });
      renameSync(temporary, path);
      dirty = false;
      writable = true;
    } catch {
      writable = false;
    } finally {
      try {
        unlinkSync(temporary);
      } catch {
        /* Already renamed or absent. */
      }
    }
  }
  function clear() {
    days = [];
    dirty = false;
    try {
      unlinkSync(path);
      writable = true;
    } catch (error) {
      writable = error instanceof Error && "code" in error && error.code === "ENOENT";
      // Retry an empty replacement if deletion failed.
      if (!writable) {
        dirty = true;
        flush();
      }
    }
  }
  if (enabled) {
    try {
      if (statSync(path).size > 256 * 1024) throw new Error("History exceeds bounds");
      days = [...decode(JSON.parse(readFileSync(path, "utf8")))];
      prune();
    } catch {
      days = [];
    }
  } else clear();
  function change(update: (day: TelemetryDay) => TelemetryDay) {
    const day = now().toISOString().slice(0, 10);
    prune(day);
    const previous = days.find((item) => item.day === day);
    const next = update(
      previous ?? {
        day,
        operations: [],
        peakRssBytes: 0,
        peakCpuPercent: 0,
      },
    );
    if (next === previous) return;
    days = [...days.filter((item) => item.day !== day), next];
    dirty = true;
  }
  return {
    record(feature: TelemetryFeature, durationMs: number, success: boolean) {
      change((day) => {
        const previous = day.operations.find((item) => item.feature === feature) ?? {
          feature,
          count: 0,
          failures: 0,
          totalMs: 0,
        };
        return {
          ...day,
          operations: [
            ...day.operations.filter((item) => item.feature !== feature),
            {
              feature,
              count: previous.count + 1,
              failures: previous.failures + Number(!success),
              totalMs: previous.totalMs + durationMs,
            },
          ],
        };
      });
    },
    sample(rssBytes: number, cpuPercent: number) {
      change((day) =>
        rssBytes <= day.peakRssBytes && cpuPercent <= day.peakCpuPercent
          ? day
          : {
              ...day,
              peakRssBytes: Math.max(day.peakRssBytes, rssBytes),
              peakCpuPercent: Math.max(day.peakCpuPercent, cpuPercent),
            },
      );
    },
    status() {
      prune();
      return days;
    },
    writable: () => writable,
    flush,
    clear,
  };
}
export type TelemetryHistory = ReturnType<typeof makeTelemetryHistory>;
