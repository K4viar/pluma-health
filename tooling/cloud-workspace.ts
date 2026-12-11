import { parseArgs } from "node:util";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const { positionals, values } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  strict: true,
  options: {
    port: { type: "string", default: "18787" },
    origin: { type: "string" },
    "env-file": { type: "string" },
    "managed-unlock": { type: "boolean" },
  },
});
const [action, id, ...extra] = positionals;
if (
  !id ||
  !/^[a-z][a-z0-9-]{0,31}$/u.test(id) ||
  extra.length ||
  !["provision", "start", "stop", "status", "usage"].includes(action ?? "")
)
  throw new Error(
    "Usage: cloud-workspace provision|start|stop|status|usage <workspace-id> [--port 18787] [--origin https://staging.plumahealth.com.br]",
  );
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid port");
const engine = "podman";
const name = "pluma-staging-" + id;
const volume = name + "-vault";
const backupVolume = name + "-backups";
const managed = values["managed-unlock"] || action === "provision";
const secretName = name + "-unlock";
const managedArgs = managed
  ? [
      "--secret",
      secretName + ",type=mount,target=pluma-vault-unlock,uid=10001,gid=10001,mode=0400",
      "--volume",
      backupVolume + ":/backups:U",
    ]
  : [];
const limits = [
  "--read-only",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--pids-limit=256",
  "--memory=2g",
  "--cpus=2",
  "--tmpfs",
  "/tmp:rw,noexec,nosuid,size=256m",
];
const origin = values.origin;
const envFile = values["env-file"] ? resolve(values["env-file"]) : undefined;
if (envFile && !existsSync(envFile))
  throw new Error("Private workspace environment file not found");
if (origin) {
  const parsed = new URL(origin);
  if (!envFile)
    throw new Error("Hosted staging requires a private Cloudflare Access environment file");
  if (parsed.origin !== origin || parsed.protocol !== "https:")
    throw new Error("Expected HTTPS origin");
}
function run(args: string[], interactive = false) {
  const result = Bun.spawnSync([engine, ...args], {
    stdout: "inherit",
    stderr: "inherit",
    stdin: interactive ? "inherit" : "ignore",
  });
  if (result.exitCode !== 0) throw new Error("Container command failed");
}
if (action === "start" || action === "provision") {
  if (managed) {
    run(["secret", "inspect", "--format", "{{.Spec.Name}}", secretName]);
    run(["volume", "create", "--ignore", backupVolume]);
  }
  run(["volume", "create", "--ignore", volume]);
}
if (action === "provision") {
  if (origin || envFile)
    throw new Error("Provision offline, without an origin or environment file");
  run(
    [
      "run",
      "--rm",
      "--interactive",
      "--network",
      "none",
      "--pull=never",
      ...limits,
      ...managedArgs,
      "--volume",
      volume + ":/data:U",
      "--entrypoint",
      "/opt/pluma/pluma-health",
      "pluma-cloud:staging",
      "--deployment",
      "hosted-staging",
      "--provision-hosted",
      "--vault",
      "/data/clinic.plumavault",
      "--snapshot-directory",
      "/backups",
    ],
    true,
  );
} else if (action === "start") {
  run([
    "run",
    "--detach",
    "--name",
    name,
    "--label",
    "pluma.environment=synthetic-staging",
    "--pull=never",
    ...limits,
    ...managedArgs,
    "--publish",
    "127.0.0.1:" + port + ":8788",
    ...(envFile ? ["--env-file", envFile] : []),
    "--volume",
    volume + ":/data:U",
    "pluma-cloud:staging",
    ...(managed ? ["--managed-unlock"] : []),
    "--public-url",
    origin ?? "http://127.0.0.1:" + port,
    "--web-origin",
    origin ?? "http://127.0.0.1:" + port,
  ]);
} else if (action === "stop") {
  run(["stop", "--time", "60", name]);
  run(["rm", name]);
} else if (action === "usage")
  run([
    "exec",
    name,
    "/opt/pluma/pluma-health",
    "--deployment",
    "hosted-staging",
    "--vault",
    "/data/clinic.plumavault",
    "--managed-ai-usage",
  ]);
else run(["inspect", "--format", "{{.State.Status}}", name]);
