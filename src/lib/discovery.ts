import type { Thought } from "./types";

export function weekOf(date: Date) {
  const monday = new Date(date);
  monday.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

// Rank only within a drop. New days always come first, and every topic
// remains available. No note content or account data goes to the editor.
export function rankDrop(
  live: Thought[],
  saved: Thought[],
  preferences: Record<string, number> = {},
  reads: readonly string[] = [],
) {
  const interests = new Map<string, number>();
  for (const item of saved.slice(0, 30)) {
    for (const key of [item.collection, ...item.tags]) {
      if (key) interests.set(key, (interests.get(key) ?? 0) + 1);
    }
  }
  function score(t: Thought) {
    const topic = Object.hasOwn(preferences, t.collection) ? preferences[t.collection] : 0;
    const matches = [t.collection, ...t.tags].reduce((n, k) => n + (interests.get(k) ?? 0), 0);
    const recent = reads.filter((key) => key === t.collection).length;
    return topic * 20 + Math.min(10, matches * 2) + Math.min(4, recent);
  }
  return [...live].sort((a, b) =>
    b.published_at.localeCompare(a.published_at) || score(b) - score(a));
}
