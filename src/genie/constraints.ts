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

type Interpretation = { question: Question; limits?: Limits | undefined } | { limits: Limits; corrected: boolean };
// Backstop high-consequence omissions, not a general language parser. The server
// still normalizes labels and decides whether an exclusion can be verified.
export function amendment(text: string) {
  return /^(?:actually[, ]+)?(?:(?:raise|lower|change|set|increase|reduce) (?:the |my )?(?:total |order )?budget to |actually[, ]+(?:under|within) )(?:₹|rs\.? ?|inr )?(\d{1,9})(?: rupees)?(?: is fine)?[.!]?$/i.exec(text.trim());
}

export function interpret(message: string, previous: Limits, pending?: Question): Interpretation {
  const text = message.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ')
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
  if (/\b(?:mild|kam (?:teekha|tikha|mirch)|not spicy|no spicy|no spice)\b/.test(text)) limits.max_spice = 2;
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

  if (/^actually[, ]+(?:under|within)/.test(text) && previous.max_price !== undefined) return ask('budget');
  const correction = amendment(text);
  if (/\b(?:raise|lower|change|increase|reduce|set) (?:the |my )?(?:total |order )?budget\b/.test(text) && !correction)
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
  if (correction) limits.max_total = Number(correction[1]);
  // Only a literal, unambiguous total correction replaces a browsing cap.
  // It cannot revise the server's durable cart or the saved profile.
  if (correction && !Number(correction[1])) return ask('limit');
  const merged = combine(correction ? { ...previous, max_total: limits.max_total } : previous, limits);
  return merged ? { limits: merged, corrected: !!correction } : { question: 'change' };
}
