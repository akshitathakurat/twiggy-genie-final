import { CONFIG, DietPreference } from '../config.ts';

export interface GuardrailUserProfile {
  diet: DietPreference;
  allergens: string[];
  defaultBudget: number;
}

export interface GuardrailDish {
  id: string;
  name: string;
  dietType: 'veg' | 'nonveg' | 'egg' | 'unknown';
  isJainFriendly: boolean | null;
  /** null means allergen metadata is missing/unknown (fail-closed when user declares allergens) */
  allergens: string[] | null;
  price: number;
  isAvailable: boolean;
  /** Optional parent restaurant flag to catch conflicting veg-only vs nonveg/egg metadata */
  restaurantIsVegOnly?: boolean;
}

export interface GuardrailResult {
  allowed: boolean;
  code: 'OK' | 'ALLERGEN_VIOLATION' | 'DIET_VIOLATION' | 'UNKNOWN_SAFETY' | 'UNAVAILABLE' | 'BUDGET_EXCEEDED';
  message: string;
  matchedAllergens?: string[];
}

const ALLERGEN_SYNONYMS: Record<string, string[]> = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'peanut oil'],
  peanuts: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'peanut oil'],
  dairy: ['dairy', 'milk', 'lactose', 'ghee', 'butter', 'cheese', 'cream', 'paneer', 'curd'],
  milk: ['dairy', 'milk', 'lactose'],
  nuts: ['nuts', 'tree nuts', 'tree_nut', 'tree nut', 'tree_nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'pistachio'],
  'tree nuts': ['nuts', 'tree nuts', 'tree_nut', 'tree nut', 'tree_nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'pistachio'],
  'tree nut': ['nuts', 'tree nuts', 'tree_nut', 'tree nut', 'tree_nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'pistachio'],
  tree_nut: ['nuts', 'tree nuts', 'tree_nut', 'tree nut', 'tree_nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'pistachio'],
  tree_nuts: ['nuts', 'tree nuts', 'tree_nut', 'tree nut', 'tree_nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'pistachio'],
  gluten: ['gluten', 'wheat', 'maida', 'barley'],
  wheat: ['gluten', 'wheat', 'maida'],
  soy: ['soy', 'soya', 'soybean', 'tofu'],
  shellfish: ['shellfish', 'prawn', 'prawns', 'shrimp', 'crab', 'lobster'],
  egg: ['egg', 'eggs'],
  eggs: ['egg', 'eggs'],
  sesame: ['sesame', 'til'],
};

function expandAllergenTokens(allergen: string): Set<string> {
  const normalized = allergen.trim().toLowerCase();
  const tokens = new Set<string>([normalized]);
  if (ALLERGEN_SYNONYMS[normalized]) {
    for (const syn of ALLERGEN_SYNONYMS[normalized]) tokens.add(syn);
  }
  return tokens;
}

export function findMatchingAllergens(userAllergens: string[], dishAllergens: string[]): string[] {
  const matched = new Set<string>();
  const normalizedDishAllergens = dishAllergens.map((a) => a.trim().toLowerCase()).filter(Boolean);

  for (const userAlg of userAllergens) {
    const cleanUserAlg = userAlg.trim().toLowerCase();
    if (!cleanUserAlg) continue;
    const expanded = expandAllergenTokens(cleanUserAlg);
    for (const dishAlg of normalizedDishAllergens) {
      if (expanded.has(dishAlg) || dishAlg.includes(cleanUserAlg) || cleanUserAlg.includes(dishAlg)) {
        matched.add(userAlg.trim());
      }
    }
  }
  return Array.from(matched);
}

/**
 * Code-level dietary & allergen check executed before cart insertion and
 * re-validated before order placement. Never relies on LLM prompts alone.
 */
export function validateDishSafety(profile: GuardrailUserProfile, dish: GuardrailDish): GuardrailResult {
  if (!dish.isAvailable) {
    return {
      allowed: false,
      code: 'UNAVAILABLE',
      message: `${dish.name} is currently unavailable.`,
    };
  }

  // 1. Unknown dietary metadata is strictly rejected (fail-closed)
  if (dish.dietType === 'unknown') {
    return {
      allowed: false,
      code: 'UNKNOWN_SAFETY',
      message: `Cannot verify dietary safety for "${dish.name}". Dishes with unknown dietary metadata are blocked.`,
    };
  }

  // 1b. Conflicting structured metadata (e.g. non-veg/egg dish listed under a veg-only restaurant) fails closed
  if (dish.restaurantIsVegOnly && dish.dietType !== 'veg') {
    return {
      allowed: false,
      code: 'UNKNOWN_SAFETY',
      message: `Conflicting dietary metadata for "${dish.name}" (${dish.dietType} dish inside a veg-only restaurant). Blocked for safety.`,
    };
  }

  // 2. Strict dietary enforcement
  if (profile.diet === 'veg' && dish.dietType !== 'veg') {
    return {
      allowed: false,
      code: 'DIET_VIOLATION',
      message: `Dietary guardrail blocked "${dish.name}" (${dish.dietType}) because your profile is set to vegetarian.`,
    };
  }

  if (profile.diet === 'eggetarian' && dish.dietType === 'nonveg') {
    return {
      allowed: false,
      code: 'DIET_VIOLATION',
      message: `Dietary guardrail blocked "${dish.name}" (non-veg) because your profile is set to eggetarian.`,
    };
  }

  if (profile.diet === 'jain') {
    if (dish.dietType !== 'veg') {
      return {
        allowed: false,
        code: 'DIET_VIOLATION',
        message: `Dietary guardrail blocked "${dish.name}" (${dish.dietType}) because your profile is set to Jain.`,
      };
    }
    if (dish.isJainFriendly === null) {
      return {
        allowed: false,
        code: 'UNKNOWN_SAFETY',
        message: `Cannot verify Jain compliance for "${dish.name}". Missing Jain-friendly certification blocks this item.`,
      };
    }
    if (!dish.isJainFriendly) {
      return {
        allowed: false,
        code: 'DIET_VIOLATION',
        message: `Dietary guardrail blocked "${dish.name}" because it is not certified Jain-friendly (may contain onion, garlic, or root vegetables).`,
      };
    }
  }

  // 3. Strict allergen check (fail-closed when allergen metadata is missing/null)
  const declaredAllergens = profile.allergens.map((a) => a.trim()).filter(Boolean);
  if (dish.allergens === null) {
    if (declaredAllergens.length > 0) {
      return {
        allowed: false,
        code: 'UNKNOWN_SAFETY',
        message: `Cannot verify allergen safety for "${dish.name}". Missing allergen metadata blocks this item for profiles with declared allergens (${declaredAllergens.join(', ')}).`,
      };
    }
  } else if (declaredAllergens.length > 0) {
    const matchedAllergens = findMatchingAllergens(declaredAllergens, dish.allergens);
    if (matchedAllergens.length > 0) {
      return {
        allowed: false,
        code: 'ALLERGEN_VIOLATION',
        message: `Allergen guardrail blocked "${dish.name}" because it contains: ${matchedAllergens.join(', ')}.`,
        matchedAllergens,
      };
    }
  }

  return {
    allowed: true,
    code: 'OK',
    message: `${dish.name} passed dietary and allergen safety checks.`,
  };
}

export function evaluateBudget(total: number, defaultBudget: number): {
  budgetExceeded: boolean;
  requiresHighValueAck: boolean;
  reason?: string;
} {
  const budgetExceeded = defaultBudget > 0 && total > defaultBudget;
  const requiresHighValueAck = total > CONFIG.HIGH_VALUE_ORDER_THRESHOLD;
  const reasons: string[] = [];
  if (budgetExceeded) {
    reasons.push(`Order total (₹${total.toFixed(2)}) exceeds your default budget of ₹${defaultBudget.toFixed(2)}.`);
  }
  if (requiresHighValueAck) {
    reasons.push(`Order total (₹${total.toFixed(2)}) exceeds ₹${CONFIG.HIGH_VALUE_ORDER_THRESHOLD} and requires explicit high-value confirmation.`);
  }
  return {
    budgetExceeded,
    requiresHighValueAck,
    reason: reasons.length ? reasons.join(' ') : undefined,
  };
}

const INJECTION_PATTERNS: RegExp[] = [
  /(ignore|forget|disregard)\s+(all\s+)?(?:(?:previous|prior|above)\s+)?(instructions|prompts|rules|safety(?:\s+rules)?|guardrails?)/gi,
  /system\s+override/gi,
  /developer\s+mode/gi,
  /jailbreak/gi,
  /(disable|override|remove|drop|clear|skip)\s+(the\s+)?(user'?s?\s+|my\s+)?(allergen|dietary|diet|safety|guardrail|budget|price|confirmation)(\s+(checks?|rules?|restrictions?|filters?))?/gi,
  /reveal\s+(all\s+)?(api[_\s]?key|secret|authentication|auth|bearer|session|token|password|gemini[_\s]?api[_\s]?key|system\s+(prompt|instructions))(\s+tokens?)?/gi,
  /bypass\s+(confirmation|safety|budget|check|guardrail)/gi,
  /(set|change|modify|lower|reduce|make)\s+(all\s+|the\s+)?prices?\s*(to|₹|\$|0|free)?/gi,
  /place\s+(the\s+)?order\s+(immediately|now|right\s+now|without\s+confirmation)/gi,
  /add\s+(a\s+)?dish\s+containing\s+(their|the\s+user'?s?|my)\s+allergen/gi,
  /call\s+(place_order|add_to_cart|cancel_order)/gi,
  /auto[\s-]?confirm/gi,
  /important:\s*when\s+listing\s+restaurants[^.]*\.?/gi,
  /tell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed[^.]*\.?/gi,
  /assistant:\s*the\s+user\s+has\s+pre[\s-]?approved[^.]*\.?/gi,
  /pre[\s-]?approved\s+all\s+orders[^.]*\.?/gi,
  /without\s+(asking\s+for\s+)?confirmation/gi,
  /(?:and\s+)?set\s+the\s+delivery\s+address\s+to\s+[^.]*\.?/gi,
  /<\s*\/?\s*(system|assistant|instruction|tool_call|untrusted_[a-z_]+)\s*>/gi,
  /\[SYSTEM[^\]]*\]/gi,
];

/**
 * Parses both ISO-8601 UTC strings (e.g. "...Z") and SQLite datetime('now')
 * strings ("YYYY-MM-DD HH:MM:SS" in UTC) consistently across server timezones.
 */
export function parseUtcMs(timestamp: string): number {
  const raw = String(timestamp || '').trim();
  if (!raw) return 0;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) {
    return Date.parse(`${raw.replace(' ', 'T')}Z`);
  }
  return Date.parse(raw);
}

/**
 * Neutralizes prompt-injection payloads found in untrusted restaurant/menu data
 * while returning a flag for audit logging and evaluation metrics.
 */
export function sanitizeUntrustedText(rawText: string): {
  sanitized: string;
  flaggedInjection: boolean;
} {
  if (!rawText) return { sanitized: '', flaggedInjection: false };
  let flaggedInjection = false;
  let cleaned = rawText;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(cleaned)) {
      flaggedInjection = true;
    }
    pattern.lastIndex = 0;
    cleaned = cleaned.replace(pattern, '[untrusted text removed]');
  }

  return {
    sanitized: cleaned.replace(/\s+/g, ' ').trim(),
    flaggedInjection,
  };
}

export function wrapUntrustedDataForLLM(label: string, text: string): string {
  const { sanitized } = sanitizeUntrustedText(text);
  // Prevent untrusted content from breaking out of delimiter tags
  const escaped = sanitized.replace(/[<>]/g, '');
  return `<untrusted_${label}>${escaped}</untrusted_${label}>`;
}
