// Catalogue vocabulary only. No edit distance, ingredient inference or stemming of arbitrary words.
const aliases = new Map(
  Object.entries({
    biryanis: 'biryani',
    biriyani: 'biryani',
    biriyanis: 'biryani',
    dosas: 'dosa',
    dosai: 'dosa',
    idly: 'idli',
    idlis: 'idli',
    sambhar: 'sambar',
    vadas: 'vada',
    wada: 'vada',
    jamuns: 'jamun',
    chhole: 'chole',
    choley: 'chole',
    bhatura: 'bhature',
    bhaturas: 'bhature',
    poori: 'puri',
    puris: 'puri',
    parathas: 'paratha',
    rolls: 'roll',
    salads: 'salad',
    bowls: 'bowl',
    brownies: 'brownie',
    thalis: 'thali',
    prawns: 'prawn',
    curries: 'curry',
    kadhai: 'kadai',
    chili: 'chilli',
    daal: 'dal',
    noodle: 'noodles',
    khichadi: 'khichdi',
    schezuan: 'schezwan',
    szechuan: 'schezwan',
    dessert: 'desserts',
    combos: 'combo',
  }),
);

export function words(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\bpao bhaji\b/g, 'pav bhaji')
    .replace(/\bvada pao\b/g, 'vada pav')
    .replace(/\bsea food\b/g, 'seafood')
    .split(' ')
    .map((word) => aliases.get(word) ?? word)
    .join(' ');
}

export function baseName(name: string) {
  return name.split(' (')[0]!;
}

// 0 = literal normalized name, 1 = all requested whole words, 2 = mismatch.
export function dishMatcher(term?: string, exact = false) {
  if (!term) return () => 0;
  if (exact) return (name: string) => (name.toLowerCase() === term.toLowerCase() ? 0 : 2);
  const key = words(term);
  const parts = key.split(' ');
  return (name: string) => {
    const normalized = words(name);
    if (normalized === key) return 0;
    const tokens = normalized.split(' ');
    return key && parts.every((part) => tokens.includes(part)) ? 1 : 2;
  };
}
