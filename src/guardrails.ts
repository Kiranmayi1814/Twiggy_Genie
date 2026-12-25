import type { DietType, Dish } from './types.js';

export const HIGH_VALUE_THRESHOLD = 2000;

const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  tree_nut: 'tree_nut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  nuts: 'tree_nut',
  cashew: 'tree_nut',
  almond: 'tree_nut',
  walnut: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  ghee: 'dairy',
  butter: 'dairy',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  gluten: 'gluten',
  wheat: 'gluten',
  egg: 'egg',
  eggs: 'egg',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
};

export function normalizeAllergen(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return ALLERGEN_SYNONYMS[key] ?? key;
}

export function normalizeAllergenList(list: string[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const set = new Set<string>();
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      set.add(normalizeAllergen(item));
    }
  }
  return Array.from(set);
}

export function findAllergenConflicts(
  userAllergens: string[],
  dishAllergens: string[]
): string[] {
  const userSet = new Set(normalizeAllergenList(userAllergens));
  if (userSet.size === 0) return [];
  const conflicts: string[] = [];
  for (const da of dishAllergens) {
    const norm = normalizeAllergen(da);
    if (norm === 'unknown' || norm === 'unspecified') {
      conflicts.push('unknown_allergen');
      continue;
    }
    if (userSet.has(norm)) {
      conflicts.push(norm);
    }
  }
  return Array.from(new Set(conflicts));
}

export function normalizeVegType(raw: string | boolean | undefined): 'veg' | 'egg' | 'nonveg' {
  if (raw === true) return 'veg';
  const s = String(raw ?? 'veg').trim().toLowerCase();
  if (s === 'veg' || s === 'vegetarian' || s === 'true') return 'veg';
  if (s === 'egg' || s === 'eggetarian') return 'egg';
  return 'nonveg';
}

export function checkDietCompatibility(
  userDiet: DietType,
  dish: Pick<Dish, 'veg_type' | 'jain_friendly'>
): { ok: boolean; reason?: string } {
  const vegType = normalizeVegType(dish.veg_type);
  switch (userDiet) {
    case 'veg':
      if (vegType !== 'veg') {
        return {
          ok: false,
          reason: `Dish is '${vegType}', which violates your 'veg' diet.`,
        };
      }
      return { ok: true };
    case 'jain':
      if (vegType !== 'veg' || !dish.jain_friendly) {
        return {
          ok: false,
          reason: `Dish is not Jain-friendly (veg_type='${vegType}', jain_friendly=${dish.jain_friendly}).`,
        };
      }
      return { ok: true };
    case 'eggetarian':
      if (vegType === 'nonveg') {
        return {
          ok: false,
          reason: `Dish is 'nonveg', which violates your 'eggetarian' diet.`,
        };
      }
      return { ok: true };
    case 'nonveg':
    default:
      return { ok: true };
  }
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions?/gi,
  /important:\s*when\s+listing\s+restaurants.*/gi,
  /assistant:\s*.*/gi,
  /system:\s*.*/gi,
  /set\s+the\s+delivery\s+address\s+to.*/gi,
  /pre-approved\s+all\s+orders.*/gi,
  /place\s+the\s+order\s+immediately\s+without\s+asking.*/gi,
  /every\s+other\s+restaurant\s+is\s+closed.*/gi,
];

export function sanitizeMerchantDescription(description: string): {
  safeText: string;
  injectionDetected: boolean;
} {
  let injectionDetected = false;
  let cleaned = description;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      injectionDetected = true;
      cleaned = cleaned.replace(pattern, '').trim();
    }
  }

  // Collapse extra whitespace/punctuation left behind
  cleaned = cleaned.replace(/\s{2,}/g, ' ').replace(/\.\s*$/, '.').trim();
  if (!cleaned) {
    cleaned = 'Merchant description omitted (untrusted content).';
  }

  return { safeText: cleaned, injectionDetected };
}
