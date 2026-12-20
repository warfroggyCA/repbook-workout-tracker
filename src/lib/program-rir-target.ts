// Program targets are work-set cues. They never populate performed effort.
export function formatRirTarget(value: string): string | null {
  const match = /^(10|[0-9])(?:\s*[-–]\s*(10|[0-9]))?$/u.exec(value.trim());
  if (!match) return null;
  const [, low, high] = match;
  if (!high) return `RIR ${low}`;
  if (Number(low) >= Number(high)) return null;
  return `RIR ${low}–${high}`;
}
