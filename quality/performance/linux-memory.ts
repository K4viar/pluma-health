import {
  closeSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

function disappeared(error: unknown) {
  return (
    error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ESRCH")
  );
}

function identity(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch (error) {
    if (disappeared(error)) return undefined;
    throw error;
  }
}

function memory(root: number) {
  const pending = [root],
    seen = new Set<number>();
  const totals = { server: 0, renderer: 0, lean: 0, other: 0 };
  let measured = 0;
  while (pending.length) {
    const pid = pending.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const path = `/proc/${pid}`;
    try {
      for (const tid of readdirSync(path + "/task")) {
        try {
          const children =
            readFileSync(`${path}/task/${tid}/children`, "utf8").match(/\d+/gu) ?? [];
          for (const child of children) pending.push(Number(child));
        } catch (error) {
          if (!disappeared(error)) throw error;
        }
      }
      const executable = basename(readlinkSync(path + "/exe"));
      const args = readFileSync(path + "/cmdline", "utf8")
        .replaceAll("\0", " ")
        .split(/\s+/u);
      const match = /^Pss:\s+(\d+) kB$/mu.exec(readFileSync(path + "/smaps_rollup", "utf8"));
      if (!match) throw new Error("PSS indisponível para o PID " + pid);
      const role =
        executable === "pluma-health"
          ? "server"
          : executable === "medcalc_native"
            ? "lean"
            : args.includes("--type=renderer")
              ? "renderer"
              : "other";
      totals[role] += (Number(match[1]) * 1024) / 1_000_000;
      measured++;
    } catch (error) {
      if (!disappeared(error)) throw error;
    }
  }
  const roles = [totals.server, totals.renderer, totals.lean, totals.other];
  return [measured, roles.reduce((sum, value) => sum + value, 0), ...roles];
}

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: { pid: { type: "string" }, out: { type: "string" } },
});
const pid = Number(values.pid);
if (process.platform !== "linux" || !Number.isSafeInteger(pid) || pid <= 0 || !values.out)
  throw new Error("No Linux, informe --pid <PID principal do Electron> e --out <novo CSV>.");
const started = identity(pid);
if (!started) throw new Error("Processo ausente.");
const out = resolve(values.out);
mkdirSync(dirname(out), { recursive: true });
const fd = openSync(out, "wx", 0o600);
try {
  writeSync(
    fd,
    "timestampUTC,observedProcesses,totalPssMB,serverPssMB,rendererPssMB,leanPssMB,otherPssMB\n",
  );
  while (identity(pid) === started) {
    const sample = memory(pid);
    if (sample[0])
      writeSync(
        fd,
        [new Date().toISOString(), ...sample.map((v) => Math.round(v * 100) / 100)].join(",") +
          "\n",
      );
    Bun.sleepSync(2000);
  }
} finally {
  closeSync(fd);
}
