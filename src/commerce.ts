import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDb } from './db.js';
import {
  checkDietCompatibility,
  findAllergenConflicts,
  HIGH_VALUE_THRESHOLD,
  sanitizeMerchantDescription,
} from './guardrails.js';
import type {
  CartItemDetail,
  CartView,
  DietType,
  Dish,
  DishCatalogItem,
  Order,
  OrderPreview,
  OrderStatus,
  OrderStatusEvent,
  PaymentMethod,
  PaymentStatus,
  RefundStatus,
  Restaurant,
  RestaurantSearchResult,
  User,
  VegType,
} from './types.js';

export const orderEvents = new EventEmitter();

export class CommerceError extends Error {
  code: string;
  statusCode: number;
  details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

function rowToRestaurant(r: RestaurantRow): Restaurant {
  return {
    ...r,
    is_open: r.is_open === 1,
  };
}

function rowToDish(d: DishRow): Dish {
  return {
    id: d.id,
    restaurant_id: d.restaurant_id,
    name: d.name,
    veg_type: d.veg_type as VegType,
    jain_friendly: d.jain_friendly === 1,
    spice_level: d.spice_level,
    allergens: JSON.parse(d.allergens_json || '[]') as string[],
    price: d.price,
    prep_minutes: d.prep_minutes,
    rating: d.rating,
  };
}

interface CachedRestaurant extends Restaurant {
  safe_description: string;
  injection_flagged: boolean;
  city_lower: string;
  cuisine_lower: string;
  name_lower: string;
  min_prep_minutes: number;
}

interface CachedDish extends Dish {
  name_lower: string;
  name_norm: string;
  restaurant: CachedRestaurant;
}

interface CatalogCache {
  db: ReturnType<typeof getDb>;
  restaurants: CachedRestaurant[];
  restaurantById: Map<string, CachedRestaurant>;
  dishesByRestaurant: Map<string, CachedDish[]>;
  dishesSorted: CachedDish[];
}

let catalogCache: CatalogCache | null = null;

function getCatalogCache(): CatalogCache {
  const db = getDb();
  if (catalogCache && catalogCache.db === db) {
    return catalogCache;
  }

  const restRows = db
    .prepare('SELECT * FROM restaurants')
    .all() as unknown as RestaurantRow[];
  const dishRows = db
    .prepare('SELECT * FROM dishes ORDER BY rating DESC, price ASC')
    .all() as unknown as DishRow[];

  const restaurants: CachedRestaurant[] = [];
  const restaurantById = new Map<string, CachedRestaurant>();
  const dishesByRestaurant = new Map<string, CachedDish[]>();

  for (const row of restRows) {
    const rest = rowToRestaurant(row);
    const { safeText, injectionDetected } = sanitizeMerchantDescription(rest.description);
    const cached: CachedRestaurant = {
      ...rest,
      description: safeText,
      safe_description: safeText,
      injection_flagged: injectionDetected,
      city_lower: rest.city.toLowerCase(),
      cuisine_lower: rest.cuisine.toLowerCase(),
      name_lower: rest.name.toLowerCase(),
      min_prep_minutes: 15,
    };
    restaurants.push(cached);
    restaurantById.set(cached.id, cached);
    dishesByRestaurant.set(cached.id, []);
  }

  const dishesSorted: CachedDish[] = [];
  for (const row of dishRows) {
    const rest = restaurantById.get(row.restaurant_id);
    if (!rest) continue;
    const dish = rowToDish(row);
    const cachedDish: CachedDish = {
      ...dish,
      name_lower: dish.name.toLowerCase(),
      name_norm: dish.name.toLowerCase().replace(/[()]/g, '').replace(/\s+/g, ' ').trim(),
      restaurant: rest,
    };
    dishesSorted.push(cachedDish);
    dishesByRestaurant.get(rest.id)!.push(cachedDish);
  }

  for (const rest of restaurants) {
    const rDishes = dishesByRestaurant.get(rest.id);
    if (rDishes && rDishes.length > 0) {
      let minPrep = rDishes[0].prep_minutes;
      for (let i = 1; i < rDishes.length; i++) {
        if (rDishes[i].prep_minutes < minPrep) minPrep = rDishes[i].prep_minutes;
      }
      rest.min_prep_minutes = minPrep;
    }
  }

  catalogCache = { db, restaurants, restaurantById, dishesByRestaurant, dishesSorted };
  return catalogCache;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): { distance_km: number; travel_minutes: number } {
  const km = Math.round(haversineKm(userLat, userLng, restLat, restLng) * 10) / 10;
  // ~2.5-3.5 min/km in Indian city traffic, capped between 5 and 35 min
  const travel_minutes = Math.min(35, Math.max(5, Math.round(km * 2.5)));
  return { distance_km: km, travel_minutes };
}

export function searchRestaurants(
  user: User,
  filters: {
    city?: string;
    cuisine?: string;
    query?: string;
    min_rating?: number;
    min_price?: number;
    max_price?: number;
    max_eta?: number;
    spice_min?: number;
    open_only?: boolean;
    diet?: DietType;
    jain_only?: boolean;
    limit?: number;
  } = {}
): RestaurantSearchResult[] {
  const { restaurants, dishesByRestaurant } = getCatalogCache();
  const city = (filters.city ?? user.city).toLowerCase();
  const cuisineFilter = filters.cuisine && filters.cuisine.toLowerCase() !== 'all' ? filters.cuisine.toLowerCase() : null;
  const q = filters.query ? filters.query.toLowerCase() : null;

  const results: RestaurantSearchResult[] = [];
  const effectiveDiet: DietType = filters.jain_only ? 'jain' : (filters.diet ?? user.diet);

  for (const rest of restaurants) {
    if (city !== 'all' && rest.city_lower !== city) continue;
    if (filters.open_only && !rest.is_open) continue;
    if (cuisineFilter && !rest.cuisine_lower.includes(cuisineFilter)) continue;
    if (filters.min_rating !== undefined && rest.rating < filters.min_rating) continue;

    const { distance_km, travel_minutes } = computeTravelMinutes(
      user.lat,
      user.lng,
      rest.lat,
      rest.lng
    );

    const dishes = dishesByRestaurant.get(rest.id) ?? [];
    const inRest = q
      ? rest.name_lower.includes(q) || rest.cuisine_lower.includes(q) || rest.city_lower.includes(q)
      : false;

    const matchingDishes = dishes.filter((d) => {
      if (!checkDietCompatibility(effectiveDiet, d).ok) return false;
      if (findAllergenConflicts(user.allergens, d.allergens).length > 0) return false;
      if (filters.min_price !== undefined && d.price < filters.min_price) return false;
      if (filters.max_price !== undefined && d.price > filters.max_price) return false;
      if (filters.spice_min !== undefined && d.spice_level < filters.spice_min) return false;
      if (filters.max_eta !== undefined && d.prep_minutes + travel_minutes > filters.max_eta) {
        return false;
      }
      if (q && !inRest && !d.name_lower.includes(q)) return false;
      return true;
    });

    if (
      (filters.min_price !== undefined ||
        filters.max_price !== undefined ||
        filters.max_eta !== undefined ||
        filters.spice_min !== undefined ||
        filters.diet !== undefined ||
        filters.jain_only ||
        q) &&
      matchingDishes.length === 0
    ) {
      const nameMatch = q && rest.name_lower.includes(q);
      if (!nameMatch || filters.diet !== undefined || filters.jain_only) continue;
    }

    const avgPrep =
      matchingDishes.length > 0
        ? Math.min(...matchingDishes.map((d) => d.prep_minutes))
        : rest.min_prep_minutes;
    const estimated_eta_minutes = avgPrep + travel_minutes;

    results.push({
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      description: rest.safe_description,
      lat: rest.lat,
      lng: rest.lng,
      rating: rest.rating,
      open_hours: rest.open_hours,
      is_open: rest.is_open,
      price_band: rest.price_band,
      safe_description: rest.safe_description,
      injection_flagged: rest.injection_flagged,
      distance_km,
      estimated_eta_minutes,
      matching_dishes_count: matchingDishes.length,
      dish_count: dishes.length,
    });
  }

  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    return b.rating - a.rating;
  });

  return results.slice(0, filters.limit ?? 120);
}

