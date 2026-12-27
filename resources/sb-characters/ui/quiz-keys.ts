/**
 * Which answer a key press picks in the Sorting Hat's questions: 1 for the first, 2 for the second.
 * A key held down doesn't count, or one long press would answer every question in a row.
 */
export function answerForKey(e: { key: string; repeat?: boolean }, answers: number): number | null {
  if (e.repeat || !/^[1-9]$/.test(e.key)) return null;
  const n = Number(e.key);
  return n <= answers ? n - 1 : null;
}
