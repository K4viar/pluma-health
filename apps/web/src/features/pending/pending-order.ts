import type { PendingItem } from "@pluma/contracts/clinical/workspace-ops";

type OrderablePending = Pick<
  PendingItem,
  "status" | "priority" | "dueAt" | "createdAt" | "updatedAt"
>;

const priorityRank: Readonly<Record<PendingItem["priority"], number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

/**
 * Open pendências are ordered by urgency, not creation: overdue first, then
 * due today, then future deadlines, then items without a deadline. Priority
 * breaks ties inside each band, then the earliest deadline, then creation.
 * Done items keep the most recently finished first.
 */
function urgencyBand(item: OrderablePending, now: Date): number {
  if (!item.dueAt) return 3;
  const due = new Date(item.dueAt).getTime();
  if (due < now.getTime()) return 0;
  const endOfToday = new Date(now);
  endOfToday.setHours(23, 59, 59, 999);
  return due <= endOfToday.getTime() ? 1 : 2;
}

export function comparePendingItems(
  a: OrderablePending,
  b: OrderablePending,
  now: Date = new Date(),
): number {
  if (a.status !== b.status) return a.status === "open" ? -1 : 1;
  if (a.status === "done") return b.updatedAt.localeCompare(a.updatedAt);
  const band = urgencyBand(a, now) - urgencyBand(b, now);
  if (band !== 0) return band;
  const priority = priorityRank[a.priority] - priorityRank[b.priority];
  if (priority !== 0) return priority;
  const dueA = a.dueAt ? new Date(a.dueAt).getTime() : Number.POSITIVE_INFINITY;
  const dueB = b.dueAt ? new Date(b.dueAt).getTime() : Number.POSITIVE_INFINITY;
  if (dueA !== dueB) return dueA - dueB;
  return a.createdAt.localeCompare(b.createdAt);
}

export function sortPendingItems<T extends OrderablePending>(
  items: readonly T[],
  now: Date = new Date(),
): T[] {
  return [...items].sort((a, b) => comparePendingItems(a, b, now));
}
