import { words } from '../domain/terms.ts';
import { constraints } from '../mcp/schemas.ts';
import type { Limits } from './mcp.ts';
import type { Question } from './contracts.ts';

export function combine(previous: Limits, next: Limits): Limits | undefined {
  const kept = { ...previous };
  if (next.diet && previous.diet && previous.diet !== next.diet) return;
  if (next.diet) kept.diet = next.diet;
  if (next.allergens?.length) kept.allergens = [...new Set([...(previous.allergens ?? []), ...next.allergens])];
  for (const key of ['max_price', 'max_total', 'max_eta_minutes', 'max_spice', 'min_spice'] as const) {
    const value = next[key];
    if (value === undefined) continue;
    const prior = previous[key] ?? value;
    kept[key] = key === 'min_spice' ? Math.max(value, prior) : Math.min(value, prior);
  }
  if ((kept.min_spice ?? 0) > (kept.max_spice ?? 5)) return;
  return constraints.safeParse(kept).data;
}

type BudgetKey = 'max_price' | 'max_total';
export type Interpretation = { question: Question; limits?: Limits | undefined } |
  { limits: Limits; correction?: BudgetKey | undefined };

// Only a complete user instruction can loosen a limit. Accept independent preference
// clauses, not unparsed tails (negation, alternatives, other amounts or units).
function amendment(text: string, previous: Limits, bag: Limits): { key: BudgetKey; value: number } | Question | undefined {
  const clauses = text.trim().replace(/[.!]$/, '').replace(/^(?:please|bhai),? /, '')
    .replace(/^(actually|ab),? /, '$1 ').split(/, (?:and |aur )?| (?:and|aur) /);
  const instruction = clauses.shift()!;
  const explicit = /^(?:actually )?(?:raise|lower|change|set|increase|reduce|decrease) (?:the |my )?(?:(total|order|per[- ]item) )?budget to (.+)$/.exec(instruction);
  const refine = /^(?:actually (?:make it )?|make it |ab )(?:under|within|below|up to|at most) (.+)$/.exec(instruction);
  const hindi = /^(?:(?:ab|actually) )?(?:budget (.+?) (?:kar do|karo|rakho)|(.+?) ke andar (?:kar do|rakho))$/.exec(instruction);
  const amount = explicit?.[2] ?? refine?.[1] ?? hindi?.[1] ?? hindi?.[2];
  if (!amount) return;
  const match = /^(?:₹|rs\.?|inr)?\s*(\d{1,9})(?: rupees?| rs\.?)?(?: (each|per item|total|in total|overall))?(?: is fine)?(?: please)?$/.exec(amount);
  if (!match || !Number(match[1])) return 'limit';
  for (const clause of clauses) {
    if (/^(?:keep (?:it )?|make it )?(?:mild|not spicy|veg|vegetarian|jain|no spice)$/.test(clause)) continue;
    if (/^(?:kam (?:teekha|tikha|mirch)|mirch kam)(?: rakho)?$/.test(clause)) continue;
    if (/^(?:avoid|without|no|exclude|bina) (?:peanuts?|tree nuts?|nuts?|gluten|eggs?|dairy|milk|soy|shellfish)$/.test(clause)) continue;
    return 'limit';
  }
  const prefix = explicit?.[1];
  const suffix = match[2];
  const item = suffix === 'each' || suffix === 'per item';
  if (prefix && suffix && prefix.startsWith('per') !== item) return 'budget';
  if (!prefix && !suffix && (previous.max_price !== undefined || bag.max_price !== undefined)) return 'budget';
  const key = item || prefix?.startsWith('per') ? 'max_price' : 'max_total';
  const value = Number(match[1]);
  for (const old of [previous[key], bag[key]]) {
    if (old && ((/\b(?:lower|reduce|decrease)\b/.test(instruction) && value > old) ||
      (/\b(?:raise|increase)\b/.test(instruction) && value < old))) return 'limit';
  }
  return { key, value };
}

