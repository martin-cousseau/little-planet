import type { JournalEntry } from './types';

/** Every word has to appear somewhere in the entry. */
export function filterJournal(
  entries: readonly JournalEntry[],
  search: string,
  tag: string | null = null,
): JournalEntry[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    if (tag && !entry.tags.includes(tag)) return false;
    const text = `${entry.title}\n${entry.body}\n${entry.tags.join(' ')}\n${entry.entry_date}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
