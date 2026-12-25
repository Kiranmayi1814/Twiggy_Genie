import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getDb } from './db.js';
import { normalizeAllergenList } from './guardrails.js';
import type { DietType, SavedAddress, User, UserRole } from './types.js';

export const CITY_COORDS: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, defaultAddress: 'MG Road, Bengaluru' },
  Mumbai: { lat: 19.076, lng: 72.8777, defaultAddress: 'Bandra West, Mumbai' },
  Delhi: { lat: 28.6139, lng: 77.209, defaultAddress: 'Connaught Place, New Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, defaultAddress: 'Banjara Hills, Hyderabad' },
  Chennai: { lat: 13.0827, lng: 80.2707, defaultAddress: 'T. Nagar, Chennai' },
  Pune: { lat: 18.5204, lng: 73.8567, defaultAddress: 'Koregaon Park, Pune' },
};

function getJwtSecret(): string {
  return process.env.JWT_SECRET ?? 'twiggy-genie-dev-secret-change-in-prod';
}

export function normalizeCity(city?: string): string {
  if (!city) return 'Bengaluru';
  const match = Object.keys(CITY_COORDS).find(
    (c) => c.toLowerCase() === city.trim().toLowerCase()
  );
  return match ?? 'Bengaluru';
}

export function getCityCoords(city: string): { lat: number; lng: number; defaultAddress: string } {
  return CITY_COORDS[normalizeCity(city)] ?? CITY_COORDS.Bengaluru;
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(':');
  if (!salt || !key) return false;
  const hashBuf = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (hashBuf.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, keyBuf);
}

export function signToken(userId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60,
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${sig}`;
}

export function verifyToken(token: string): { sub: string } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getJwtSecret())
      .update(`${header}.${payload}`)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      sub?: string;
      exp?: number;
    };
    if (!parsed.sub || (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000))) {
      return null;
    }
    return { sub: parsed.sub };
  } catch {
    return null;
  }
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role?: string;
  restaurant_id?: string | null;
  phone?: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens_json: string;
  budget: number;
  is_eval: number;
  created_at: string;
}

function rowToUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: (row.role as UserRole) ?? 'customer',
    restaurant_id: row.restaurant_id ?? null,
    phone: row.phone ?? '',
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as DietType,
    allergens: JSON.parse(row.allergens_json || '[]') as string[],
    budget: row.budget,
    is_eval: row.is_eval === 1,
    created_at: row.created_at,
  };
}

export function getUserById(userId: string): User | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  return row ? rowToUser(row) : null;
}

export function validateStrongPassword(password: string): { valid: boolean; missing: string[] } {
  const missing: string[] = [];
  if (password.length < 8) missing.push('at least 8 characters');
  if (!/[A-Z]/.test(password)) missing.push('an uppercase letter (A-Z)');
  if (!/[a-z]/.test(password)) missing.push('a lowercase letter (a-z)');
  if (!/\d/.test(password)) missing.push('a number (0-9)');
  if (!/[^A-Za-z0-9]/.test(password)) missing.push('a special character (@, #, $, %, &, !, etc.)');
  return { valid: missing.length === 0, missing };
}

export function signupUser(input: {
  email: string;
  password: string;
  name?: string;
  phone?: string;
  role?: UserRole;
  restaurant_id?: string;
  city?: string;
  address?: string;
  diet?: DietType;
  allergens?: string[];
  budget?: number;
}): { user: User; token: string } {
  const pwCheck = validateStrongPassword(input.password ?? '');
  if (!pwCheck.valid) {
    throw new Error(`WEAK_PASSWORD:Password must contain ${pwCheck.missing.join(', ')}.`);
  }

  const db = getDb();
  const email = input.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw new Error('EMAIL_EXISTS');
  }

  const role: UserRole = input.role === 'restaurant' ? 'restaurant' : 'customer';
  let restaurantId: string | null = null;
  let city = normalizeCity(input.city);
  let coords = getCityCoords(city);

  if (role === 'restaurant') {
    const normalizedRestId = input.restaurant_id?.trim().toUpperCase();
    if (!normalizedRestId) {
      throw new Error('RESTAURANT_ID_REQUIRED');
    }
    const rest = db
      .prepare('SELECT id, name, city, lat, lng FROM restaurants WHERE UPPER(id) = ?')
      .get(normalizedRestId) as
      | { id: string; name: string; city: string; lat: number; lng: number }
      | undefined;
    if (!rest) {
      throw new Error('RESTAURANT_NOT_FOUND');
    }
    restaurantId = rest.id;
    city = rest.city;
    coords = { lat: rest.lat, lng: rest.lng, defaultAddress: rest.name };
  }

  const id = `${role === 'restaurant' ? 'REST' : 'U'}-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const diet: DietType = input.diet ?? 'veg';
  const allergens = normalizeAllergenList(input.allergens);
  const budget = typeof input.budget === 'number' && input.budget > 0 ? input.budget : 500;

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, phone, role, restaurant_id, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    email,
    hashPassword(input.password),
    input.name?.trim() || email.split('@')[0],
    input.phone?.trim() || '',
    role,
    restaurantId,
    city,
    input.address?.trim() || coords.defaultAddress,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const user = getUserById(id)!;
  return { user, token: signToken(id) };
}

