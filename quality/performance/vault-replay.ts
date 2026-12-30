// Run with bun quality/performance/vault-replay.ts. Compare reducer retention in fresh processes,
// not whole-vault restore RSS: the synthetic graph has already been populated in both cases.
import { StreamHistory } from "../../packages/vault-store/src/stream-history";
import type { ProjectionReducer } from "../../packages/vault-store/src/format";

const revisions = 1500;
const fields = 400;
const hash = (n: number) => n.toString().padStart(43, "0");

function sample(rolling: boolean) {
  const history = new StreamHistory();
  const id = "00000000-0000-0000-0000-000000000001";
  for (let i = 1; i <= revisions; i++) {
    const previous = i === 1 ? null : hash(i - 1);
    history.add({
      header: {
        vaultId: id,
        envelopeVersion: 1,
        schemaVersion: 1,
        factId: id,
        streamId: id,
        streamSeq: i,
        previousStreamHash: previous,
        scopeId: id,
        keyId: id,
        keyVersion: 1,
        deviceId: id,
        deviceSeq: i,
        previousDeviceHash: previous,
        typeToken: hash(0),
      },
      content: {
        type: "Synthetic.v1",
        actorId: id,
        requestId: id,
        requestFingerprint: hash(0),
        recordedAt: "2026-01-01T00:00:00.000Z",
        payload: null,
      },
      contentHash: hash(i),
    });
  }
  const reducer: ProjectionReducer = {
    version: 1,
    reduce(previous, fact) {
      const seq = Number(previous?.lookups[0]?.value ?? 0) + fact.header.streamSeq;
      return {
        value: Array.from({ length: fields }, (_, n) => ({ n, seq })),
        lookups: [{ namespace: "synth", value: String(seq), unique: false }],
      };
    },
  };
  const prior = hash(revisions / 2);
  Bun.gc(true);
  const rssAtStart = process.memoryUsage.rss();
  const start = performance.now();
  const states = rolling
    ? history.project(reducer, prior)
    : (() => {
        const all = history.projections(reducer);
        return { current: all.get(hash(revisions)), previous: all.get(prior) };
      })();
  const elapsedMs = performance.now() - start;
  return {
    revisions,
    fields,
    elapsedMs,
    initialRssMiB: rssAtStart / 1048576,
    maxRssMiB: process.resourceUsage().maxRSS / 1024,
    result: new Bun.CryptoHasher("sha256").update(JSON.stringify(states)).digest("hex"),
  };
}

const run = (method: string): ReturnType<typeof sample> => {
  const r = Bun.spawnSync([process.execPath, import.meta.path, method]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return JSON.parse(r.stdout.toString());
};

if (process.argv[2] === "rolling" || process.argv[2] === "graph") {
  console.log(JSON.stringify(sample(process.argv[2] === "rolling")));
} else {
  const graph = run("graph");
  const rolling = run("rolling");
  if (graph.result !== rolling.result) throw new Error("Different synthetic projections");
  console.log(JSON.stringify({ graph, rolling }, null, 2));
}
