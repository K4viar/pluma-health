import { propertyBudget } from "../../../quality/property";
import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import {
  createVault,
  openVaultWithMasterKey,
  type AppendCommand,
  type AppendResult,
  type Vault,
} from "../src";
import { command, passphrase, reducer, sentinels } from "./helpers";

const budget = propertyBudget(12);
type Model = { revision: number; note: string };
type State = { writers: [Vault, Vault]; last: AppendCommand; result: AppendResult };

const edit = fc
  .tuple(
    fc.constantFrom("append", "retry", "divergent", "race"),
    fc.boolean(),
    fc.string({ maxLength: 20 }),
  )
  .map(([operation, secondFirst, suffix]): fc.Command<Model, State> => ({
    check: () => true,
    toString: () => `${operation}(${secondFirst ? "B" : "A"}, ${JSON.stringify(suffix)})`,
    run(model, real) {
      const writer = real.writers[secondFirst ? 1 : 0];
      const other = real.writers[secondFirst ? 0 : 1];
      const note = sentinels[2] + suffix;
      const payload = { fullName: sentinels[0], cpf: sentinels[1], note };
      if (operation === "retry") {
        expect(writer.append(real.last, reducer)).toEqual(real.result);
      } else if (operation === "divergent") {
        expect(() =>
          writer.append({ ...real.last, payload: { ...payload, fullName: "Divergente" } }, reducer),
        ).toThrow("conflict");
      } else {
        const change = {
          scopeId: real.result.scopeId,
          streamId: real.result.streamId,
          expectedHead: real.result.head,
          type: "PatientDemographicsCorrected.v1",
          payload,
        };
        const stale = command(change);
        real.last = command(change);
        real.result = writer.append(real.last, reducer);
        if (operation === "race") expect(() => other.append(stale, reducer)).toThrow("conflict");
        model.revision++;
        model.note = note;
      }
      expect(other.readStream(real.result.streamId)).toHaveLength(model.revision);
      expect(other.readProjection(real.result.streamId)?.value).toMatchObject({ note: model.note });
    },
  }));

test("independent writers deduplicate retries, reject stale heads and seal patient data in WAL", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-pbt-vault-"));
  const template = join(dir, "template.plumavault");
  try {
    const original = await createVault(template, passphrase);
    const key = await original
      .withMasterKey((vmk) => Buffer.from(vmk))
      .finally(() => original.close());
    try {
      fc.assert(
        fc.property(fc.commands([edit], { maxCommands: 14 }), (commands) => {
          const run = mkdtempSync(join(dir, "run-"));
          const path = join(run, "clinic.plumavault");
          const opened: Vault[] = [];
          try {
            copyFileSync(template, path);
            const first = openVaultWithMasterKey(path, key);
            opened.push(first);
            const second = openVaultWithMasterKey(path, key);
            opened.push(second);
            const last = command();
            const result = first.append(last, reducer);
            const model = { revision: 1, note: sentinels[2] };
            fc.modelRun(
              () => ({ model, real: { writers: [first, second], last, result } satisfies State }),
              commands,
            );
            expect(second.verify().facts).toBe(model.revision);
            for (const file of [path, path + "-wal"]) {
              const bytes = readFileSync(file);
              expect(bytes.length).toBeGreaterThan(0);
              for (const sentinel of sentinels)
                expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
            }
          } finally {
            for (const handle of opened) handle.close();
            rmSync(run, { recursive: true, force: true });
          }
        }),
        budget,
      );
    } finally {
      key.fill(0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