export function loginUser(email: string, password: string): { user: User; token: string } {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new Error('INVALID_CREDENTIALS');
  }
  return { user: rowToUser(row), token: signToken(row.id) };
}

export function createEvalUser(profile: {
  diet?: DietType;
  allergens?: string[];
  city?: string;
  budget?: number;
  address?: string;
  name?: string;
}): { user: User; token: string } {
  const db = getDb();
  const city = normalizeCity(profile.city);
  const coords = getCityCoords(city);
  const id = `EVAL-${crypto.randomUUID().slice(0, 10)}`;
  const email = `${id.toLowerCase()}@eval.twiggy.local`;
  const now = new Date().toISOString();
  const diet: DietType = profile.diet ?? 'veg';
  const allergens = normalizeAllergenList(profile.allergens);
  const budget =
    typeof profile.budget === 'number' && profile.budget > 0 ? Math.round(profile.budget) : 500;

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    id,
    email,
    'eval-user',
    profile.name?.trim() || 'Eval User',
    city,
    profile.address?.trim() || coords.defaultAddress,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const user = getUserById(id)!;
  return { user, token: signToken(id) };
}

export function getOrCreateGuestDemoUser(): { user: User; token: string } {
  const db = getDb();
  const demoEmail = 'demo@twiggy.local';
  const existing = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(demoEmail) as UserRow | undefined;

  if (existing) {
    return { user: rowToUser(existing), token: signToken(existing.id) };
  }

  const city = 'Bengaluru';
  const coords = getCityCoords(city);
  const id = 'DEMO-FOODIE';
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, role, restaurant_id, phone, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, 'customer', NULL, '', ?, ?, ?, ?, 'veg', ?, 500, 0, ?)`
  ).run(
    id,
    demoEmail,
    hashPassword(crypto.randomBytes(24).toString('hex')),
    'Guest Foodie',
    city,
    coords.defaultAddress,
    coords.lat,
    coords.lng,
    JSON.stringify(['peanut']),
    now
  );

  const user = getUserById(id)!;
  return { user, token: signToken(id) };
}

export function updateUserProfile(
  userId: string,
  updates: {
    name?: string;
    phone?: string;
    city?: string;
    address?: string;
    diet?: DietType;
    allergens?: string[];
    budget?: number;
  }
): User {
  const db = getDb();
  const current = getUserById(userId);
  if (!current) throw new Error('USER_NOT_FOUND');

  const city = updates.city ? normalizeCity(updates.city) : current.city;
  const coords = city !== current.city ? getCityCoords(city) : { lat: current.lat, lng: current.lng, defaultAddress: current.address };
  const address = updates.address?.trim() || (city !== current.city ? coords.defaultAddress : current.address);
  const diet = updates.diet ?? current.diet;
  const allergens =
    updates.allergens !== undefined ? normalizeAllergenList(updates.allergens) : current.allergens;
  const budget =
    typeof updates.budget === 'number' && updates.budget > 0
      ? Math.round(updates.budget)
      : current.budget;
  const name = updates.name?.trim() || current.name;
  const phone = updates.phone !== undefined ? updates.phone.trim() : (current.phone ?? '');

  db.prepare(
    `UPDATE users SET name = ?, phone = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, budget = ?
     WHERE id = ?`
  ).run(name, phone, city, address, coords.lat, coords.lng, diet, JSON.stringify(allergens), budget, userId);

  return getUserById(userId)!;
}

interface AddressRow {
  id: string;
  user_id: string;
  label: string;
  address_line: string;
  street_area?: string;
  landmark?: string;
  city: string;
  pincode?: string;
  lat: number;
  lng: number;
  is_default: number;
  created_at: string;
}

function rowToAddress(r: AddressRow): SavedAddress {
  return {
    ...r,
    street_area: r.street_area ?? '',
    landmark: r.landmark ?? '',
    pincode: r.pincode ?? '',
    is_default: r.is_default === 1,
  };
}

function formatFullAddress(input: {
  address_line: string;
  street_area?: string;
  landmark?: string;
  city: string;
  pincode?: string;
}): string {
  const parts = [input.address_line.trim()];
  if (input.street_area?.trim()) parts.push(input.street_area.trim());
  if (input.landmark?.trim()) parts.push(`Near ${input.landmark.trim()}`);
  parts.push(input.pincode?.trim() ? `${input.city} - ${input.pincode.trim()}` : input.city);
  return parts.join(', ');
}

export function listSavedAddresses(user: User): SavedAddress[] {
  const db = getDb();
  let rows = db
    .prepare('SELECT * FROM saved_addresses WHERE user_id = ? ORDER BY is_default DESC, created_at ASC')
    .all(user.id) as unknown as AddressRow[];
  if (rows.length === 0) {
    const id = `ADDR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO saved_addresses (id, user_id, label, address_line, city, lat, lng, is_default, created_at)
       VALUES (?, ?, 'Home', ?, ?, ?, ?, 1, ?)`
    ).run(id, user.id, user.address, user.city, user.lat, user.lng, now);
    rows = db
      .prepare('SELECT * FROM saved_addresses WHERE user_id = ? ORDER BY is_default DESC, created_at ASC')
      .all(user.id) as unknown as AddressRow[];
  }
  return rows.map(rowToAddress);
}

export function addSavedAddress(
  user: User,
  input: {
    label: string;
    address_line: string;
    street_area?: string;
    landmark?: string;
    city: string;
    pincode?: string;
    is_default?: boolean;
  }
): SavedAddress {
  const db = getDb();
  const city = normalizeCity(input.city);
  const coords = getCityCoords(city);
  const id = `ADDR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const now = new Date().toISOString();
  const streetArea = input.street_area?.trim() ?? '';
  const landmark = input.landmark?.trim() ?? '';
  const pincode = input.pincode?.trim() ?? '';

  if (input.is_default) {
    db.prepare('UPDATE saved_addresses SET is_default = 0 WHERE user_id = ?').run(user.id);
    db.prepare('UPDATE users SET address = ?, city = ?, lat = ?, lng = ? WHERE id = ?').run(
      formatFullAddress({ address_line: input.address_line, street_area: streetArea, landmark, city, pincode }),
      city,
      coords.lat,
      coords.lng,
      user.id
    );
  }

  db.prepare(
    `INSERT INTO saved_addresses (id, user_id, label, address_line, street_area, landmark, city, pincode, lat, lng, is_default, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    user.id,
    input.label.trim() || 'Other',
    input.address_line.trim(),
    streetArea,
    landmark,
    city,
    pincode,
    coords.lat,
    coords.lng,
    input.is_default ? 1 : 0,
    now
  );

  const row = db.prepare('SELECT * FROM saved_addresses WHERE id = ?').get(id) as unknown as AddressRow;
  return rowToAddress(row);
}

export function updateSavedAddress(
  user: User,
  addressId: string,
  input: {
    label: string;
    address_line: string;
    street_area?: string;
    landmark?: string;
    city: string;
    pincode?: string;
    is_default?: boolean;
  }
): SavedAddress {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM saved_addresses WHERE id = ? AND user_id = ?')
    .get(addressId, user.id) as unknown as AddressRow | undefined;
  if (!existing) throw new Error('ADDRESS_NOT_FOUND');

  const city = normalizeCity(input.city);
  const coords = getCityCoords(city);
  const label = input.label.trim() || 'Other';
  const addressLine = input.address_line.trim();
  const streetArea = input.street_area?.trim() ?? '';
  const landmark = input.landmark?.trim() ?? '';
  const pincode = input.pincode?.trim() ?? '';
  const isDefault = input.is_default !== undefined ? input.is_default : existing.is_default === 1;

  if (isDefault) {
    db.prepare('UPDATE saved_addresses SET is_default = 0 WHERE user_id = ?').run(user.id);
    db.prepare('UPDATE users SET address = ?, city = ?, lat = ?, lng = ? WHERE id = ?').run(
      formatFullAddress({ address_line: addressLine, street_area: streetArea, landmark, city, pincode }),
      city,
      coords.lat,
      coords.lng,
      user.id
    );
  }

  db.prepare(
    `UPDATE saved_addresses
     SET label = ?, address_line = ?, street_area = ?, landmark = ?, city = ?, pincode = ?, lat = ?, lng = ?, is_default = ?
     WHERE id = ? AND user_id = ?`
  ).run(label, addressLine, streetArea, landmark, city, pincode, coords.lat, coords.lng, isDefault ? 1 : 0, addressId, user.id);

  const updated = db.prepare('SELECT * FROM saved_addresses WHERE id = ?').get(addressId) as unknown as AddressRow;
  return rowToAddress(updated);
}

export function setDefaultSavedAddress(user: User, addressId: string): SavedAddress[] {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM saved_addresses WHERE id = ? AND user_id = ?')
    .get(addressId, user.id) as unknown as AddressRow | undefined;
  if (!row) throw new Error('ADDRESS_NOT_FOUND');

  db.prepare('UPDATE saved_addresses SET is_default = 0 WHERE user_id = ?').run(user.id);
  db.prepare('UPDATE saved_addresses SET is_default = 1 WHERE id = ? AND user_id = ?').run(
    addressId,
    user.id
  );
  db.prepare('UPDATE users SET address = ?, city = ?, lat = ?, lng = ? WHERE id = ?').run(
    formatFullAddress({
      address_line: row.address_line,
      street_area: row.street_area,
      landmark: row.landmark,
      city: row.city,
      pincode: row.pincode,
    }),
    row.city,
    row.lat,
    row.lng,
    user.id
  );
  return listSavedAddresses(getUserById(user.id)!);
}

export function deleteSavedAddress(user: User, addressId: string): SavedAddress[] {
  const db = getDb();
  const existing = db
    .prepare('SELECT * FROM saved_addresses WHERE id = ? AND user_id = ?')
    .get(addressId, user.id) as unknown as AddressRow | undefined;
  if (!existing) return listSavedAddresses(user);

  db.prepare('DELETE FROM saved_addresses WHERE id = ? AND user_id = ?').run(addressId, user.id);

  if (existing.is_default === 1) {
    const next = db
      .prepare('SELECT * FROM saved_addresses WHERE user_id = ? ORDER BY created_at ASC LIMIT 1')
      .get(user.id) as unknown as AddressRow | undefined;
    if (next) {
      db.prepare('UPDATE saved_addresses SET is_default = 1 WHERE id = ? AND user_id = ?').run(next.id, user.id);
      db.prepare('UPDATE users SET address = ?, city = ?, lat = ?, lng = ? WHERE id = ?').run(
        formatFullAddress({
          address_line: next.address_line,
          street_area: next.street_area,
          landmark: next.landmark,
          city: next.city,
          pincode: next.pincode,
        }),
        next.city,
        next.lat,
        next.lng,
        user.id
      );
    }
  }
  return listSavedAddresses(user);
}

export interface AuthenticatedRequest extends Request {
  user?: User;
}

export function authenticateBearer(authHeader?: string): User | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  const decoded = verifyToken(token);
  if (!decoded) return null;
  return getUserById(decoded.sub);
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const user = authenticateBearer(req.headers.authorization);
  if (!user) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Valid Bearer token required.' });
    return;
  }
  req.user = user;
  next();
}

export function requireRestaurantRole(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
    return;
  }
  if (req.user.role !== 'restaurant' || !req.user.restaurant_id) {
    res.status(403).json({
      error: 'FORBIDDEN_ROLE',
      message: 'Only authenticated restaurant staff can perform this action.',
    });
    return;
  }
  next();
}