export function interpret(message: string, previous: Limits, pending?: Question, bag: Limits = {}): Interpretation {
  const text = message.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ')
    // Consume negated heat adjectives before the generic "<ingredient> nahi" rule.
    .replace(/\b(?:(?:zyada|zyaada|jyada|bahut) )?(?:spicy|teekha|tikha) nahin?\b/g, 'mild')
    .replace(/\b(?:moongfali|mungfali)\b/g, 'peanut').replace(/\bnon[- ]veg(?:etarian)?\b/g, 'nonveg');
  const ambiguousDiet = /\b(?:not|isn't|aren't|don't need|don't want) (?:a |strictly )?(?:veg(?:etarian)?|nonveg|jain)\b/.test(text)
    || /\bno (?:veg(?:etarian)?|jain)\b/.test(text)
    || /\b(?:veg(?:etarian)?|jain|nonveg) (?:nahi|nahin)\b|\b(?:vegan|pescatarian)\b/.test(text)
    || /\b(?:veg(?:etarian)?|jain)\b.*\b(?:or|but|and)\b.*\bnonveg\b|\bnonveg\b.*\b(?:or|but|and)\b.*\b(?:veg(?:etarian)?|jain)\b/.test(text);
  if (/\b(?:not allergic|no longer allergic|ignore (?:my )?allergies|not without|don't exclude)\b/.test(text))
    return { question: 'allergy' };
  if (/\b(?:don't want|do not want|not the) (?:the )?.+ one\b/.test(text)) return { question: 'selection' };
  if (/\b(?:don't|do not|never) add\b.*\b(?:instead add|but add)\b/.test(text))
    return { question: 'intent' };

  const limits: Limits = {};
  if (/\bjain\b/.test(text)) limits.diet = 'jain';
  else if (/\b(?:veg(?:etarian)?|no nonveg)\b/.test(text)) limits.diet = 'veg';
  if (ambiguousDiet) delete limits.diet;
  if (/\b(?:mild|kam (?:teekha|tikha|mirch)|mirch kam|not spicy|no spicy|no spice)\b/.test(text)) limits.max_spice = 2;
  if (/\b(?:no spice|zero spice)\b/.test(text)) limits.max_spice = 0;

  const labels: string[] = [];
  const exclusions = text.replace(/\bno nonveg\b/g, 'veg').replace(/\bno (?:substitut\w*|alternatives?|change|need|limit|budget|order|purchase|buying|thanks|more|allergies|spice)\b/g, '')
    .replace(/\bno (?:idea|clue|preference|problem|worries)\b/g, '')
    .replace(/\bwithout (?:changing|ordering|adding|buying)\b/g, '');
  for (const match of exclusions.matchAll(/\b(?:no|without|exclude|allergic to|allergy to|avoid|bina|don't want|do not want) (tree[ _-]nuts?|shell fish|[a-z_]+)((?:(?:, ?(?:and |or )?| (?:or|and|aur) )(?!(?:no|without|exclude|avoid|bina|allergic|allergy)\b)(?:tree[ _-]nuts?|shell fish|[a-z_]+))*)/g)) {
    for (const label of (match[1]! + match[2]!).split(/, ?(?:and |or )?| (?:or|and|aur) /)) {
      if (/^(?:under|within|veg|vegetarian|mild|kam|spicy|max|budget|show|just|no|please|only|bina)$/.test(label)) break;
      if (/^(?:i|we|i'm|around|about|but|can|could|give|find|surprise|want|suggest|recommend|then|my|mujhe|aur|make|with)$/.test(label)) break;
      if (!/^allerg/.test(match[0]) && /^(?:dosa|idli|biryani|pizza|burger|rice|dessert|pasta|something|anything)s?$/.test(label)) continue;
      labels.push(label);
    }
  }
  for (const match of text.matchAll(/\b(tree nuts?|[a-z_]+)(?:[ -]free| allergy\b| nahi\b| mat daal\w*\b| ke bina\b)/g)) {
    if (!/^(?:dosa|idli|pizza|biryani|veg|vegetarian|jain|food|an|a|my|have|with|severe|to|no)$/.test(match[1]!)) labels.push(match[1]!);
  }
  if (pending === 'allergy' && !labels.length) {
    const answer = text.replace(/[.!]$/, '').split(/, ?| (?:and|or|aur) /);
    if (answer.every(s => /^(?:peanuts?|tree nuts?|nuts?|gluten|eggs?|dairy|milk|soy|shellfish)$/.test(s)))
      labels.push(...answer);
  }
  if (/\b(?:without|no|avoid|exclude|bina|don't want) (?:onions?|garlic|cilantro|coriander)\b/.test(text) && !/allerg/.test(text))
    return { question: 'exclusion', limits: combine(previous, { ...limits, allergens: labels.filter(l => !/^(?:onions?|garlic|cilantro|coriander)$/.test(l)) }) };
  if (labels.length) limits.allergens = labels;
  // A budget or diet clarification must not forget an independent named allergy.
  const ask = (question: Question): Interpretation => ({ question, limits: combine(previous, limits) });
  if ((pending === 'allergy' || /\ballerg(?:y|ies|ic)\b/.test(exclusions)) && !labels.length)
    return ask('allergy');
  if (ambiguousDiet) return ask('exclusion');
  if (/\b(?:permanently|always|ignore my profile|save (?:this|my)|update my profile)\b/.test(text)) return ask('profile');
  if (limits.max_spice !== undefined && /\b(?:very spicy|extra spicy|extra teekha)\b/.test(text))
    return ask('change');

  const correction = amendment(text, previous, bag);
  if (typeof correction === 'string') return ask(correction);
  if (correction) {
    const { key, value } = correction;
    const merged = combine({ ...previous, [key]: value }, limits);
    return merged ? { limits: merged, correction: key } : ask('change');
  }
  if (/\b(?:raise|lower|change|increase|reduce|decrease|set) (?:the |my )?(?:total |order |per[- ]item )?budget\b/.test(text))
    return ask('limit');
  if (/\b(?:per person|per head|not under|not below|at least ₹)/.test(text)) return ask('budget');
  for (const m of text.matchAll(/\b(?:under|within|at most|up to|max(?:imum)?|below|budget(?: of)?)\s*(?:₹|rs\.?|inr)?\s*(\d{1,9})\b(?![.,]\d)\s*(minutes?|mins?|(?:rupees? |rs\.? )?(?:each|per item)|hours?|km)?/g)) {
    const value = Number(m[1]);
    if (m[2]?.startsWith('min')) limits.max_eta_minutes = Math.min(value, limits.max_eta_minutes ?? value);
    else if (m[2] && /(?:each|per item)$/.test(m[2])) limits.max_price = Math.min(value, limits.max_price ?? value);
    else if (!m[2]) limits.max_total = Math.min(value, limits.max_total ?? value);
  }
  for (const m of text.matchAll(/(?:₹\s*)?(\d{1,9})\s*(?:ke andar|ka budget|cart cap|total cap|max\b|maximum (?:in total|total|overall|for (?:the )?(?:order|cart))\b)/g))
    limits.max_total = Math.min(Number(m[1]), limits.max_total ?? Infinity);
  const merged = combine(previous, limits);
  return merged ? { limits: merged } : { question: 'change' };
}

// Words that name no cuisine or dish: fillers, dayparts, diets and limits, English and Hinglish.
// An unlisted word is assumed to matter, so gaps here cost a labelled alternative, not a user's request.
export const generic = new Set((
  'a about actually all also am an and any anything are around as at be been before bit both bring but by can could '
  + 'craving day deliver delivered delivery did do does eat eating else evening every family feel feeling few filling '
  + 'find folks food for friend friends from fully get getting give go going good great guest guests had has have '
  + 'having hello help hey hi hungry i idea ideas if im in is it its just kind kindly kinda let light like list '
  + 'little ll look looking lot love m maybe me meal meals mine morning much my myself nearby need new nice night no '
  + 'not now of ok okay on one ones only open option options or order ordering our out parents party people person '
  + 'place places please pls possible prefer probably proper re ready really recommend recommendation '
  + 'recommendations right s see serve serving should show so some someone something soon sort starving still stuff '
  + 'suggest suggestion suggestions surprise t take tasty tell than thank thanks that the their them then there these '
  + 'they thing things think this those time to today together tonight too try us ve very wanna want wants was way we '
  + 'well were what whats when where which while who will wish with would yes yummy you your fancy looks mood sound sounds thinking '
  + 'two three four five six couple breakfast lunch dinner supper brunch jain veg vegetarian eggetarian nonveg pure strictly '
  + 'aaj abhi accha achha bhai chahiye chaiye de dedo dikha dikhao do dopahar hai hain ho hum hume humein ka karo ke '
  + 'khaana khana khane ki ko kuch kya liye mann mein milega mujhe raat subah shaam batao yaar '
  + 'mild spicy teekha tikha kam mirch under within below max maximum budget total rupees rs inr each per item '
  + 'minutes mins min without avoid don dont '
  + 'cheap cheaper cheapest affordable sasta fast faster fastest quick quickly jaldi best popular top rated'
).split(' '));
const plain = (word: string) => generic.has(word) || /^\d+$/.test(word);
const ranking = /\b(?:cheap\w*|affordable|sasta|fast\w*|quick\w*|jaldi|best|popular|top|price|eta|rat(?:ed|ing))\b/i;

type Slot = { dish_name?: string | undefined; exact_dish?: boolean | undefined; quantity: number };
type Named = { cuisine?: string | undefined; dish_name?: string | undefined; exact_dish?: boolean | undefined;
  meal?: Slot[] | undefined; sort?: string | undefined; min_rating?: number | undefined };

// words() folds catalogue plurals only; a user may also say pizzas or sandwiches.
const forms = (word: string) => [word, word + 's', word + 'es', word.replace(/s$/, ''), word.replace(/es$/, '')];

// The user's own words that might name food, in order. Excluded ingredients are limits, not requests.
export function content(message: string, limits: Limits) {
  const excluded = new Set((limits.allergens ?? []).flatMap(label => words(label).split(' ')
    .flatMap(word => [word, word.replace(/s$/, ''), word + 's'])));
  return words(message).split(' ').filter(word => word && !plain(word) && !excluded.has(word));
}
export const meaningful = (name: string) => words(name).split(' ').filter(word => !plain(word)).join(' ');

// Which model-proposed names can be traced to this message or the previous query?
export function grounding(message: string, limits: Limits, prior?: Named) {
  const named = new Set(content(message, limits));
  const names = [prior?.dish_name, ...(prior?.meal ?? []).map(slot => slot.dish_name)]
    .flatMap(name => name ? [words(name)] : []);
  // words() keeps Latin text only. Another script is unread, not empty: the model may have translated a dish.
  const unread = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(message);
  return { broad: !named.size && !unread, supports(kind: 'cuisine' | 'dish', value: string) {
    const key = words(value);
    return (kind === 'cuisine' ? !!prior?.cuisine && words(prior.cuisine) === key : names.includes(key))
      || key.split(' ').some(word => !plain(word) && forms(word).some(form => named.has(form)));
  } };
}

// Treat names the user never said as guesses. Restrictions, limits, quantities and venues are never touched:
// they pass through combine() and the server unchanged.
export function ground<T extends Named>(query: T, message: string, limits: Limits, prior?: Named) {
  const { broad, supports } = grounding(message, limits, prior);
  type Test = (kind: 'cuisine' | 'dish', value: string) => boolean;
  function strip(from: T, unwanted: Test) {
    const next = { ...from };
    const dropped: string[] = [];
    if (next.cuisine && unwanted('cuisine', next.cuisine)) {
      delete next.cuisine;
      dropped.push('cuisine');
    }
    if (next.dish_name && unwanted('dish', next.dish_name)) {
      delete next.dish_name;
      delete next.exact_dish;
      dropped.push('dish_name');
    }
    if (next.meal?.some(slot => slot.dish_name && unwanted('dish', slot.dish_name))) {
      next.meal = next.meal.map(slot => slot.dish_name && unwanted('dish', slot.dish_name)
        ? { quantity: slot.quantity } : slot);
      dropped.push('meal');
      // Slots that existed only to hold guessed names are not a requested combination.
      if (next.meal.every(slot => !slot.dish_name && slot.quantity === 1)) delete next.meal;
    }
    return { next, dropped };
  }
  const empty = (value: string) => words(value).split(' ').every(plain);
  const { next, dropped } = strip(query, (kind, value) => (broad || empty(value)) && !supports(kind, value));
  if (broad && !prior && !ranking.test(message)) for (const key of ['sort', 'min_rating'] as const) {
    if (next[key] === undefined) continue;
    if (next[key] !== 'recommended') dropped.push(key);
    delete next[key];
  }
  // One dish, once, is an ordinary dish search: same eligibility, better ranking, real alternatives.
  const only = next.meal?.length === 1 ? next.meal[0] : undefined;
  if (only?.quantity === 1) {
    delete next.meal;
    if (only.dish_name) next.dish_name = only.dish_name;
    if (only.exact_dish) next.exact_dish = true;
  }
  const loose = strip(next, (kind, value) => !supports(kind, value));
  const kept = loose.next;
  // Still a direct match only if every requested dish survives and just the cuisine was a guess.
  const anchored = loose.dropped.join() === 'cuisine' && !!(kept.dish_name || kept.meal?.some(slot => slot.dish_name));
  return { query: next, dropped, ...(loose.dropped.length ? { loose: { query: kept, dropped: loose.dropped, anchored } } : {}) };
}