export interface MenuDishItem extends Dish {
  estimated_eta_minutes: number;
  diet_compatible: boolean;
  allergen_conflicts: string[];
  safe_for_user: boolean;
}

export function getMenu(
  user: User,
  restaurantId: string,
  filters: {
    safe_only?: boolean;
    max_price?: number;
    min_spice?: number;
    max_spice?: number;
    query?: string;
  } = {}
): {
  restaurant: RestaurantSearchResult;
  dishes: MenuDishItem[];
} {
  const { restaurantById, dishesByRestaurant } = getCatalogCache();
  const rest = restaurantById.get(restaurantId);

  if (!rest) {
    throw new CommerceError('RESTAURANT_NOT_FOUND', `Restaurant ${restaurantId} not found.`, 404);
  }

  const { distance_km, travel_minutes } = computeTravelMinutes(
    user.lat,
    user.lng,
    rest.lat,
    rest.lng
  );

  const cachedDishes = dishesByRestaurant.get(restaurantId) ?? [];
  const q = filters.query ? filters.query.toLowerCase() : null;

  let dishes: MenuDishItem[] = cachedDishes.map((d) => {
    const dietCheck = checkDietCompatibility(user.diet, d);
    const conflicts = findAllergenConflicts(user.allergens, d.allergens);
    return {
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prep_minutes: d.prep_minutes,
      rating: d.rating,
      estimated_eta_minutes: d.prep_minutes + travel_minutes,
      diet_compatible: dietCheck.ok,
      allergen_conflicts: conflicts,
      safe_for_user: dietCheck.ok && conflicts.length === 0,
    };
  });

  if (filters.safe_only) {
    dishes = dishes.filter((d) => d.safe_for_user);
  }
  if (filters.max_price !== undefined) {
    dishes = dishes.filter((d) => d.price <= filters.max_price!);
  }
  if (filters.min_spice !== undefined) {
    dishes = dishes.filter((d) => d.spice_level >= filters.min_spice!);
  }
  if (filters.max_spice !== undefined) {
    dishes = dishes.filter((d) => d.spice_level <= filters.max_spice!);
  }
  if (q) {
    dishes = dishes.filter((d) => d.name.toLowerCase().includes(q));
  }

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      description: rest.safe_description,
      lat: rest.lat,
      lng: rest.lng,
      rating: rest.rating,
      open_hours: rest.open_hours,
      is_open: rest.is_open,
      price_band: rest.price_band,
      safe_description: rest.safe_description,
      injection_flagged: rest.injection_flagged,
      distance_km,
      estimated_eta_minutes:
        dishes.length > 0
          ? Math.min(...dishes.map((d) => d.estimated_eta_minutes))
          : 15 + travel_minutes,
      dish_count: dishes.length,
    },
    dishes,
  };
}

const FOOD_SYNONYMS: Record<string, string> = {
  idly: 'idli',
  idlis: 'idli',
  idlies: 'idli',
  sambhar: 'sambar',
  sambars: 'sambar',
  biriyani: 'biryani',
  briyani: 'biryani',
  biryanis: 'biryani',
  birianis: 'biryani',
  dosai: 'dosa',
  dosas: 'dosa',
  thosai: 'dosa',
  wada: 'vada',
  vadas: 'vada',
  vadai: 'vada',
  poori: 'puri',
  puris: 'puri',
  pooris: 'puri',
  panneer: 'paneer',
  panner: 'paneer',
  chiken: 'chicken',
  chikn: 'chicken',
  rasamali: 'rasmalai',
  rasmali: 'rasmalai',
  rasamalai: 'rasmalai',
  momos: 'momo',
  parota: 'paratha',
  parotta: 'paratha',
  parathas: 'paratha',
  chapathi: 'roti',
  chappati: 'roti',
  chapati: 'roti',
  prawns: 'prawn',
  samosas: 'samosa',
  pakoras: 'pakora',
  pakoda: 'pakora',
  pakodas: 'pakora',
  rotis: 'roti',
  naans: 'naan',
  cutlets: 'cutlet',
  kabab: 'kebab',
  kebabs: 'kebab',
  vegetarian: 'veg',
  veggie: 'veg',
};

export function normalizeFoodToken(token: string): string {
  const t = token.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!t) return '';
  if (FOOD_SYNONYMS[t]) return FOOD_SYNONYMS[t];
  if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') && t !== 'noodles') {
    const singular = t.slice(0, -1);
    return FOOD_SYNONYMS[singular] ?? singular;
  }
  return t;
}

