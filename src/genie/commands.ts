import { words } from '../domain/terms.ts';
import { clarify, type Answer, type Conversation, type Option } from './contracts.ts';
import type { Cart } from './mcp.ts';

// Reads a whole user message as one bag instruction, or not at all. This is a closed vocabulary rather than a list
// of phrases: any word order works, but every word must be understood. One unknown word ("don't", "if", "cheese")
// means the message is not an edit, so an instruction is never carried out in part or by guesswork.
export type Line = { dish_id: string; quantity: number };
export type Shopping = ({ action: 'add'; also?: Line | undefined; owned?: boolean } & Line)
  | ({ action: 'set'; spoken: true } & Line)
  | { action: 'remove'; dish_id: string; spoken: true }
  | { action: 'meal'; index: number }
  | { action: 'clear' };
export type Reading = Shopping | { ask: Answer } | undefined;

const yes = /\b(?:yes|yeah|yep|sure|ok|okay|haan|han)\b/;
const noCheckout = 'Chat can’t place, pay for or cancel an order, so nothing changed. '
  + 'Choose Review order in your bag to approve it, or open Orders to track or cancel.';
const list = (text: string) => text.split(' ');
const table = (rows: Record<string, string>) =>
  new Map(Object.entries(rows).flatMap(([kind, text]) => list(text).map(word => [word, kind] as const)));
const numbers = new Map([['zero', 0], ...['one ek', 'two couple', 'three teen', 'four char chaar', 'five paanch panch',
  'six chhe', 'seven saat', 'eight aath', 'nine nau', 'ten das'].flatMap((row, i) => list(row).map(word => [word, i + 1] as const))] as const);
const ordinals = new Map(['first 1st pehla pehli pehle', 'second 2nd dusra dusri dusre doosra doosri doosre',
  'third 3rd teesra teesri teesre tisra tisri', 'fourth 4th chautha', 'fifth 5th'].flatMap((row, i) =>
  list(row).map(word => [word, i + 1] as const)));
const vocabulary = table({
  add: 'add include put', want: 'want need take get give pick choose select grab chahiye chaiye chahie',
  buy: 'buy', remove: 'remove delete drop', set: 'make change set update', clear: 'clear',
  this: 'it this that ye yeh is isko ise iska iske iski wo woh us usko use uska uske uski wahi', these: 'those these them inko inhe unko',
  both: 'both dono', all: 'all everything sab sabhi', more: 'more',
  noun: 'wala wali wale waala waali waale item items dish dishes ones meal combination',
  unit: 'plate plates piece pieces pcs portion portions serving servings unit units', mark: 'option options number numbers',
  definite: 'the my', not: 'not dont never nahi nahin mat', bag: 'cart bag basket', and: 'and aur plus', to: 'to',
  checkout: 'checkout place confirm pay payment approve track',
  skip: 'a an of in into from for on i me we us our mujhe humein hume meri mere mera se ko ka ki ke mein mai please pls plz kindly '
    + 'thanks thank bhai yaar zara ok okay yes yeah yep sure haan han ji actually just also bhi too then now abhi would will can '
    + 'could may you quantity qty displayed hey hi genie kuch',
});

