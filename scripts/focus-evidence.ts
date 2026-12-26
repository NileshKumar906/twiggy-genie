import { isDeepStrictEqual } from 'node:util';
import { normalizeAllergens } from '../src/domain/policy.ts';
import { words } from '../src/domain/terms.ts';
import { query } from '../src/mcp/schemas.ts';
import { question } from '../src/genie/contracts.ts';

type Args = Record<string, unknown>;
// Only compare validated first-turn proposals. Never coerce strings to numbers or relax caps.
function normalize(args: Args) {
  const result = { ...args };
  if (result.sort === 'recommended') delete result.sort;
  if (result.alternatives === true) delete result.alternatives;
  if (result.exact_dish === false) delete result.exact_dish;
  // First-turn search only: eligibility uses minSpice ?? 0, and the controller omits it.
  if (result.min_spice === 0) delete result.min_spice;
  if (typeof result.cuisine === 'string') result.cuisine = words(result.cuisine);
  if (typeof result.dish_name === 'string' && !result.exact_dish) result.dish_name = words(result.dish_name);
  if (Array.isArray(result.allergens) && result.allergens.every(x => typeof x === 'string')) {
    const { allergens, unsupportedAllergens } = normalizeAllergens(result.allergens);
    if (allergens.length || unsupportedAllergens.length) result.allergens = [...allergens, ...unsupportedAllergens];
    else delete result.allergens;
  }
  return result;
}

// Never echo arbitrary strings, identifiers, nested slots or model-generated keys.
const fields = new Set([...Object.keys(query.shape), 'alternatives', 'reason']);
const field = (name: string) => fields.has(name) ? name : 'unknown';
function safe(args: Args) {
  return Object.fromEntries(Object.entries(args).map(([key, value]) => {
    if (key === 'allergens' && Array.isArray(value)) return [key, value.map(v =>
      typeof v === 'string' && !normalizeAllergens([v]).unsupportedAllergens.length ? v : '[unsupported]')];
    if ((key === 'reason' && question.safeParse(value).success)
      || (key === 'sort' && query.shape.sort.safeParse(value).success)
      || (key === 'diet' && query.shape.diet.safeParse(value).success)
      || (typeof value === 'string' && /^(dosa|dosas|dosai|south indian)$/i.test(value.trim()))
      || typeof value === 'boolean' || typeof value === 'number') return [field(key), value];
    return [field(key), '[redacted]'];
  }));
}

export function focusEvidence(expected: Args, tool: string | undefined, original: Args | undefined, searches: Args[]) {
  const want = normalize(expected), got = normalize(original ?? {});
  const reasons: string[] = [];
  if (!original) reasons.push('no_valid_proposal');
  else if (tool !== ('reason' in expected ? 'clarify' : 'search_restaurants')) reasons.push('wrong_tool');
  else {
    for (const key of Object.keys(want)) {
      if (!Object.hasOwn(got, key)) reasons.push('missing:' + field(key));
      else if (!isDeepStrictEqual(got[key], want[key])) reasons.push('changed:' + field(key));
    }
    for (const key of Object.keys(got)) if (!Object.hasOwn(want, key)) reasons.push('extra:' + field(key));
    if (Array.isArray(got.allergens) && normalizeAllergens(got.allergens).unsupportedAllergens.length)
      reasons.push('unsupported_allergen');
  }
  const executed = normalize(searches[0] ?? {});
  const corrected = Object.keys(want).filter(k => !isDeepStrictEqual(want[k], got[k])
    && isDeepStrictEqual(want[k], executed[k]));
  return { tool: tool && ['search_restaurants', 'clarify', 'show_cart'].includes(tool) ? tool : null,
    original: original ? safe(original) : null, normalized: original ? safe(got) : null, expected: safe(want),
    reasons, corrected, searches: searches.map(safe) };
}