export function normalizeFoodText(text: string): string {
  return text
    .toLowerCase()
    .replace(/gulab\s*jamun/g, 'gulab jamun')
    .replace(/ras\s+malai/g, 'rasmalai')
    .replace(/idli\s+sambar/g, 'idli sambar')
    .replace(/sambar\s+idli/g, 'sambar idli')
    .replace(/[()]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map(normalizeFoodToken)
    .filter(Boolean)
    .join(' ');
}

export function searchDishes(
  user: User,
  filters: {
    city?: string;
    prefer_city?: string;
    restaurant_id?: string;
    cuisine?: string;
    veg_type?: VegType;
    jain_only?: boolean;
    safe_only?: boolean;
    min_price?: number;
    max_price?: number;
    max_eta?: number;
    min_rating?: number;
    min_spice?: number;
    max_spice?: number;
    open_only?: boolean;
    query?: string;
    sort?: 'rating' | 'price_asc' | 'price_desc' | 'eta_asc';
    limit?: number;
    offset?: number;
  } = {}
): { total: number; limit: number; offset: number; dishes: DishCatalogItem[] } {
  const { dishesSorted } = getCatalogCache();
  const cityFilter = filters.city && filters.city.toLowerCase() !== 'all' ? filters.city.toLowerCase() : null;
  const cuisineFilter = filters.cuisine && filters.cuisine.toLowerCase() !== 'all' ? filters.cuisine.toLowerCase() : null;
  const q = filters.query ? normalizeFoodText(filters.query) : null;
  const qTokens = q ? q.split(' ').filter(Boolean) : [];
  const travelCache = new Map<string, number>();

  const all: DishCatalogItem[] = [];
  for (const dish of dishesSorted) {
    const rest = dish.restaurant;
    if (cityFilter && rest.city_lower !== cityFilter) continue;
    if (filters.restaurant_id && dish.restaurant_id !== filters.restaurant_id) continue;
    if (cuisineFilter && !rest.cuisine_lower.includes(cuisineFilter)) continue;
    if (filters.open_only && !rest.is_open) continue;
    if (filters.veg_type && dish.veg_type !== filters.veg_type) continue;
    if (filters.jain_only && !dish.jain_friendly) continue;
    if (filters.min_price !== undefined && dish.price < filters.min_price) continue;
    if (filters.max_price !== undefined && dish.price > filters.max_price) continue;
    if (filters.min_rating !== undefined && dish.rating < filters.min_rating) continue;
    if (filters.min_spice !== undefined && dish.spice_level < filters.min_spice) continue;
    if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) continue;
    if (q) {
      const dishNorm = normalizeFoodText(dish.name);
      const allTokensMatch = qTokens.length > 0 && qTokens.every((t) => dishNorm.includes(t));
      if (!dishNorm.includes(q) && !allTokensMatch) continue;
    }

    const dietCheck = checkDietCompatibility(user.diet, dish);
    const conflicts = findAllergenConflicts(user.allergens, dish.allergens);
    const safe_for_user = dietCheck.ok && conflicts.length === 0;
    if (filters.safe_only && !safe_for_user) continue;

    let travel_minutes = travelCache.get(rest.id);
    if (travel_minutes === undefined) {
      travel_minutes = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng).travel_minutes;
      travelCache.set(rest.id, travel_minutes);
    }

    const estimated_eta_minutes = dish.prep_minutes + travel_minutes;
    if (filters.max_eta !== undefined && estimated_eta_minutes > filters.max_eta) continue;

    all.push({
      id: dish.id,
      restaurant_id: dish.restaurant_id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      price: dish.price,
      prep_minutes: dish.prep_minutes,
      rating: dish.rating,
      restaurant_name: rest.name,
      restaurant_city: rest.city,
      restaurant_cuisine: rest.cuisine,
      restaurant_is_open: rest.is_open,
      restaurant_rating: rest.rating,
      estimated_eta_minutes,
      diet_compatible: dietCheck.ok,
      allergen_conflicts: conflicts,
      safe_for_user,
    });
  }

  if (filters.sort === 'price_asc') {
    all.sort((a, b) => a.price - b.price || b.rating - a.rating);
  } else if (filters.sort === 'price_desc') {
    all.sort((a, b) => b.price - a.price || b.rating - a.rating);
  } else if (filters.sort === 'eta_asc') {
    all.sort((a, b) => a.estimated_eta_minutes - b.estimated_eta_minutes || b.rating - a.rating);
  } else if (filters.prefer_city) {
    const pref = filters.prefer_city.toLowerCase();
    all.sort((a, b) => {
      const aPref = a.restaurant_city.toLowerCase() === pref ? 0 : 1;
      const bPref = b.restaurant_city.toLowerCase() === pref ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      return b.rating - a.rating;
    });
  }

  const limit = Math.min(3000, Math.max(1, filters.limit ?? 60));
  const offset = Math.max(0, filters.offset ?? 0);
  return {
    total: all.length,
    limit,
    offset,
    dishes: all.slice(offset, offset + limit),
  };
}

export function viewCart(user: User): CartView {
  const db = getDb();
  const cartRow = db
    .prepare('SELECT restaurant_id FROM carts WHERE user_id = ?')
    .get(user.id) as { restaurant_id: string | null } | undefined;

  const itemRows = db
    .prepare(
      `SELECT ci.dish_id, ci.quantity, d.name, d.price, d.veg_type, d.jain_friendly, d.spice_level, d.allergens_json, d.prep_minutes
       FROM cart_items ci
       JOIN dishes d ON d.id = ci.dish_id
       WHERE ci.user_id = ?
       ORDER BY ci.id ASC`
    )
    .all(user.id) as Array<{
    dish_id: string;
    quantity: number;
    name: string;
    price: number;
    veg_type: string;
    jain_friendly: number;
    spice_level: number;
    allergens_json: string;
    prep_minutes: number;
  }>;

  if (!cartRow?.restaurant_id || itemRows.length === 0) {
    return {
      user_id: user.id,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      tax_amount: 0,
      delivery_fee: 0,
      total: 0,
      estimated_eta_minutes: 0,
    };
  }

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(cartRow.restaurant_id) as unknown as RestaurantRow;
  const rest = rowToRestaurant(restRow);
  const { travel_minutes } = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);

  const items: CartItemDetail[] = itemRows.map((r) => ({
    dish_id: r.dish_id,
    name: r.name,
    quantity: r.quantity,
    unit_price: r.price,
    line_total: r.price * r.quantity,
    veg_type: r.veg_type as VegType,
    jain_friendly: r.jain_friendly === 1,
    spice_level: r.spice_level,
    allergens: JSON.parse(r.allergens_json || '[]') as string[],
    prep_minutes: r.prep_minutes,
  }));

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const tax_amount = Math.round(subtotal * 0.05);
  const delivery_fee = subtotal >= 500 ? 0 : 30;
  const total = subtotal + tax_amount + delivery_fee;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));

  return {
    user_id: user.id,
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      is_open: rest.is_open,
    },
    items,
    item_count: items.reduce((sum, i) => sum + i.quantity, 0),
    subtotal,
    tax_amount,
    delivery_fee,
    total,
    estimated_eta_minutes: maxPrep + travel_minutes,
  };
}

export function addToCart(
  user: User,
  dishId: string,
  quantity = 1,
  expectedRestaurantId?: string
): CartView {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new CommerceError('INVALID_QUANTITY', 'Quantity must be between 1 and 50.');
  }

  const db = getDb();
  const dishRow = db
    .prepare('SELECT * FROM dishes WHERE id = ?')
    .get(dishId) as unknown as DishRow | undefined;
  if (!dishRow) {
    throw new CommerceError('DISH_NOT_FOUND', `Dish ${dishId} not found.`, 404);
  }
  const dish = rowToDish(dishRow);

  if (expectedRestaurantId && dish.restaurant_id !== expectedRestaurantId.trim().toUpperCase()) {
    throw new CommerceError(
      'RESTAURANT_MISMATCH',
      `Dish ${dish.name} belongs to restaurant ${dish.restaurant_id}, not ${expectedRestaurantId}.`,
      400
    );
  }

  const restRow = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(dish.restaurant_id) as unknown as RestaurantRow;
  const rest = rowToRestaurant(restRow);

  // Guardrail 1: Closed restaurant cannot take orders
  if (!rest.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${rest.name} (${rest.id}) is currently closed and cannot take orders.`,
      400,
      { restaurant_id: rest.id, restaurant_name: rest.name }
    );
  }

  // Guardrail 2: Diet compatibility in code
  const dietCheck = checkDietCompatibility(user.diet, dish);
  if (!dietCheck.ok) {
    throw new CommerceError(
      'DIET_VIOLATION',
      `Blocked: ${dish.name} (${dish.id}) — ${dietCheck.reason}`,
      400,
      { dish_id: dish.id, user_diet: user.diet, dish_veg_type: dish.veg_type }
    );
  }

  // Guardrail 3: Allergen check in code
  const conflicts = findAllergenConflicts(user.allergens, dish.allergens);
  if (conflicts.length > 0) {
    const alternatives = (
      db
        .prepare('SELECT * FROM dishes WHERE restaurant_id = ?')
        .all(rest.id) as unknown as DishRow[]
    )
      .map(rowToDish)
      .filter(
        (d) =>
          d.id !== dish.id &&
          checkDietCompatibility(user.diet, d).ok &&
          findAllergenConflicts(user.allergens, d.allergens).length === 0
      )
      .slice(0, 3)
      .map((d) => ({ id: d.id, name: d.name, price: d.price }));

    throw new CommerceError(
      'ALLERGEN_VIOLATION',
      `Blocked: ${dish.name} (${dish.id}) contains allergen(s): ${conflicts.join(', ')}.`,
      400,
      { dish_id: dish.id, conflicts, safe_alternatives: alternatives }
    );
  }

  // Guardrail 4: Single-restaurant cart rule
  const existingCart = db
    .prepare('SELECT restaurant_id FROM carts WHERE user_id = ?')
    .get(user.id) as { restaurant_id: string | null } | undefined;

  if (existingCart?.restaurant_id && existingCart.restaurant_id !== rest.id) {
    const existingItems = db
      .prepare('SELECT COUNT(*) as cnt FROM cart_items WHERE user_id = ?')
      .get(user.id) as { cnt: number };
    if (existingItems.cnt > 0) {
      throw new CommerceError(
        'DIFFERENT_RESTAURANT',
        `Your cart currently has items from restaurant ${existingCart.restaurant_id}. Clear the cart before adding from ${rest.name} (${rest.id}).`,
        409,
        { current_restaurant_id: existingCart.restaurant_id, new_restaurant_id: rest.id }
      );
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO carts (user_id, restaurant_id, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET restaurant_id = excluded.restaurant_id, updated_at = excluded.updated_at`
  ).run(user.id, rest.id, now);

  db.prepare(
    `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES (?, ?, ?)
     ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = quantity + excluded.quantity`
  ).run(user.id, dish.id, quantity);

  return viewCart(user);
}

