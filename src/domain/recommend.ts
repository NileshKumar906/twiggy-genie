import { baseName, words } from './terms.ts';

// A preference for broad meal discovery, never an eligibility or nutrition claim.
// Use the catalogue's dish families, not sizes, prices, restaurant descriptions or IDs.
function mealTier(name: string) {
  if (/\b(brownie|chikki|custard|jamun|rasmalai)\b/.test(name)) return 2;
  if (/\b(chaat|puri|dabeli|vada|upma)\b/.test(name)) return 1;
  return 0;
}

type Choice = { venue: string; names: string[]; relevance?: number };

// Input is already eligible and quality-sorted. Choose only the visible prefix;
// preserve quality ties and the original order of every remaining candidate.
export function recommend<T>(ordered: T[], describe: (item: T) => Choice, mode: 'meal' | 'variety' | 'combination') {
  // Many combinations share a line. Normalize each catalogue name once per request.
  const normalized = new Map<string, string>();
  function normalize(name: string) {
    if (!normalized.has(name)) normalized.set(name, words(baseName(name)));
    return normalized.get(name)!;
  }
  const remaining = ordered.map(item => {
    const { venue, names, relevance = 0 } = describe(item);
    const bases = names.map(normalize).sort();
    return { item, venue, key: bases.join('|'), relevance, tier: mode === 'variety' ? 0 : Math.min(...bases.map(mealTier)) };
  });
  const dishes = new Set<string>(), venues = new Set<string>();
  const selected: T[] = [];
  const hasSavoury = mode === 'combination' && remaining.some(c => c.tier < 2);
  type Candidate = typeof remaining[number];
  const compare = (a: Candidate, b: Candidate) =>
    a.relevance - b.relevance || a.tier - b.tier ||
    Number(dishes.has(a.key)) - Number(dishes.has(b.key)) ||
    Number(venues.has(a.venue)) - Number(venues.has(b.venue));
  // At most five linear scans. Single-dish discovery backfills sparse menus.
  // For unnamed meal combinations, show fewer cards rather than the same pair
  // again or an all-dessert filler when a savoury option exists.
  while (remaining.length && selected.length < 5) {
    let best = -1;
    for (const [index, candidate] of remaining.entries()) {
      if (mode === 'combination' && dishes.has(candidate.key)) continue;
      if (hasSavoury && candidate.tier === 2) continue;
      if (best < 0 || compare(candidate, remaining[best]!) < 0) best = index;
    }
    if (best < 0) break;
    const choice = remaining.splice(best, 1)[0]!;
    selected.push(choice.item);
    dishes.add(choice.key);
    venues.add(choice.venue);
  }
  return mode === 'combination' ? selected : selected.concat(remaining.map(c => c.item));
}
