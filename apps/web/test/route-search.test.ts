import { describe, expect, it } from "bun:test";
import {
  parseAgendaSearch,
  parseLibrarySearch,
  parsePatientDetailSearch,
} from "../src/lib/route-search";

describe("route search parsers", () => {
  it("falls back safely when patient detail tab is invalid or missing", () => {
    expect(parsePatientDetailSearch({ tab: "consulta" })).toEqual({ tab: "consulta" });
    expect(parsePatientDetailSearch({ tab: "invalida" })).toEqual({ tab: undefined });
    expect(parsePatientDetailSearch(null)).toEqual({});
    expect(parsePatientDetailSearch({ tab: 123 })).toEqual({ tab: undefined });
  });

  it("parses valid agenda search parameters and drops invalid fields", () => {
    expect(parseAgendaSearch({ date: "2026-12-01", status: "scheduled" })).toEqual({
      date: "2026-12-01",
      status: "scheduled",
    });
    expect(parseAgendaSearch({ date: "not-a-date", status: "unknown" })).toEqual({
      date: undefined,
      status: undefined,
    });
    expect(parseAgendaSearch("bad")).toEqual({});
  });
});

describe("library search parser", () => {
  it("keeps a valid section and create intent, drops invalid values", () => {
    expect(parseLibrarySearch({ section: "prompts", new: "document-template" })).toEqual({
      section: "prompts",
      new: "document-template",
    });
    expect(parseLibrarySearch({ section: "overview", new: "x" })).toEqual({
      section: undefined,
      new: undefined,
    });
  });
});