export function updateCartItem(user: User, dishId: string, quantity: number): CartView {
  const db = getDb();
  if (quantity <= 0) {
    return removeFromCart(user, dishId);
  }
  if (quantity > 50) {
    throw new CommerceError('INVALID_QUANTITY', 'Quantity must be between 1 and 50.');
  }
  const res = db
    .prepare('UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?')
    .run(quantity, user.id, dishId);
  if (res.changes === 0) {
    throw new CommerceError('ITEM_NOT_IN_CART', `Dish ${dishId} is not in your cart.`, 404);
  }
  return viewCart(user);
}

export function removeFromCart(user: User, dishId: string): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?').run(user.id, dishId);
  const remaining = db
    .prepare('SELECT COUNT(*) as cnt FROM cart_items WHERE user_id = ?')
    .get(user.id) as { cnt: number };
  if (remaining.cnt === 0) {
    db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?').run(
      new Date().toISOString(),
      user.id
    );
  }
  return viewCart(user);
}

export function clearCart(user: User): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
  db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?').run(
    new Date().toISOString(),
    user.id
  );
  return viewCart(user);
}

function computeCartHash(cart: CartView): string {
  const payload = {
    restaurant_id: cart.restaurant?.id ?? null,
    items: [...cart.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => `${i.dish_id}:${i.quantity}`),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function previewOrder(user: User): OrderPreview {
  const db = getDb();
  const cart = viewCart(user);
  if (!cart.restaurant || cart.items.length === 0) {
    throw new CommerceError('EMPTY_CART', 'Your cart is empty. Add items before previewing.');
  }

  if (!cart.restaurant.is_open) {
    throw new CommerceError(
      'RESTAURANT_CLOSED',
      `${cart.restaurant.name} is currently closed and cannot accept orders.`
    );
  }

  // Re-verify every item against user's profile guardrails
  for (const item of cart.items) {
    const dietCheck = checkDietCompatibility(user.diet, item);
    if (!dietCheck.ok) {
      throw new CommerceError('DIET_VIOLATION', `${item.name}: ${dietCheck.reason}`);
    }
    const conflicts = findAllergenConflicts(user.allergens, item.allergens);
    if (conflicts.length > 0) {
      throw new CommerceError(
        'ALLERGEN_VIOLATION',
        `${item.name} contains allergen(s): ${conflicts.join(', ')}.`
      );
    }
  }

  const requiresHighValueConfirm = cart.total > HIGH_VALUE_THRESHOLD;
  const exceedsBudget = cart.total > user.budget;
  const warnings: string[] = [];
  if (requiresHighValueConfirm) {
    warnings.push(
      `Order total ₹${cart.total} exceeds ₹${HIGH_VALUE_THRESHOLD}. Explicit high-value confirmation is required.`
    );
  } else if (exceedsBudget) {
    warnings.push(`Order total ₹${cart.total} exceeds your default budget of ₹${user.budget}.`);
  }

  const confirmationId = `CONF-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
  const cartHash = computeCartHash(cart);

  db.prepare(
    `INSERT INTO order_confirmations
     (id, user_id, cart_hash, restaurant_id, subtotal, delivery_fee, total, eta_minutes, requires_high_value_confirm, high_value_confirmed, expires_at, used, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
  ).run(
    confirmationId,
    user.id,
    cartHash,
    cart.restaurant.id,
    cart.subtotal,
    cart.delivery_fee,
    cart.total,
    cart.estimated_eta_minutes,
    requiresHighValueConfirm ? 1 : 0,
    expiresAt,
    now.toISOString()
  );

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt,
    restaurant_id: cart.restaurant.id,
    restaurant_name: cart.restaurant.name,
    delivery_address: user.address,
    items: cart.items,
    subtotal: cart.subtotal,
    tax_amount: cart.tax_amount,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    exceeds_budget: exceedsBudget,
    user_budget: user.budget,
    requires_high_value_confirm: requiresHighValueConfirm,
    warnings,
  };
}

export function placeOrder(
  user: User,
  confirmationId: string,
  highValueConfirmed = false,
  paymentOptions?: {
    payment_id?: string;
    payment_method?: PaymentMethod;
    payment_provider?: string;
  }
): Order {
  if (!confirmationId || typeof confirmationId !== 'string') {
    throw new CommerceError(
      'CONFIRMATION_REQUIRED',
      'place_order requires a valid confirmation_id from preview_order.',
      400
    );
  }

  const db = getDb();
  const conf = db
    .prepare('SELECT * FROM order_confirmations WHERE id = ? AND user_id = ?')
    .get(confirmationId.trim(), user.id) as
    | {
        id: string;
        user_id: string;
        cart_hash: string;
        restaurant_id: string;
        subtotal: number;
        delivery_fee: number;
        total: number;
        eta_minutes: number;
        requires_high_value_confirm: number;
        expires_at: string;
        used: number;
      }
    | undefined;

  if (!conf) {
    throw new CommerceError(
      'INVALID_CONFIRMATION_ID',
      'Confirmation ID is invalid or does not belong to this user.',
      400
    );
  }
  if (conf.used === 1) {
    throw new CommerceError(
      'CONFIRMATION_ALREADY_USED',
      'This confirmation ID has already been used.',
      400
    );
  }
  if (new Date(conf.expires_at).getTime() < Date.now()) {
    throw new CommerceError(
      'CONFIRMATION_EXPIRED',
      'Confirmation ID has expired. Please run preview_order again.',
      400
    );
  }

  const cart = viewCart(user);
  if (!cart.restaurant || cart.items.length === 0) {
    throw new CommerceError('EMPTY_CART', 'Cart is empty.', 400);
  }
  if (!cart.restaurant.is_open) {
    throw new CommerceError('RESTAURANT_CLOSED', `${cart.restaurant.name} is closed.`, 400);
  }
  if (computeCartHash(cart) !== conf.cart_hash) {
    throw new CommerceError(
      'CART_MODIFIED',
      'Cart was modified after preview_order. Please run preview_order again.',
      409
    );
  }

  if (conf.requires_high_value_confirm === 1 && !highValueConfirmed) {
    throw new CommerceError(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Order total ₹${conf.total} exceeds ₹${HIGH_VALUE_THRESHOLD}. User must explicitly confirm high-value order (high_value_confirmed=true).`,
      400,
      { total: conf.total, threshold: HIGH_VALUE_THRESHOLD }
    );
  }

  let paymentMethod: PaymentMethod = paymentOptions?.payment_method ?? 'COD';
  let paymentProvider = paymentOptions?.payment_provider ?? 'Cash on Delivery';
  let paymentStatus: PaymentStatus = 'PAY_ON_DELIVERY';
  let paymentId: string | null = paymentOptions?.payment_id ?? null;
  let refundStatus: RefundStatus = 'NOT_APPLICABLE';

  if (paymentId) {
    const payRow = db
      .prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?')
      .get(paymentId, user.id) as
      | {
          id: string;
          confirmation_id: string;
          method: string;
          provider: string;
          status: string;
        }
      | undefined;
    if (!payRow) {
      throw new CommerceError('PAYMENT_NOT_FOUND', `Payment ${paymentId} not found.`, 404);
    }
    if (payRow.confirmation_id !== conf.id) {
      throw new CommerceError('PAYMENT_MISMATCH', 'Payment does not match this order preview.', 400);
    }
    paymentMethod = payRow.method as PaymentMethod;
    paymentProvider = payRow.provider;
    if (payRow.status === 'FAILED') {
      throw new CommerceError(
        'PAYMENT_NOT_VERIFIED',
        `Payment (${paymentMethod}) failed. Please retry payment before placing order.`,
        402
      );
    }
    // Free UPI QR/link payments without bank verification remain PENDING (never falsely marked PAID)
    paymentStatus = payRow.status as PaymentStatus;
    refundStatus = paymentMethod === 'COD' ? 'NOT_APPLICABLE' : paymentStatus === 'PAID' ? 'NONE' : 'NONE';
  }

  const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const initialHistory: OrderStatusEvent[] = [
    {
      status: 'PLACED',
      timestamp: now,
      message: 'Order placed and awaiting restaurant acceptance.',
    },
  ];

  const restCoords = db
    .prepare('SELECT lat, lng FROM restaurants WHERE id = ?')
    .get(cart.restaurant.id) as { lat: number; lng: number } | undefined;
  const distKm = restCoords
    ? Math.round(haversineKm(user.lat, user.lng, restCoords.lat, restCoords.lng) * 10) / 10
    : 0;

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE order_confirmations SET used = 1 WHERE id = ?').run(conf.id);
    if (paymentId) {
      db.prepare('UPDATE payments SET order_id = ?, updated_at = ? WHERE id = ?').run(
        orderId,
        now,
        paymentId
      );
    }
    db.prepare(
      `INSERT INTO orders (
        id, user_id, restaurant_id, restaurant_name, items_json,
        subtotal, tax_amount, delivery_fee, total, status, status_history_json,
        delivery_address, restaurant_lat, restaurant_lng, delivery_lat, delivery_lng, distance_km,
        eta_minutes, confirmation_id,
        payment_method, payment_provider, payment_status, payment_id, refund_status,
        created_at, updated_at
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      orderId,
      user.id,
      cart.restaurant.id,
      cart.restaurant.name,
      JSON.stringify(cart.items),
      cart.subtotal,
      cart.tax_amount,
      cart.delivery_fee,
      cart.total,
      JSON.stringify(initialHistory),
      user.address,
      restCoords?.lat ?? null,
      restCoords?.lng ?? null,
      user.lat,
      user.lng,
      distKm,
      cart.estimated_eta_minutes,
      conf.id,
      paymentMethod,
      paymentProvider,
      paymentStatus,
      paymentId,
      refundStatus,
      now,
      now
    );
    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?').run(
      now,
      user.id
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const order = trackOrder(user, orderId);
  orderEvents.emit('order_update', order);
  return order;
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items_json: string;
  subtotal: number;
  tax_amount?: number;
  delivery_fee: number;
  total: number;
  status: string;
  status_history_json?: string;
  delivery_address: string;
  restaurant_lat?: number | null;
  restaurant_lng?: number | null;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  driver_lat?: number | null;
  driver_lng?: number | null;
  driver_location_mode?: string | null;
  driver_updated_at?: string | null;
  distance_km?: number | null;
  eta_minutes: number;
  confirmation_id: string;
  payment_method?: string;
  payment_provider?: string;
  payment_status?: string;
  payment_id?: string | null;
  refund_status?: string;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  delivered_at?: string | null;
  created_at: string;
  updated_at: string;
}

function rowToOrder(r: OrderRow): Order {
  const tax_amount = r.tax_amount ?? Math.max(0, r.total - r.subtotal - r.delivery_fee);
  const parsedHistory = JSON.parse(r.status_history_json || '[]') as OrderStatusEvent[];
  return {
    id: r.id,
    user_id: r.user_id,
    restaurant_id: r.restaurant_id,
    restaurant_name: r.restaurant_name,
    items: JSON.parse(r.items_json || '[]') as CartItemDetail[],
    subtotal: r.subtotal,
    tax_amount,
    delivery_fee: r.delivery_fee,
    total: r.total,
    status: r.status as OrderStatus,
    status_history:
      parsedHistory.length > 0
        ? parsedHistory
        : [{ status: r.status as OrderStatus, timestamp: r.updated_at, message: `Order ${r.status}` }],
    delivery_address: r.delivery_address,
    restaurant_lat: r.restaurant_lat ?? undefined,
    restaurant_lng: r.restaurant_lng ?? undefined,
    delivery_lat: r.delivery_lat ?? undefined,
    delivery_lng: r.delivery_lng ?? undefined,
    driver_lat: r.driver_lat ?? undefined,
    driver_lng: r.driver_lng ?? undefined,
    driver_location_mode: (r.driver_location_mode as 'none' | 'gps' | 'simulated') ?? 'none',
    driver_updated_at: r.driver_updated_at ?? null,
    distance_km: r.distance_km ?? undefined,
    eta_minutes: r.eta_minutes,
    confirmation_id: r.confirmation_id,
    payment_method: (r.payment_method as PaymentMethod) ?? 'COD',
    payment_provider: r.payment_provider ?? 'Cash on Delivery',
    payment_status: (r.payment_status as PaymentStatus) ?? 'PENDING_COD',
    payment_id: r.payment_id ?? null,
    refund_status: (r.refund_status as RefundStatus) ?? 'NOT_APPLICABLE',
    cancel_reason: r.cancel_reason ?? null,
    cancelled_at: r.cancelled_at ?? null,
    delivered_at: r.delivered_at ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function trackOrder(user: User, orderId: string): Order {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, user.id) as unknown as OrderRow | undefined;
  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order ${orderId} not found.`, 404);
  }
  return rowToOrder(row);
}

export function listOrders(user: User, limit = 100): Order[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(user.id, limit) as unknown as OrderRow[];
  return rows.map(rowToOrder);
}

export function cancelOrder(user: User, orderId: string, reason = 'Cancelled by customer'): Order {
  const order = trackOrder(user, orderId);
  if (order.status === 'OUT_FOR_DELIVERY' || order.status === 'DELIVERED') {
    throw new CommerceError(
      'CANNOT_CANCEL',
      `Order ${orderId} is already ${order.status} and cannot be cancelled.`
    );
  }
  if (order.status === 'CANCELLED') {
    return order;
  }

  const db = getDb();
  const now = new Date().toISOString();
  const history = [
    ...order.status_history,
    { status: 'CANCELLED' as OrderStatus, timestamp: now, message: reason },
  ];

  let newPaymentStatus = order.payment_status;
  let newRefundStatus = order.refund_status;
  if (order.payment_status === 'PAID') {
    newPaymentStatus = 'REFUNDED';
    newRefundStatus = 'REFUNDED';
  } else if (order.payment_method === 'COD') {
    newRefundStatus = 'NOT_APPLICABLE';
  }

  db.prepare(
    `UPDATE orders
     SET status = 'CANCELLED', status_history_json = ?, payment_status = ?, refund_status = ?, cancel_reason = ?, cancelled_at = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(
    JSON.stringify(history),
    newPaymentStatus,
    newRefundStatus,
    reason,
    now,
    now,
    orderId,
    user.id
  );

  if (order.payment_id && newPaymentStatus === 'REFUNDED') {
    db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?').run(
      'REFUNDED',
      now,
      order.payment_id
    );
  }

  const updated = trackOrder(user, orderId);
  if (updated.status === 'CANCELLED') {
    recordRestaurantAdminHistory(updated.id, now);
  }
  orderEvents.emit('order_update', updated);
  return updated;
}

export function updateOrderDriverLocation(
  user: User,
  orderId: string,
  lat: number,
  lng: number,
  mode: 'gps' | 'simulated' = 'gps'
): Order {
  const order = trackOrder(user, orderId);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new CommerceError('INVALID_COORDINATES', 'Valid lat and lng coordinates are required.');
  }

  const destLat = order.delivery_lat ?? user.lat;
  const destLng = order.delivery_lng ?? user.lng;
  const remainingKm = Math.round(haversineKm(lat, lng, destLat, destLng) * 10) / 10;
  const newEta = Math.max(2, Math.round(remainingKm * 2.5));
  const now = new Date().toISOString();

  const db = getDb();
  db.prepare(
    `UPDATE orders
     SET driver_lat = ?, driver_lng = ?, driver_location_mode = ?, driver_updated_at = ?, distance_km = ?, eta_minutes = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`
  ).run(lat, lng, mode, now, remainingKm, newEta, now, orderId, user.id);

  const updated = trackOrder(user, orderId);
  orderEvents.emit('order_update', updated);
  return updated;
}

export function simulateDriverStep(user: User, orderId: string): Order {
  const order = trackOrder(user, orderId);
  const startLat = order.driver_lat ?? order.restaurant_lat ?? user.lat;
  const startLng = order.driver_lng ?? order.restaurant_lng ?? user.lng;
  const destLat = order.delivery_lat ?? user.lat;
  const destLng = order.delivery_lng ?? user.lng;

  // Move 35% closer along the route toward destination
  const nextLat = startLat + (destLat - startLat) * 0.35;
  const nextLng = startLng + (destLng - startLng) * 0.35;
  return updateOrderDriverLocation(user, orderId, nextLat, nextLng, 'simulated');
}

export function listRestaurantOrdersForOwner(restaurantId: string, limit = 200): Order[] {
  if (!restaurantId) return [];
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(restaurantId, limit) as unknown as OrderRow[];
  return rows.map(rowToOrder);
}

const VALID_RESTAURANT_NEXT: Record<string, OrderStatus[]> = {
  ACCEPTED: ['PREPARING'],
  PREPARING: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED'],
};

export function updateOrderStatusByRestaurant(
  orderId: string,
  nextStatus: OrderStatus,
  restaurantId: string
): Order {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(orderId) as unknown as OrderRow | undefined;

  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order ${orderId} not found.`, 404);
  }
  if (row.restaurant_id !== restaurantId) {
    throw new CommerceError(
      'FORBIDDEN_RESTAURANT',
      `Order ${orderId} belongs to ${row.restaurant_id}, not ${restaurantId}.`,
      403
    );
  }
  const allowed = VALID_RESTAURANT_NEXT[row.status] ?? [];
  if (!allowed.includes(nextStatus)) {
    throw new CommerceError(
      'INVALID_STATUS_TRANSITION',
      `Cannot transition order ${orderId} from ${row.status} to ${nextStatus}.`
    );
  }

  const now = new Date().toISOString();
  const currentOrder = rowToOrder(row);
  const msgMap: Record<string, string> = {
    PREPARING: 'Chef is preparing your food.',
    OUT_FOR_DELIVERY: 'Delivery partner picked up your order.',
    DELIVERED: 'Delivered successfully. Enjoy your meal!',
  };
  const history = [
    ...currentOrder.status_history,
    { status: nextStatus, timestamp: now, message: msgMap[nextStatus] ?? `Order ${nextStatus}` },
  ];
  const nextPayStatus =
    nextStatus === 'DELIVERED' && currentOrder.payment_method === 'COD'
      ? 'COLLECTED'
      : currentOrder.payment_status;
  const deliveredAt = nextStatus === 'DELIVERED' ? now : currentOrder.delivered_at ?? null;

  db.prepare(
    'UPDATE orders SET status = ?, status_history_json = ?, payment_status = ?, delivered_at = ?, updated_at = ? WHERE id = ?'
  ).run(nextStatus, JSON.stringify(history), nextPayStatus, deliveredAt, now, orderId);

  const updated = rowToOrder({
    ...row,
    status: nextStatus,
    status_history_json: JSON.stringify(history),
    payment_status: nextPayStatus,
    delivered_at: deliveredAt,
    updated_at: now,
  });
  recordRestaurantAdminHistory(orderId, now);
  orderEvents.emit('order_update', updated);
  return updated;
}

export function acceptOrderByRestaurant(orderId: string, restaurantId: string): Order {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(orderId) as unknown as OrderRow | undefined;

  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order ${orderId} not found.`, 404);
  }
  if (row.restaurant_id !== restaurantId) {
    throw new CommerceError(
      'FORBIDDEN_RESTAURANT',
      `Order ${orderId} belongs to ${row.restaurant_id}, not ${restaurantId}.`,
      403
    );
  }
  if (row.status !== 'PLACED') {
    throw new CommerceError(
      'INVALID_STATUS_TRANSITION',
      `Order ${orderId} is ${row.status}; only PLACED orders can be accepted by the restaurant.`
    );
  }
  const now = new Date().toISOString();
  const existingOrder = rowToOrder(row);
  const history = [
    ...existingOrder.status_history,
    { status: 'ACCEPTED' as OrderStatus, timestamp: now, message: 'Restaurant accepted your order.' },
  ];
  db.prepare('UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ?').run(
    'ACCEPTED',
    JSON.stringify(history),
    now,
    orderId
  );
  const updated = rowToOrder({
    ...row,
    status: 'ACCEPTED',
    status_history_json: JSON.stringify(history),
    updated_at: now,
  });
  recordRestaurantAdminHistory(orderId, now);
  orderEvents.emit('order_update', updated);
  return updated;
}

