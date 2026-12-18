import { describe, expect, it } from "vitest";
import { rankDrop, weekOf } from "./discovery";
import type { Thought } from "./types";

function item(collection: string, published_at = "2026-12-17T06:00:00Z"): Thought {
  return { id: collection, collection, tags: [], published_at, created_at: published_at,
    title: collection, content: "", preview: "", author: "", source_url: "", source_name: "" };
}

describe("Thought discovery", () => {
  const mind = item("Mind");
  const work = item("Work");
  it("recognizes the same UTC week over a year boundary", () => {
    expect(weekOf(new Date("2027-01-03T23:59:00Z"))).toBe("2026-12-28");
    expect(weekOf(new Date("2027-01-04T00:00:00Z"))).toBe("2027-01-04");
  });
  it("uses saved topics and reading signals without hiding other pieces", () => {
    const live = [work, mind];
    expect(rankDrop(live, [mind])).toEqual([mind, work]);
    expect(rankDrop(live, [], {}, ["Mind"])).toEqual([mind, work]);
    expect(rankDrop(live, [mind], { Mind: -1 })).toEqual([work, mind]);
    expect(live).toEqual([work, mind]);
  });
  it("always puts newer drops ahead of older favorites", () => {
    const old = item("Science", "2026-12-16T06:00:00Z");
    expect(rankDrop([old, work], [], { Science: 1 })).toEqual([work, old]);
  });
});
