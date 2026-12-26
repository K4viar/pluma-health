import { describe, expect, test } from "bun:test";
import { sortPendingItems } from "../src/features/pending/pending-order";

const now = new Date("2026-12-25T12:00:00-03:00");

function item(
  id: string,
  patch: Partial<{
    status: "open" | "done";
    priority: "low" | "medium" | "high";
    dueAt: string | null;
    createdAt: string;
    updatedAt: string;
  }> = {},
) {
  return {
    id,
    status: "open" as const,
    priority: "medium" as const,
    dueAt: null,
    createdAt: "2026-12-20T09:00:00-03:00",
    updatedAt: "2026-12-20T09:00:00-03:00",
    ...patch,
  };
}

describe("sortPendingItems", () => {
  test("overdue high priority comes before a low item without deadline created earlier", () => {
    const sorted = sortPendingItems(
      [
        item("sem-prazo-baixa", {
          priority: "low",
          createdAt: "2026-12-01T09:00:00-03:00",
        }),
        item("vencida-alta", {
          priority: "high",
          dueAt: "2026-12-22T09:00:00-03:00",
          createdAt: "2026-12-24T09:00:00-03:00",
        }),
      ],
      now,
    );
    expect(sorted.map(({ id }) => id)).toEqual(["vencida-alta", "sem-prazo-baixa"]);
  });

  test("bands order overdue, due today, future, then no deadline", () => {
    const sorted = sortPendingItems(
      [
        item("sem-prazo"),
        item("futura", { dueAt: "2026-12-28T09:00:00-03:00" }),
        item("hoje", { dueAt: "2026-12-25T18:00:00-03:00" }),
        item("vencida", { dueAt: "2026-12-25T08:00:00-03:00" }),
      ],
      now,
    );
    expect(sorted.map(({ id }) => id)).toEqual(["vencida", "hoje", "futura", "sem-prazo"]);
  });

  test("priority breaks ties inside a band before the deadline", () => {
    const sorted = sortPendingItems(
      [
        item("baixa-cedo", { priority: "low", dueAt: "2026-12-26T08:00:00-03:00" }),
        item("alta-tarde", { priority: "high", dueAt: "2026-12-27T08:00:00-03:00" }),
        item("media", { priority: "medium", dueAt: "2026-12-26T09:00:00-03:00" }),
      ],
      now,
    );
    expect(sorted.map(({ id }) => id)).toEqual(["alta-tarde", "media", "baixa-cedo"]);
  });

  test("same band and priority order by earliest deadline, then creation", () => {
    const sorted = sortPendingItems(
      [
        item("depois", { dueAt: "2026-12-27T08:00:00-03:00" }),
        item("antes", { dueAt: "2026-12-26T08:00:00-03:00" }),
        item("sem-prazo-nova", { createdAt: "2026-12-24T09:00:00-03:00" }),
        item("sem-prazo-velha", { createdAt: "2026-12-10T09:00:00-03:00" }),
      ],
      now,
    );
    expect(sorted.map(({ id }) => id)).toEqual([
      "antes",
      "depois",
      "sem-prazo-velha",
      "sem-prazo-nova",
    ]);
  });

  test("done items come after open ones, most recently finished first", () => {
    const sorted = sortPendingItems(
      [
        item("feita-antiga", { status: "done", updatedAt: "2026-12-20T09:00:00-03:00" }),
        item("aberta"),
        item("feita-recente", { status: "done", updatedAt: "2026-12-25T09:00:00-03:00" }),
      ],
      now,
    );
    expect(sorted.map(({ id }) => id)).toEqual(["aberta", "feita-recente", "feita-antiga"]);
  });

  test("does not mutate the input list", () => {
    const input = [
      item("b", { dueAt: "2026-12-28T09:00:00-03:00" }),
      item("a", { dueAt: "2026-12-22T09:00:00-03:00" }),
    ];
    sortPendingItems(input, now);
    expect(input.map(({ id }) => id)).toEqual(["b", "a"]);
  });
});