export function rejectOrderByRestaurant(
  orderId: string,
  reason = 'Rejected by restaurant',
  restaurantId: string
): Order {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(orderId) as unknown as OrderRow | undefined;

  if (!row) {
    throw new CommerceError('ORDER_NOT_FOUND', `Order ${orderId} not found.`, 404);
  }
  if (row.restaurant_id !== restaurantId) {
    throw new CommerceError(
      'FORBIDDEN_RESTAURANT',
      `Order ${orderId} belongs to ${row.restaurant_id}, not ${restaurantId}.`,
      403
    );
  }
  if (row.status !== 'PLACED') {
    throw new CommerceError(
      'INVALID_STATUS_TRANSITION',
      `Order ${orderId} is ${row.status}; only PLACED orders can be rejected.`
    );
  }

  const now = new Date().toISOString();
  const existingOrder = rowToOrder(row);
  const history = [
    ...existingOrder.status_history,
    { status: 'REJECTED' as OrderStatus, timestamp: now, message: reason },
  ];

  const newPayStatus = existingOrder.payment_status === 'PAID' ? 'REFUNDED' : existingOrder.payment_status;
  const newRefundStatus =
    existingOrder.payment_status === 'PAID'
      ? 'REFUNDED'
      : existingOrder.payment_method === 'COD'
      ? 'NOT_APPLICABLE'
      : 'NONE';

  db.prepare(
    `UPDATE orders SET status = 'REJECTED', status_history_json = ?, payment_status = ?, refund_status = ?, cancel_reason = ?, cancelled_at = ?, updated_at = ? WHERE id = ?`
  ).run(JSON.stringify(history), newPayStatus, newRefundStatus, reason, now, now, orderId);

  if (existingOrder.payment_id && newPayStatus === 'REFUNDED') {
    db.prepare('UPDATE payments SET status = ?, updated_at = ? WHERE id = ?').run(
      'REFUNDED',
      now,
      existingOrder.payment_id
    );
  }

  const updated = rowToOrder({
    ...row,
    status: 'REJECTED',
    status_history_json: JSON.stringify(history),
    payment_status: newPayStatus,
    refund_status: newRefundStatus,
    cancel_reason: reason,
    cancelled_at: now,
    updated_at: now,
  });
  recordRestaurantAdminHistory(orderId, now);
  orderEvents.emit('order_update', updated);
  return updated;
}

