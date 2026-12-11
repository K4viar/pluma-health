import { EncounterId, PatientId, ProposalId } from "@pluma/contracts";

export const { checkBoundaries }: { checkBoundaries: (root: string) => string[] } = await import(
  import.meta.resolve("../../tooling/check-boundaries.mjs")
);

export const createdAt = "2026-11-22T00:00:00.000Z";
export const proposalContext = {
  encounterId: EncounterId.make("invariant-encounter"),
  patientId: PatientId.make("invariant-patient"),
  proposalId: ProposalId.make("invariant-proposal"),
};

export type InvariantId = "INV-01" | "INV-02" | "INV-03" | "INV-04" | "INV-05";
export type Awaitable<T> = T | Promise<T>;

export class InvariantCheck {
  readonly counts: Record<string, number> = {};
  readonly counterexamples: { case: unknown; violation: string }[] = [];

  constructor(readonly id: InvariantId) {}

  count(group: string) {
    this.counts[group] = (this.counts[group] ?? 0) + 1;
  }

  require(condition: unknown, example: unknown, violation: string) {
    if (!condition) this.counterexamples.push({ case: example, violation });
  }

  async run<T>(group: string, example: T, verify: (input: T) => Awaitable<void>) {
    this.count(group);
    try {
      await verify(example);
    } catch (error) {
      this.require(false, example, String(error));
    }
  }
}
