// Carries the found links to the review screen. Never through route params: 500 links overflow a route and leak
// into history. One-time: the screen takes the list and it is gone. Plain node can import this file.
import type { FoundLink } from './linkBatch.ts';

let nextId = 1;
const held = new Map<string, FoundLink[]>();

/** Keeps the list under a new id and returns the id. Only the latest few are kept, so a forgotten one can't pile up. */
export function putLinkBatch(links: FoundLink[]): string {
  const id = String(nextId++);
  held.set(id, links);
  while (held.size > 4) held.delete(held.keys().next().value as string);
  return id;
}

/** The list for `id`, or null when it was already taken or never existed. */
export function takeLinkBatch(id: string): FoundLink[] | null {
  const got = held.get(id) ?? null;
  held.delete(id);
  return got;
}