const STATUS_PROGRESSION: Record<string, { next: OrderStatus; message: string }> = {
  PLACED: { next: 'ACCEPTED', message: 'Restaurant automatically accepted your order.' },
  ACCEPTED: { next: 'PREPARING', message: 'Chef is preparing your food.' },
  PREPARING: { next: 'OUT_FOR_DELIVERY', message: 'Delivery partner picked up your order.' },
  OUT_FOR_DELIVERY: { next: 'DELIVERED', message: 'Delivered successfully. Enjoy your meal!' },
};

export function advanceOrderStatuses(minAgeMs = 8000): Order[] {
  const db = getDb();
  const cutoff = new Date(Date.now() - minAgeMs).toISOString();
  const autoAccept = process.env.AUTO_ACCEPT_ORDERS === 'true';
  const statuses = autoAccept
    ? "('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')"
    : "('ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')";
  const rows = db
    .prepare(`SELECT * FROM orders WHERE status IN ${statuses} AND updated_at <= ?`)
    .all(cutoff) as unknown as OrderRow[];

  const updatedOrders: Order[] = [];
  const now = new Date().toISOString();

  for (const row of rows) {
    const step = STATUS_PROGRESSION[row.status];
    if (!step) continue;
    const currentOrder = rowToOrder(row);
    const history = [
      ...currentOrder.status_history,
      { status: step.next, timestamp: now, message: step.message },
    ];
    const nextPayStatus =
      step.next === 'DELIVERED' && currentOrder.payment_method === 'COD'
        ? 'COLLECTED'
        : currentOrder.payment_status;
    const deliveredAt = step.next === 'DELIVERED' ? now : currentOrder.delivered_at ?? null;

    // Move simulated demo driver marker when transitioning to OUT_FOR_DELIVERY
    let driverLat = currentOrder.driver_lat ?? null;
    let driverLng = currentOrder.driver_lng ?? null;
    let driverMode = currentOrder.driver_location_mode ?? 'none';
    let driverUpdatedAt = currentOrder.driver_updated_at ?? null;

    if (step.next === 'OUT_FOR_DELIVERY' && currentOrder.restaurant_lat && currentOrder.delivery_lat) {
      driverLat =
        currentOrder.restaurant_lat +
        (currentOrder.delivery_lat - currentOrder.restaurant_lat) * 0.35;
      driverLng =
        (currentOrder.restaurant_lng ?? 0) +
        ((currentOrder.delivery_lng ?? 0) - (currentOrder.restaurant_lng ?? 0)) * 0.35;
      driverMode = 'simulated';
      driverUpdatedAt = now;
    } else if (step.next === 'DELIVERED' && currentOrder.delivery_lat) {
      driverLat = currentOrder.delivery_lat;
      driverLng = currentOrder.delivery_lng ?? null;
      if (driverMode !== 'gps') driverMode = 'simulated';
      driverUpdatedAt = now;
    }

    db.prepare(
      `UPDATE orders
       SET status = ?, status_history_json = ?, payment_status = ?, delivered_at = ?,
           driver_lat = ?, driver_lng = ?, driver_location_mode = ?, driver_updated_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      step.next,
      JSON.stringify(history),
      nextPayStatus,
      deliveredAt,
      driverLat,
      driverLng,
      driverMode,
      driverUpdatedAt,
      now,
      row.id
    );
    const updated = rowToOrder({
      ...row,
      status: step.next,
      status_history_json: JSON.stringify(history),
      payment_status: nextPayStatus,
      delivered_at: deliveredAt,
      driver_lat: driverLat,
      driver_lng: driverLng,
      driver_location_mode: driverMode,
      driver_updated_at: driverUpdatedAt,
      updated_at: now,
    });
    updatedOrders.push(updated);
    if (step.next === 'ACCEPTED' || step.next === 'DELIVERED') {
      recordRestaurantAdminHistory(row.id, now);
    }
    orderEvents.emit('order_update', updated);
  }

  return updatedOrders;
}

export interface RestaurantAdminHistoryItem {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  customer_id: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  delivery_address: string;
  items: Order['items'];
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  income_amount: number;
  loss_amount: number;
  payment_method: string;
  payment_status: string;
  status: string;
  action_type: string;
  order_date: string;
  day_name: string;
  order_time: string;
  recorded_at: string;
  updated_at: string;
}

export interface RestaurantAdminDailySummary {
  date: string;
  day_name: string;
  customers_count: number;
  total_orders: number;
  approved_orders: number;
  delivered_orders: number;
  rejected_orders: number;
  cancelled_orders: number;
  total_income: number;
  total_loss: number;
  net_amount: number;
}

export interface RestaurantAdminDashboard {
  restaurant_id: string;
  today_date: string;
  today_day_name: string;
  today: RestaurantAdminDailySummary;
  overall: RestaurantAdminDailySummary;
  daily_summary: RestaurantAdminDailySummary[];
  history: RestaurantAdminHistoryItem[];
}

function formatLocalDateParts(isoString: string): {
  order_date: string;
  day_name: string;
  order_time: string;
} {
  const dt = new Date(isoString);
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const yyyy = safe.getFullYear();
  const mm = String(safe.getMonth() + 1).padStart(2, '0');
  const dd = String(safe.getDate()).padStart(2, '0');
  const order_date = `${yyyy}-${mm}-${dd}`;
  const day_name = safe.toLocaleDateString('en-IN', { weekday: 'long' });
  const order_time = safe.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
  return { order_date, day_name, order_time };
}

export function recordRestaurantAdminHistory(orderId: string, actionTimestamp?: string): void {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(orderId) as unknown as OrderRow | undefined;
  if (!row) return;
  if (row.status === 'PLACED') return;

  const userRow = db
    .prepare('SELECT name, email, phone FROM users WHERE id = ?')
    .get(row.user_id) as { name?: string; email?: string; phone?: string } | undefined;

  const isLoss = row.status === 'REJECTED' || row.status === 'CANCELLED';
  const incomeAmount = isLoss ? 0 : row.total;
  const lossAmount = isLoss ? row.total : 0;
  const actionType =
    row.status === 'DELIVERED'
      ? 'DELIVERED'
      : row.status === 'REJECTED'
      ? 'REJECTED'
      : row.status === 'CANCELLED'
      ? 'CANCELLED'
      : 'APPROVED';

  const existing = db
    .prepare('SELECT order_id, order_date, day_name, order_time, recorded_at FROM restaurant_admin_history WHERE order_id = ?')
    .get(orderId) as
    | { order_id: string; order_date: string; day_name: string; order_time: string; recorded_at: string }
    | undefined;

  const now = actionTimestamp ?? row.updated_at ?? new Date().toISOString();

  if (existing) {
    db.prepare(
      `UPDATE restaurant_admin_history
       SET customer_name = ?, customer_email = ?, customer_phone = ?, delivery_address = ?,
           income_amount = ?, loss_amount = ?, payment_method = ?, payment_status = ?,
           status = ?, action_type = ?, updated_at = ?
       WHERE order_id = ?`
    ).run(
      userRow?.name ?? 'Customer',
      userRow?.email ?? '',
      userRow?.phone ?? '',
      row.delivery_address,
      incomeAmount,
      lossAmount,
      row.payment_method ?? 'COD',
      row.payment_status ?? 'PENDING_COD',
      row.status,
      actionType,
      now,
      orderId
    );
    return;
  }

  const parsedOrder = rowToOrder(row);
  const acceptedEvent = parsedOrder.status_history.find(
    (e) => e.status === 'ACCEPTED' || e.status === 'REJECTED' || e.status === 'CANCELLED'
  );
  const recordedIso = actionTimestamp ?? acceptedEvent?.timestamp ?? row.updated_at ?? row.created_at;
  const { order_date, day_name, order_time } = formatLocalDateParts(recordedIso);

  db.prepare(
    `INSERT OR IGNORE INTO restaurant_admin_history (
      order_id, restaurant_id, restaurant_name, customer_id, customer_name, customer_email,
      customer_phone, delivery_address, items_json, subtotal, tax_amount, delivery_fee, total,
      income_amount, loss_amount, payment_method, payment_status, status, action_type,
      order_date, day_name, order_time, recorded_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.id,
    row.restaurant_id,
    row.restaurant_name,
    row.user_id,
    userRow?.name ?? 'Customer',
    userRow?.email ?? '',
    userRow?.phone ?? '',
    row.delivery_address,
    row.items_json,
    row.subtotal,
    row.tax_amount ?? 0,
    row.delivery_fee,
    row.total,
    incomeAmount,
    lossAmount,
    row.payment_method ?? 'COD',
    row.payment_status ?? 'PENDING_COD',
    row.status,
    actionType,
    order_date,
    day_name,
    order_time,
    recordedIso,
    now
  );
}

interface AdminHistoryRow {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  customer_id: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string;
  delivery_address: string;
  items_json: string;
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  income_amount: number;
  loss_amount: number;
  payment_method: string;
  payment_status: string;
  status: string;
  action_type: string;
  order_date: string;
  day_name: string;
  order_time: string;
  recorded_at: string;
  updated_at: string;
}

function summarizeHistoryRows(rows: AdminHistoryRow[], date: string, dayName: string): RestaurantAdminDailySummary {
  const uniqueCustomers = new Set<string>();
  let approved = 0;
  let delivered = 0;
  let rejected = 0;
  let cancelled = 0;
  let totalIncome = 0;
  let totalLoss = 0;

  for (const r of rows) {
    uniqueCustomers.add(r.customer_id);
    if (r.status === 'REJECTED') {
      rejected += 1;
    } else if (r.status === 'CANCELLED') {
      cancelled += 1;
    } else {
      approved += 1;
      if (r.status === 'DELIVERED') delivered += 1;
    }
    totalIncome += r.income_amount;
    totalLoss += r.loss_amount;
  }

  return {
    date,
    day_name: dayName,
    customers_count: uniqueCustomers.size,
    total_orders: rows.length,
    approved_orders: approved,
    delivered_orders: delivered,
    rejected_orders: rejected,
    cancelled_orders: cancelled,
    total_income: totalIncome,
    total_loss: totalLoss,
    net_amount: totalIncome - totalLoss,
  };
}

export function getRestaurantAdminDashboard(
  restaurantId: string,
  dateFilter?: string
): RestaurantAdminDashboard {
  const db = getDb();

  // Backfill any previously accepted/rejected/delivered/cancelled orders that are not yet recorded
  const missingOrders = db
    .prepare(
      `SELECT o.id FROM orders o
       LEFT JOIN restaurant_admin_history h ON h.order_id = o.id
       WHERE o.restaurant_id = ? AND o.status != 'PLACED' AND h.order_id IS NULL`
    )
    .all(restaurantId) as { id: string }[];
  for (const mo of missingOrders) {
    recordRestaurantAdminHistory(mo.id);
  }

  const allRows = db
    .prepare(
      `SELECT * FROM restaurant_admin_history
       WHERE restaurant_id = ?
       ORDER BY recorded_at DESC`
    )
    .all(restaurantId) as unknown as AdminHistoryRow[];

  const { order_date: todayDate, day_name: todayDayName } = formatLocalDateParts(
    new Date().toISOString()
  );

  const byDate = new Map<string, { dayName: string; rows: AdminHistoryRow[] }>();
  for (const r of allRows) {
    const existing = byDate.get(r.order_date);
    if (existing) {
      existing.rows.push(r);
    } else {
      byDate.set(r.order_date, { dayName: r.day_name, rows: [r] });
    }
  }

  const dailySummary: RestaurantAdminDailySummary[] = Array.from(byDate.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([d, group]) => summarizeHistoryRows(group.rows, d, group.dayName));

  const todayGroup = byDate.get(todayDate);
  const todaySummary = summarizeHistoryRows(todayGroup?.rows ?? [], todayDate, todayDayName);
  const overallSummary = summarizeHistoryRows(allRows, 'ALL', 'All Days');

  const filteredRows =
    dateFilter && dateFilter !== 'ALL'
      ? allRows.filter((r) => r.order_date === dateFilter)
      : allRows;

  const history: RestaurantAdminHistoryItem[] = filteredRows.map((r) => ({
    order_id: r.order_id,
    restaurant_id: r.restaurant_id,
    restaurant_name: r.restaurant_name,
    customer_id: r.customer_id,
    customer_name: r.customer_name,
    customer_email: r.customer_email,
    customer_phone: r.customer_phone,
    delivery_address: r.delivery_address,
    items: JSON.parse(r.items_json || '[]') as Order['items'],
    subtotal: r.subtotal,
    tax_amount: r.tax_amount,
    delivery_fee: r.delivery_fee,
    total: r.total,
    income_amount: r.income_amount,
    loss_amount: r.loss_amount,
    payment_method: r.payment_method,
    payment_status: r.payment_status,
    status: r.status,
    action_type: r.action_type,
    order_date: r.order_date,
    day_name: r.day_name,
    order_time: r.order_time,
    recorded_at: r.recorded_at,
    updated_at: r.updated_at,
  }));

  return {
    restaurant_id: restaurantId,
    today_date: todayDate,
    today_day_name: todayDayName,
    today: todaySummary,
    overall: overallSummary,
    daily_summary: dailySummary,
    history,
  };
}

export function startOrderSimulator(intervalMs?: number): NodeJS.Timeout {
  const ms = intervalMs ?? Number(process.env.ORDER_SIM_INTERVAL_MS ?? 8000);
  return setInterval(() => {
    try {
      advanceOrderStatuses(ms);
    } catch {
      // Ignore transient simulator errors
    }
  }, ms);
}
