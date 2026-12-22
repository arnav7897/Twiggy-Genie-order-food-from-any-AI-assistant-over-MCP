const SYNONYM_MAP: Record<string, string> = {
  // peanut
  peanut: 'peanut',
  peanuts: 'peanut',
  moongphali: 'peanut',
  mungphali: 'peanut',
  moongfali: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  singdana: 'peanut',
  shenga: 'peanut',
  // tree_nut
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  nuts: 'tree_nut',
  nut: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  badam: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  kaju: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  akhrot: 'tree_nut',
  pistachio: 'tree_nut',
  pista: 'tree_nut',
  hazelnut: 'tree_nut',
  pecan: 'tree_nut',
  macadamia: 'tree_nut',
  // dairy
  dairy: 'dairy',
  milk: 'dairy',
  doodh: 'dairy',
  dudh: 'dairy',
  paneer: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  makkhan: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  malai: 'dairy',
  curd: 'dairy',
  dahi: 'dairy',
  yogurt: 'dairy',
  lactose: 'dairy',
  whey: 'dairy',
  khoya: 'dairy',
  mawa: 'dairy',
  // gluten
  gluten: 'gluten',
  wheat: 'gluten',
  gehun: 'gluten',
  atta: 'gluten',
  maida: 'gluten',
  barley: 'gluten',
  rye: 'gluten',
  semolina: 'gluten',
  sooji: 'gluten',
  suji: 'gluten',
  rava: 'gluten',
  // soy
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  tofu: 'soy',
  edamame: 'soy',
  tempeh: 'soy',
  miso: 'soy',
  // egg
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  ande: 'egg',
  // shellfish
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  jhinga: 'shellfish',
  crab: 'shellfish',
  kekda: 'shellfish',
  lobster: 'shellfish',
  oyster: 'shellfish',
  mussel: 'shellfish',
  clam: 'shellfish',
  scallop: 'shellfish',
  squid: 'shellfish',
  calamari: 'shellfish',
  // common non-allergen exclusions
  pyaaz: 'onion',
  pyaz: 'onion',
  onion: 'onion',
  onions: 'onion',
  lahsun: 'garlic',
  lasun: 'garlic',
  garlic: 'garlic',
  mushroom: 'mushroom',
  mushrooms: 'mushroom',
};

export function normalizeAllergenToken(raw: string): string {
  const cleaned = raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!cleaned) return '';
  return SYNONYM_MAP[cleaned] ?? cleaned;
}

export function canonicalAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const item of input) {
    const canonical = normalizeAllergenToken(item);
    if (canonical) out.add(canonical);
  }
  return [...out].sort();
}

export function tokensInDishName(dishName: string): string[] {
  const words = dishName
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter(Boolean);
  return words.map((w) => SYNONYM_MAP[w] ?? w);
}
