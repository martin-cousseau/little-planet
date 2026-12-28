/** "82.5", without trailing zeros. */
export function formatWeight(weightKg: number): string {
  return String(Math.round(weightKg * 100) / 100);
}

/** "80 kg × 8", or "12 reps" for a bodyweight set. */
export function formatSet({ weightKg, reps }: { weightKg: number; reps: number }): string {
  if (weightKg > 0) return `${formatWeight(weightKg)} kg × ${reps}`;
  return `${reps} ${reps === 1 ? 'rep' : 'reps'}`;
}

/** "1,240 kg" */
export function formatVolume(kg: number): string {
  return `${Math.round(kg).toLocaleString('en-US')} kg`;
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** "Mon, Dec 28", with the year once it is not this one. */
export function formatDay(iso: string, now = new Date()): string {
  const date = new Date(iso);
  return date.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}
