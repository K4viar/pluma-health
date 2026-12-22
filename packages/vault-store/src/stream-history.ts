import { VaultError } from "./format";
import type { DecodedFact, Projection, ProjectionReducer } from "./format";

export interface PendingStreamConflict {
  readonly status: "pending-review";
  readonly streamId: string;
  readonly commonAncestor: DecodedFact;
  readonly alternatives: readonly DecodedFact[];
}

export type StreamFact = Pick<DecodedFact, "header" | "contentHash">;
type StreamNode<Fact extends StreamFact> = {
  fact: Fact;
  parents: StreamNode<Fact>[];
};

export class StreamHistory<Fact extends StreamFact = DecodedFact> {
  private readonly nodes = new Map<string, StreamNode<Fact>>();
  private readonly tips = new Set<StreamNode<Fact>>();
  private readonly lastByDevice = new Map<string, StreamNode<Fact>>();

  add(fact: Fact) {
    const { streamId, streamSeq, scopeId, deviceId, previousStreamHash, mergeParents } =
      fact.header;
    if (previousStreamHash === undefined) throw new VaultError("integrity");
    const parent = previousStreamHash === null ? undefined : this.nodes.get(previousStreamHash);
    const parents = parent ? [parent] : [];
    if (mergeParents) {
      if (!parent) throw new VaultError("integrity");
      let previousHash = "";
      for (const hash of mergeParents) {
        const node = this.nodes.get(hash);
        if (!node || hash === previousStreamHash || hash <= previousHash)
          throw new VaultError("integrity");
        parents.push(node);
        previousHash = hash;
      }
      if (parents.some((node) => parents.some((other) => hasAncestor(node.parents, other))))
        throw new VaultError("integrity");
    }
    if (
      this.nodes.has(fact.contentHash) ||
      streamSeq !==
        parents.reduce((max, node) => Math.max(max, node.fact.header.streamSeq), 0) + 1 ||
      (!parent && (this.nodes.size || previousStreamHash != null)) ||
      parents.some(
        ({ fact: original }) =>
          original.header.scopeId !== scopeId || original.header.streamId !== streamId,
      )
    )
      throw new VaultError("integrity");
    const previous = this.lastByDevice.get(deviceId);
    if (previous && !hasAncestor(parents, previous)) throw new VaultError("integrity");
    const node: StreamNode<Fact> = { fact, parents };
    this.lastByDevice.set(deviceId, node);
    this.nodes.set(fact.contentHash, node);
    for (const predecessor of parents) this.tips.delete(predecessor);
    this.tips.add(node);
  }

  private shared(): StreamNode<Fact> | undefined {
    let common: StreamNode<Fact> | undefined;
    for (const tip of this.tips) {
      if (!common) {
        common = tip;
        continue;
      }
      let other = tip;
      while (common !== other) {
        if (common.fact.header.streamSeq >= other.fact.header.streamSeq)
          common = common.parents[0]!;
        else other = other.parents[0]!;
      }
    }
    return common;
  }

  get head() {
    return this.shared()?.fact;
  }

  get hasConflict() {
    return this.tips.size >= 2;
  }

  conflict(this: StreamHistory): PendingStreamConflict | null {
    if (this.tips.size < 2) return null;
    const commonAncestor = this.shared()!.fact;
    return {
      status: "pending-review",
      streamId: commonAncestor.header.streamId,
      commonAncestor,
      alternatives: [...this.tips]
        .map(({ fact }) => fact)
        .toSorted((a, b) => (a.contentHash < b.contentHash ? -1 : 1)),
    };
  }

  projections(this: StreamHistory, reducer: ProjectionReducer): Map<string, Projection> {
    const projections = new Map<string, Projection>();
    for (const node of this.nodes.values()) {
      const parent = node.parents[0];
      const previous = parent ? projections.get(parent.fact.contentHash)! : null;
      projections.set(node.fact.contentHash, reducer.reduce(previous, node.fact));
    }
    return projections;
  }

  project(
    this: StreamHistory,
    reducer: ProjectionReducer,
    priorHash: string | null = null,
  ): { current: Projection | null; previous: Projection | null } {
    const head = this.head;
    let current: Projection | null = null;
    let previous: Projection | null = null;
    // add() enforces seq = 1 + max(parent seq). If the head's path spans every
    // node, insertion order is that path. No sibling needs an older projection.
    if (head && head.header.streamSeq === this.nodes.size) {
      for (const { fact } of this.nodes.values()) {
        current = reducer.reduce(current, fact);
        if (fact.contentHash === priorHash) previous = current;
      }
    } else if (head) {
      const projections = this.projections(reducer);
      current = projections.get(head.contentHash)!;
      if (priorHash !== null) previous = projections.get(priorHash) ?? null;
    }
    if (priorHash !== null && !previous) throw new VaultError("projection");
    return { current, previous };
  }
}

function hasAncestor<Fact extends StreamFact>(
  parents: readonly StreamNode<Fact>[],
  target: StreamNode<Fact>,
) {
  if (parents[0] === target) return true;
  const pending = [...parents];
  const seen = new Set<StreamNode<Fact>>();
  const minimum = target.fact.header.streamSeq;
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node) || node.fact.header.streamSeq < minimum) continue;
    if (node === target) return true;
    seen.add(node);
    pending.push(...node.parents);
  }
  return false;
}
