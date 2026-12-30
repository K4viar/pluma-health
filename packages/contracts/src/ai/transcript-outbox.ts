import type { DeviceTranscriptTurn } from "./device-execution";

type Turn = typeof DeviceTranscriptTurn.Type;
export const deviceTranscriptBatchLimit = 128;
export const deviceTranscriptBatchBytes = 180_000;
const utf8 = new TextEncoder();

/** Interims are replaceable previews; a final or revision is never evicted for a later event. */
export class DeviceTranscriptOutbox {
  private entries: { turn: Turn; size: number }[] = [];
  private bytes = 0;

  offer(turn: Turn): boolean {
    // One delimiter per entry plus both brackets conservatively bounds the encoded array.
    const size = utf8.encode(JSON.stringify(turn)).byteLength + 1;
    if (size + 2 > deviceTranscriptBatchBytes) return turn.kind === "interim";
    if (turn.kind === "interim" && turn.segment) {
      const prior = this.entries.findIndex(
        ({ turn: item }) => item.kind === "interim" && item.segment?.id === turn.segment?.id,
      );
      if (prior >= 0) {
        const old = this.entries[prior]!.turn;
        if (old.kind === "interim" && old.segment && old.segment.revision >= turn.segment.revision)
          return true;
        this.remove(prior);
      }
    }
    while (
      this.entries.length >= deviceTranscriptBatchLimit ||
      this.bytes + size + 2 > deviceTranscriptBatchBytes
    ) {
      const index = this.entries.findIndex(({ turn: item }) => item.kind === "interim");
      if (index < 0) return turn.kind === "interim";
      this.remove(index);
    }
    this.entries.push({ turn, size });
    this.bytes += size;
    return true;
  }

  private remove(index: number) {
    const removed = this.entries.splice(index, 1)[0]!;
    this.bytes -= removed.size;
  }

  drain() {
    const result = this.entries.map(({ turn }) => turn);
    this.entries = [];
    this.bytes = 0;
    return result;
  }
}
