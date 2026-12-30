import type { AssistantSnapshot } from "@pluma/contracts/ai/assistant";
import { mayApplyAssistantSnapshot } from "./protocol";

type Key = readonly unknown[];
type Detail = { queryKey: Key; exact: true };
interface AssistantCache {
  getQueryState(key: Key): { fetchStatus: string; isInvalidated: boolean } | undefined;
  getQueryData(key: Key): AssistantSnapshot | null | undefined;
  setQueryData(key: Key, data: AssistantSnapshot): unknown;
  cancelQueries(filter: Detail, options: { revert: false }): Promise<void>;
  invalidateQueries(filter: Detail, options: { cancelRefetch: false }): Promise<void>;
}

// A GET started before the commit can finish after SSE. Never publish a receipt over a pending
// read: that read may represent a different device's edit. Re-read once after commit instead.
export async function settleAssistantDetail(
  cache: AssistantCache,
  key: Key,
  currentAccess: () => boolean,
  turn?: { base: AssistantSnapshot | undefined; saved: AssistantSnapshot },
) {
  if (!currentAccess()) return;
  const state = cache.getQueryState(key);
  if (!state) return; // Never recreate a removed private query.
  const exact: Detail = { queryKey: key, exact: true };
  if (state.fetchStatus !== "idle") {
    await cache.cancelQueries(exact, { revert: false });
    if (!currentAccess() || !cache.getQueryState(key)) return;
  } else if (turn && !state.isInvalidated) {
    const existing = cache.getQueryData(key);
    if (existing && mayApplyAssistantSnapshot(existing, turn.base, turn.saved)) {
      cache.setQueryData(key, turn.saved);
      return;
    }
  }
  // Any fetch started in the cancellation gap is already post-commit; don't restart that one.
  await cache.invalidateQueries(exact, { cancelRefetch: false });
}