// Set phrases whose meaning is not the sum of their words. Applied before words are looked up.
const idioms: [RegExp, string][] = [
  [/\b(i|we)'ll\b/g, '$1 will'], [/\b(i|we)'d\b/g, '$1 would'], [/\bgimme\b/g, 'give me'],
  [/\b(?:do not|don't)\b/g, 'not'], [/\btheek hai\b/g, 'ok'], [/\bas well\b/g, 'also'], [/\bcheck out\b/g, 'checkout'], [/\bplace(?: (?:my|the|an))? order\b/g, 'checkout'],
  [/\b(to|from|in|into) (?:my|the) order\b/g, '$1 my bag'],
  [/\border (?:kar (?:do|dena|dijiye|lo)|kardo|karo)\b/g, 'buy'], [/\bcancel (?:my |the )?order\b/g, 'checkout'],
  [/\btrack (?:my |the )?order\b/g, 'checkout'], [/\border\b/g, 'buy'],
  [/\btake (.+?) (?:off|out|away)\b/g, 'remove $1'], [/\b(?:take (?:off|out|away)|get rid of|throw out)\b/g, 'remove'],
  [/\blet (?:me|us) (?:have|get)\b/g, 'want'], [/\bgo (?:with|for)\b/g, 'want'],
  [/\b(?:i|we) would like\b/g, 'want'], [/\b(?:can|could|may) (?:i|we) have\b|\b(?:i|we) will have\b/g, 'want'], [/\b(?:throw|chuck|toss) in\b/g, 'add'],
  [/\b(?:reduce|increase|lower|raise) (?=.+ to )/g, 'set '],
  [/\b(?:khali|clear) (?:kar (?:do|dena|dijiye|lo)|kardo|karo)\b/g, 'clear'],
  [/\bempty (?=(?:out )?(?:(?:my|the) )?(?:cart|bag|basket)\b)/g, 'clear '],
  [/\bsab kuch\b/g, 'everything'], [/\bsabse sast[aie]\b/g, 'cheapest'], [/\bsabse (?:jaldi|tez)\b/g, 'fastest'],
  [/\b(?:hata|nikal|nikaal|delete|remove) (?:kar )?(?:do|dena|dijiye|lo|karo)\b/g, 'remove'], [/\b(?:hatao|hatado|nikalo|nikaalo)\b/g, 'remove'],
  [/\b(?:add|daal|dal|rakh) (?:kar )?(?:do|dena|dijiye|lo|karo)\b/g, 'hindi add'], [/\b(?:daalo|dalo|rakho)\b/g, 'hindi add'],
  [/\b(?:de|la) (?:do|dena|dijiye)\b|\b(?:dedo|dena)\b/g, 'hindi want'], [/\ble (?:lo|lunga|lungi|lenge)\b|\b(?:lelo|lena)\b/g, 'hindi want'],
  [/\b(?:kar|bana) (?:do|dena|dijiye|lo)\b|\b(?:kardo|karo)\b/g, 'hindi doit'],
  [/\b(?:ek aur|one more|another(?: one)?)\b/g, '1 more'],
];

type Token = { kind: string; word: string; n?: number };
type Item = { quantity?: number; leads?: boolean; at?: number; pick?: 'cheapest' | 'fastest'; name: string[]; id?: string; more?: boolean;
  this?: boolean; unit?: boolean; these?: boolean; last?: boolean; noun?: boolean };
type Dish = { dish_id: string; name: string };

const label = (name: string | null) => name ?? 'Dish';
// Different dishes can share a name, so the price tells those apart.
const numbered = (rows: { name: string; price: number }[]) => rows.map(({ name, price }, i) => i + 1 + '. ' + name
  + (rows.filter(r => r.name === name).length > 1 ? ' (₹' + price + ')' : '')).join(', ');
const optionName = (o: Option) => o.type === 'dish' ? o.dish.name : o.meal.items.map(i => label(i.name)).join(' + ');
const covers = (name: string, wanted: string[]) => {
  const have = words(name).split(' ');
  return wanted.every(word => have.includes(word) || have.includes(word.replace(/s$/, '')) || have.includes(word.replace(/es$/, '')));
};

// Only these characters are understood. Any other script, sign or symbol may carry meaning, such as "मत" (don't).
const readable = /^[a-z0-9\s.,!?;:'"“”&+#()/…–—−-]*$/;
// "-2", "1.5" and "1/2" are not quantities. A dash is harmless only inside a word.
const unsafeNumber = (text: string) => /[-–—−]/.test(text.replace(/(?<=[a-z])-(?=[a-z])/g, ' ')) || /\.\d|\d\s*\/\s*\d/.test(text);

// "Can you add it?" asks me to act. "Can I remove it?" and "would I need to" only ask. Any auxiliary left over after
// the request forms are taken out makes the message a question or a supposition, with or without a question mark.
function hypothetical(text: string, adding: boolean) {
  const rest = text
    .replace(/\b(?:can|could) you\b|\b(?:will|would) you\b(?! (?:(?:please|also|just|now) )*(?:need|want|take|pick|choose|select|get(?! me| us))\b)/g, ' ask ')
    .replace(adding ? /\b(?:can|could|may) (?:i|we) (?:(?:please|also|just) )*(?:have|get)\b(?! rid)/g : /$^/, ' ask ')
    .replace(/\b(?:i|we)(?:'ll|'d| will| would) (?:(?:please|also|just|now) )*(?:have|take|get|like)\b/g, ' ask ');
  return /\b(?:can|could|will|would|may|do (?:i|we|you)|is (?:the|it|this|that|my))\b|'(?:ll|d)\b/.test(rest)
    || (rest === text && text.includes('?') && !/\b(?:please|pls|plz)\b/.test(text));
}

export function read(message: string, state: Conversation, cart: Cart | null): Reading {
  const text = message.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim();
  if (!readable.test(text)) return;
  const reading = parse(message, state, cart);
  if (!reading || 'ask' in reading) return reading;
  if (unsafeNumber(text)) return { ask: { ...clarify('quantity'), message: 'Nothing changed. Please give a whole number of plates, from 1 to 99.' } };
  if (hypothetical(text, reading.action === 'add' || reading.action === 'meal'))
    return { ask: { ...clarify('intent'), message: 'Nothing changed. That sounded like a question. If you want me to do it, say it as an instruction, '
      + 'for example ' + (reading.action === 'clear' ? '“clear my bag”.' : reading.action === 'remove' ? '“remove the first item”.' : '“add the first one”.') } };
  return reading;
}

function parse(message: string, state: Conversation, cart: Cart | null): Reading {
  let text = ' ' + message.toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ').trim() + ' ';
  const asking = /\?\s*$/.test(message);
  for (const [pattern, replacement] of idioms) text = text.replace(pattern, replacement);
  text = text.replace(/#\s*(\d)/g, ' number $1').replace(/\b(\d{1,2})\s*x\b|\bx\s*(\d{1,2})\b/g, ' $1$2 ');
  // "For two" counts people, not plates.
  if (/\bfor (?:\d|two|three|four|five|six|do\b|teen|char)/.test(text)) return;
  const hindi = /\bhindi\b|\b(?:wal[aie]|waal[aie]|chahiye|chaiye|isko|iske|bhai|aur|pehl[aie])\b/.test(text);
  const { options } = state;
  const lines = cart?.items ?? [];
  const known = new Set([...options.map(optionName), ...lines.map(i => label(i.name))].flatMap(name => words(name).split(' ')));
  const dish = (word: string) => [word, word.replace(/s$/, ''), word.replace(/es$/, '')].some(w => known.has(w));

  const tokens: Token[] = [];
  const raw = text.replace(/\bhindi\b/g, ' ').split(/[,;&+]/).map(words).filter(Boolean).join(' and ').split(' ');
  for (const [i, word] of raw.entries()) {
    const at = ordinals.get(word), n = numbers.get(word) ?? (/^\d{1,2}$/.test(word) ? Number(word) : undefined);
    if (at) tokens.push({ kind: 'at', word, n: at });
    else if (word === 'last') tokens.push({ kind: 'last', word });
    else if (n !== undefined) tokens.push({ kind: 'number', word, n });
    // "do" is two in Hinglish and an ordinary verb in English.
    else if (word === 'do' && (hindi || dish(raw[i + 1] ?? ''))) tokens.push({ kind: 'number', word, n: 2 });
    else if (word === 'doit') tokens.push({ kind: 'do', word });
    else if (word === 'cheapest' || word === 'fastest') tokens.push({ kind: 'pick', word });
    // "Is" means "this" in Hinglish only. "The second one is in my bag" asks for nothing.
    else if (word === 'is' && !hindi) return;
    else if (/^d\d{4}$/.test(word)) tokens.push({ kind: 'id', word });
    else if (word === 'combo' && options.some(o => o.type === 'meal')) tokens.push({ kind: 'noun', word });
    else if (vocabulary.has(word)) tokens.push({ kind: vocabulary.get(word)!, word });
    else if (dish(word)) tokens.push({ kind: 'name', word });
    else return;
  }
  const has = (kind: string) => tokens.some(t => t.kind === kind);
  const ask = (question: 'selection' | 'quantity' | 'intent' | 'checkout', text?: string): Reading =>
    ({ ask: { ...clarify(question), ...(text ? { message: text } : {}) } });
  if (has('checkout')) return ask('checkout', noCheckout);

  const items: Item[] = [];
  // A bare "yes" answers no question I asked, and never approves anything.
  if (tokens.every(t => t.kind === 'skip')) return yes.test(text) && !/\bthank/.test(text) && !state.pending && options.length && !asking
    ? ask('intent', 'Nothing changed yet. ' + listed(false)) : undefined;

  // "Shared": a quantity that could belong to one dish or to each of several.
  let item: Item = { name: [] }, positions = false, unclear = false, shared = false;
  const target = (i: Item) => i.at !== undefined || !!i.pick || !!i.id || !!i.name.length || !!i.this || !!i.these || !!i.last;
  const close = () => {
    const last = items.at(-1);
    // "The third, two plates": a counted unit completes the dish before it, if there is only one.
    if (last && item.unit && item.quantity !== undefined && !target(item) && !item.more && last.quantity === undefined) {
      last.quantity = item.quantity;
      if (items.length > 1) shared = true;
    }
    else if (target(item) || item.quantity !== undefined || item.more) items.push(item);
    item = { name: [] };
  };
  const editsQuantity = (has('set') || has('do')) && !has('add') && !has('buy') && !has('want');
  for (const [i, token] of tokens.entries()) {
    const { kind, n } = token, next = tokens[i + 1], before = tokens[i - 1];
    if (kind === 'and') { close(); continue; }
    if (kind === 'mark') { positions = true; continue; }
    if (kind === 'at') {
      if (target(item)) unclear = true;
      // "The first two" are two dishes; "the first one, two plates" and "pehla do plate" are quantities.
      if (n === 1 && next?.kind === 'number' && next.n! > 1 && !has('set') && !has('do') && !(hindi && tokens[i + 2]?.kind === 'unit')) {
        if (item.quantity !== undefined || tokens[i + 2]?.kind === 'unit') shared = true;
        for (let at = 1; at <= next.n!; at++) items.push({ name: [], at });
        tokens[i + 1] = { kind: 'skip', word: next.word };
        item = { name: [] };
      } else item.at = n!;
    } else if (kind === 'number') {
      const later = tokens.slice(i + 1).some(t => t.kind === 'number');
      // "Make it one" and "set the first to one" are quantities; "change this one" and "make the second one" are not.
      const amount = editsQuantity && !later && (before?.kind === 'to' || before?.kind === 'number' || before?.kind === 'noun' || before?.word === 'it');
      if (token.word === 'one' && !amount && (target(item) || before?.kind === 'definite')) { item.noun = true; if (!target(item)) unclear = true; }
      else if (positions && item.at === undefined && (before?.kind === 'mark' || before?.kind === 'and')) item.at = n!;
      else if (item.quantity !== undefined) unclear = true;
      else { item.quantity = n!; item.leads = !target(item); }
    } else if (kind === 'last') {
      item.last = true;
      if (next?.kind === 'number' && next.n! > 1 && !has('set') && !has('do') && !hindi) shared = true;
    }
    else if (kind === 'pick') item.pick = token.word as 'cheapest' | 'fastest';
    else if (kind === 'id') { if (target(item)) unclear = true; item.id = token.word.toUpperCase(); }
    else if (kind === 'name') item.name.push(token.word);
    else if (kind === 'this') item.this = true;
    else if (kind === 'these') item.these = true;
    else if (kind === 'more') item.more = true;
    else if (kind === 'noun') item.noun = true;
    else if (kind === 'unit') item.unit = true;
  }
  close();
  // "Two of the first and second", "the first and second, two plates", "two of both".
  const counted = items.filter(i => i.quantity !== undefined);
  if (counted.length && (has('both') || has('all'))) shared = true;
  if (items.length > 1 && counted.length === 1 && ((counted[0] === items[0] && items[0]!.leads && items.every(i => i.at !== undefined || i.last))
    || (counted[0] === items.at(-1) && !items.at(-1)!.leads))) shared = true;

  const taking = has('add') || has('buy') || has('want');
  const removing = has('remove'), clearing = has('clear'), setting = has('set') || has('do');
  // Understood, but told not to. Say so instead of spending a model request on it.
  if (has('not')) return (taking || removing || clearing || setting) && (has('add') || has('bag') || items.some(i => i.at !== undefined || i.this || i.last))
    ? ask('intent', 'Okay, nothing changed. When you’re ready, tell me only what you do want. ' + listed(removing || clearing || has('set')))
    : undefined;
  if ([has('add') || has('buy'), removing || clearing, has('set')].filter(Boolean).length > 1)
    return ask('intent', 'I make one kind of change at a time, so nothing changed. Tell me what to add, or what to remove.');
  if (clearing || (removing && has('all') && !items.length)) {
    // "Clear the second one" is not a request to empty the bag.
    if (items.length || (clearing && !has('bag') && !has('all'))) return ask('selection');
    return lines.length ? { action: 'clear' } : ask('selection', 'Your bag is already empty.');
  }
  if (!items.length && has('add') && has('definite') && tokens.some(t => t.kind === 'noun' && /^(?:meal|combination|combo)$/.test(t.word))) items.push({ name: [], this: true });
  if (!items.length && !has('both') && !has('all')) return has('buy') ? ask('checkout', noCheckout) : undefined;

  const positional = items.length > 0 && items.every(i => i.at !== undefined || i.last);
  const first = items[0] ?? { name: [] };
  const editing = removing || (setting && !taking && (has('set') || first.quantity !== undefined) && !first.more);
  if (shared) return ask('quantity', 'Nothing changed. How many of each? For example, '
    + (editing ? '“make the first item two”.' : '“add two of the first and one of the second”.'));
  if (unclear) return ask('selection', listed(editing));
  if (editing) return edit();
  // Without a verb, only a position in the list on screen, "one more", or the answer to my own question counts.
  if (!taking && !setting && (asking || !(positional ? options.length : first.more
    || (state.pending === 'selection' && options.length && items.every(i => i.name.length))))) return;
  if (!taking && !setting && positional && state.pending !== 'selection' && items.some(i => !i.noun && i.quantity === undefined && !positions))
    return ask('intent', 'Nothing changed yet. ' + listed(false));
  if (has('buy') && !items.some(i => i.at !== undefined || i.last || i.pick || i.name.length || i.id)) return ask('checkout', noCheckout);
  return add();

  function listed(bag: boolean) {
    const names = bag ? lines.map(i => ({ name: label(i.name), price: i.unit_price }))
      : options.map(o => ({ name: optionName(o), price: o.type === 'dish' ? o.dish.price : o.meal.total }));
    const far = items.some(i => (i.at ?? 0) > names.length) && names.length;
    if (!names.length) return bag ? 'Your bag is empty, so there is nothing to change.'
      : 'I have no list on screen to choose from. What would you like me to find?';
    return (far ? 'I count only ' + names.length + (bag ? ' in your bag. ' : ' on screen. ') : '')
      + (bag ? 'Which bag item? ' : 'Which dish? ') + numbered(names) + '. For example, “'
      + (bag ? 'remove the ' : 'add the ') + (names.length > 1 ? 'second' : 'first') + ' one”.';
  }

  // Positions always count within one list: recommendations when adding, bag lines when changing or removing.
  function position(wanted: Item, size: number) {
    return wanted.last ? size : wanted.at;
  }
  function named<T extends Dish>(pool: T[], wanted: string[]) {
    const hits = pool.filter(d => covers(d.name, wanted));
    const exact = hits.filter(d => words(d.name) === wanted.join(' '));
    return exact.length === 1 ? exact : hits;
  }

  function edit(): Reading {
    if (items.length > 1 || has('both')) return ask('selection', 'I change one bag item at a time, so nothing changed. ' + listed(true));
    const { quantity, name, id } = first;
    const pool = lines.map(i => ({ ...i, name: label(i.name) }));
    let line = id ? pool.find(i => i.dish_id === id) : undefined;
    const at = position(first, pool.length);
    if (at !== undefined) {
      // Never act on a numbered bag the user has not been shown in this conversation.
      line = state.cart ? pool[at - 1] : undefined;
      if (line && name.length && !covers(line.name, name)) line = undefined;
    } else if (name.length) {
      const hits = named(pool, name);
      line = hits.length === 1 ? hits[0] : undefined;
    } else if (!id && !first.pick && state.cart) {
      const only = pool.length === 1 ? pool[0] : undefined;
      if (removing) line = first.this || quantity === undefined ? pool.find(i => i.dish_id === state.lastEdited) ?? only : only;
      else line = pool.find(i => i.dish_id === state.lastEdited) ?? (options.length ? undefined : only);
    }
    if (!line) return ask(removing || at !== undefined || name.length || pool.length ? 'selection' : 'quantity', listed(true));
    const { dish_id } = line;
    if (removing) return quantity === undefined || quantity >= line.quantity ? { action: 'remove', dish_id, spoken: true }
      : quantity ? { action: 'set', dish_id, quantity: line.quantity - quantity, spoken: true } : ask('quantity');
    if (quantity === undefined) return;
    return quantity ? { action: 'set', dish_id, quantity, spoken: true } : { action: 'remove', dish_id, spoken: true };
  }

  function add(): Reading {
    let wanted = items;
    // "Give me all options" asks to see them.
    if (has('all') && !has('add')) return;
    if (has('both') || has('all')) {
      const every = options.map((_, i): Item => ({ name: [], at: i + 1 }));
      if (has('both') && items.length === 2 && positional) wanted = items;
      else if (items.some(target)) return ask('selection', listed(false));
      else if (has('both') ? options.length !== 2 : !options.length) return ask('selection', listed(false));
      else wanted = every;
    }
    const chosen: (Line & { index: number; shop?: string; name: string; owned?: boolean })[] = [];
    for (const i of wanted) {
      // "More" alone asks for other suggestions. "I want two dishes" names none.
      if (i.more && (i.quantity === undefined || (!target(i) && (i.noun || positions)))) return;
      if (!target(i) && i.noun && !i.more) return has('add') ? ask('selection', listed(false)) : undefined;
      const quantity = i.quantity ?? 1;
      if (!quantity) return ask('quantity');
      const dishes = options.flatMap((o, index) => o.type === 'dish'
        ? [{ dish_id: o.dish.dish_id, name: o.dish.name, price: o.dish.price, eta: o.dish.eta_minutes, index }] : []);
      let index = position(i, options.length);
      if (index !== undefined) index--;
      else if (i.pick) {
        // "Fastest please" re-sorts the search. "Add the fastest one" is a choice.
        if (!has('add') && !has('buy') && !i.noun) return;
        const cost = (d: (typeof dishes)[number]) => i.pick === 'cheapest' ? d.price : d.eta;
        const best = dishes.filter(d => cost(d) === Math.min(...dishes.map(cost)));
        if (best.length !== 1) return ask('selection', (best.length ? 'More than one dish ties for that. ' : '') + listed(false));
        index = best[0]!.index;
      } else if (i.id || i.name.length) {
        const mine = i.id ? lines.filter(l => l.dish_id === i.id) : named(lines.map(l => ({ ...l, name: label(l.name) })), i.name);
        const shown = i.id ? dishes.filter(d => d.dish_id === i.id) : named(dishes, i.name);
        // "I want biryani" is a search. "I want the biryani", or a displayed dish's full name, is a choice.
        const chosenOne = has('add') || has('definite') || has('bag') || i.noun || !!i.id || !!i.more || state.pending === 'selection';
        // "One more dosa" is the one already in the bag, not a new look-alike.
        const owned = mine.length === 1 && (i.more || (chosenOne && !shown.length)) ? mine[0] : undefined;
        if (owned) {
          chosen.push({ index: -1, dish_id: owned.dish_id, quantity, name: label(owned.name), owned: true });
          continue;
        }
        if (!shown.length && !i.id && (!mine.length || !chosenOne)) return;
        if (!chosenOne && !shown.some(d => words(d.name.split(' (')[0]!).split(' ').every(word => i.name.includes(word)))) return;
        if (shown.length !== 1) return ask('selection', listed(false));
        index = shown[0]!.index;
      } else {
        const recent = lines.find(l => l.dish_id === state.lastEdited)
          ?? (!options.length && lines.length === 1 ? lines[0] : undefined);
        if (i.more && recent) {
          chosen.push({ index: -1, dish_id: recent.dish_id, quantity, name: label(recent.name), owned: true });
          continue;
        }
        if (options.length !== 1 || (i.more && lines.length)) return ask(i.these ? 'intent' : options.length ? 'selection' : 'quantity', listed(false));
        index = 0;
      }
      const option = options[index];
      if (!option || (i.name.length && !covers(optionName(option), i.name))) return ask('selection', listed(false));
      if (option.type === 'meal') {
        if (wanted.length > 1 || quantity > 1)
          return ask('selection', 'I can add one whole meal at a time, so nothing changed. For example, “add the first meal”.');
        return conflict([option.restaurant]) ?? { action: 'meal', index };
      }
      chosen.push({ index, dish_id: option.dish.dish_id, quantity, name: option.dish.name });
    }
    const [one, two, extra] = chosen;
    if (!one) return;
    if (extra) return ask('selection', 'I can add up to two dishes together, so nothing changed. Start with two, for example '
      + '“add the first and second”, then add the rest.');
    if (two && (one.dish_id === two.dish_id || one.owned || two.owned)) return ask('selection', listed(false));
    const blocked = conflict(chosen.flatMap(c => c.owned ? [] : [options[c.index]!.restaurant]));
    if (blocked) return blocked;
    return { action: 'add', dish_id: one.dish_id, quantity: one.quantity, ...(one.owned ? { owned: true } : {}),
      ...(two ? { also: { dish_id: two.dish_id, quantity: two.quantity } } : {}) };
  }

  // The server enforces this too. Saying it first names both kitchens and avoids a half-finished request.
  function conflict(shops: Option['restaurant'][]): Reading {
    const [one, two] = shops;
    if (one && two && one.restaurant_id !== two.restaurant_id)
      return ask('selection', 'Those are from different restaurants (' + one.name + ' and ' + two.name
        + ') and a bag holds one, so nothing was added. Add one of them, then ask for more: I’ll look at the same restaurant first.');
    const bag = cart?.restaurant;
    if (one && bag && lines.length && one.restaurant_id !== bag.restaurant_id)
      return ask('selection', 'That dish is from ' + one.name + ', but your bag is from ' + bag.name
        + ', so nothing was added. Say “clear my bag” first to switch, or ask me for something from ' + bag.name + '.');
    return undefined;
  }
}
