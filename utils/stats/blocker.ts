/**
 * Ad blocker requests counted since the last write. The recorder takes them with each flush and writes them into today's day row.
 * Until the counter unit fills this in, nothing is counted.
 */

/** Returns the blocked requests waiting to be written and resets the count to 0. */
export function takeBlocked(): number {
  return 0;
}
