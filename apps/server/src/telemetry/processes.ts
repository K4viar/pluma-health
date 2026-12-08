import { join } from "node:path";
import { Schema } from "effect";
import {
  telemetryProcessSchema,
  type TelemetryProcess,
  type TelemetryStatus,
} from "@medsuite/contracts/settings";

type Child = {
  readonly pid: number;
  readonly exitCode: number | null;
  readonly exited: Promise<number>;
};
type Reading = { pid: number; parent: number; rssBytes: number; cpuSeconds: number };
const windowsReading = Schema.Struct({
  ProcessId: Schema.Number,
  ParentProcessId: Schema.Number,
  WorkingSetSize: Schema.Number,
  KernelModeTime: Schema.Number,
  UserModeTime: Schema.Number,
});
const decodeWindows = Schema.decodeUnknownSync(Schema.Array(windowsReading));
function number(value: string | undefined) {
  return value !== undefined && value.trim() !== "" && Number.isFinite(Number(value))
    ? Number(value)
    : undefined;
}
function cpuTime(raw: string) {
  const [clock, days] = raw.includes("-")
    ? [raw.split("-")[1] ?? "", Number(raw.split("-")[0])]
    : [raw, 0];
  const parts = clock.split(":").map(Number);
  return days * 86400 + parts.reduce((sum, value) => sum * 60 + value, 0);
}
async function run(command: string[], timeout = 3000) {
  try {
    const child = Bun.spawn(command, {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
      timeout,
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? output : undefined;
  } catch {
    return undefined;
  }
}
export function parseProcessTable(output: string): Reading[] {
  const rows: Reading[] = [];
  for (const line of output.trim().split(/\r?\n/u)) {
    const [p, pp, rss, time] = line.trim().split(/\s+/u);
    const pid = number(p),
      parent = number(pp),
      memory = number(rss),
      cpuSeconds = time ? cpuTime(time) : NaN;
    if (
      pid !== undefined &&
      pid > 0 &&
      parent !== undefined &&
      parent >= 0 &&
      memory !== undefined &&
      memory >= 0 &&
      Number.isFinite(cpuSeconds) &&
      cpuSeconds >= 0
    )
      rows.push({ pid, parent, rssBytes: memory * 1024, cpuSeconds });
  }
  return rows;
}
export function attributeProcesses(
  rows: readonly Reading[],
  roots: ReadonlyMap<number, TelemetryProcess>,
) {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const owner = new Map<number, TelemetryProcess>();
  for (const row of rows) {
    let pid = row.pid;
    const seen = new Set<number>();
    while (pid > 0 && !seen.has(pid)) {
      seen.add(pid);
      const component = roots.get(pid);
      if (component) {
        owner.set(row.pid, component);
        break;
      }
      pid = byPid.get(pid)?.parent ?? 0;
    }
  }
  return owner;
}
export function parseGpuProcesses(output: string) {
  const result = new Map<number, number>();
  for (const line of output.trim().split(/\r?\n/u)) {
    const [p, m] = line.split(",");
    const pid = number(p),
      mib = number(m);
    if (pid !== undefined && pid > 0 && mib !== undefined && mib >= 0)
      result.set(pid, (result.get(pid) ?? 0) + mib);
  }
  return result;
}
export function makeProcessMonitor() {
  const children = new Map<Child, TelemetryProcess>();
  let previous = new Map<
    number,
    { seconds: number; sampledAt: number; component: TelemetryProcess }
  >();
  let current: TelemetryStatus["processes"] = [];
  let pending: Promise<TelemetryStatus["processes"]> | undefined;
  let generation = 0;
  let observeExit: (() => void) | undefined;
  function track(component: TelemetryProcess, child: Child) {
    if (
      !Schema.is(telemetryProcessSchema)(component) ||
      children.size >= 64 ||
      !Number.isSafeInteger(child.pid) ||
      child.pid <= 0
    )
      return;
    children.set(child, component);
    void child.exited.then(
      (code) => {
        children.delete(child);
        previous.delete(child.pid);
        // Positive exit status means a nonzero process exit, not necessarily a native crash.
        if (code > 0) {
          try {
            observeExit?.();
          } catch {
            /* Noncritical. */
          }
        }
        return undefined;
      },
      () => {
        children.delete(child);
        previous.delete(child.pid);
        return undefined;
      },
    );
  }
  async function sample(started: number) {
    const selected = [...children].filter(([child]) => child.exitCode === null);
    if (!selected.length) return [];
    const command =
      process.platform === "win32"
        ? [
            join(
              process.env.SYSTEMROOT ?? "C:\\Windows",
              "System32",
              "WindowsPowerShell",
              "v1.0",
              "powershell.exe",
            ),
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "@(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n='WorkingSetSize';e={[double]$_.WorkingSetSize}},@{n='KernelModeTime';e={[double]$_.KernelModeTime}},@{n='UserModeTime';e={[double]$_.UserModeTime}}) | ConvertTo-Json -Compress",
          ]
        : ["/bin/ps", "-ax", "-o", "pid=,ppid=,rss=,time="];
    const [output, gpuOutput] = await Promise.all([
      run(command, process.platform === "win32" ? 10_000 : 3000),
      run([
        "nvidia-smi",
        "--query-compute-apps=pid,used_gpu_memory",
        "--format=csv,noheader,nounits",
      ]),
    ]);
    if (!output || generation !== started) return [];
    let rows: Reading[];
    try {
      if (process.platform === "win32") {
        const raw: unknown = JSON.parse(output);
        rows = decodeWindows(Array.isArray(raw) ? raw : [raw]).map((x) => ({
          pid: x.ProcessId,
          parent: x.ParentProcessId,
          rssBytes: x.WorkingSetSize,
          cpuSeconds: (x.KernelModeTime + x.UserModeTime) / 10000000,
        }));
      } else rows = parseProcessTable(output);
    } catch {
      return [];
    }
    const roots = new Map(
      selected
        .filter(([child]) => child.exitCode === null && children.has(child))
        .map(([child, component]) => [child.pid, component]),
    );
    const owners = attributeProcesses(rows, roots);
    const gpu = gpuOutput === undefined ? undefined : parseGpuProcesses(gpuOutput);
    const next = new Map<
      number,
      { seconds: number; sampledAt: number; component: TelemetryProcess }
    >();
    const aggregate = new Map<
      TelemetryProcess,
      {
        component: TelemetryProcess;
        processCount: number;
        rssBytes: number;
        cpuPercent: number;
        gpuMemoryMib: number | null;
      }
    >();
    const at = performance.now();
    for (const row of rows) {
      const component = owners.get(row.pid);
      if (!component) continue;
      const prior = previous.get(row.pid);
      const cpu =
        prior?.component === component
          ? Math.max(
              0,
              ((row.cpuSeconds - prior.seconds) * 100000) / Math.max(1, at - prior.sampledAt),
            )
          : 0;
      next.set(row.pid, { seconds: row.cpuSeconds, sampledAt: at, component });
      const entry = aggregate.get(component) ?? {
        component,
        processCount: 0,
        rssBytes: 0,
        cpuPercent: 0,
        gpuMemoryMib: null,
      };
      entry.processCount++;
      entry.rssBytes += row.rssBytes;
      entry.cpuPercent += cpu;
      const memory = gpu?.get(row.pid);
      if (memory !== undefined) entry.gpuMemoryMib = (entry.gpuMemoryMib ?? 0) + memory;
      aggregate.set(component, entry);
    }
    previous = next;
    return [...aggregate.values()].map((entry) => ({
      ...entry,
      cpuPercent: Math.round(entry.cpuPercent),
    }));
  }
  return {
    track,
    setExitObserver(observer: () => void) {
      observeExit = observer;
    },
    status: () => current,
    refresh() {
      if (pending) return pending;
      const started = generation;
      pending = sample(started)
        .then((result) => {
          if (generation === started) current = result;
          return current;
        })
        .finally(() => {
          pending = undefined;
        });
      return pending;
    },
    clear() {
      generation++;
      current = [];
      previous.clear();
    },
  };
}
export type ProcessMonitor = ReturnType<typeof makeProcessMonitor>;
