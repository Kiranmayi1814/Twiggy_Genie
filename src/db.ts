import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Dish, Restaurant } from './types.js';

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    return initDb();
  }
  return dbInstance;
}

export function initDb(dbPath?: string): DatabaseSync {
  const resolvedPath =
    dbPath ?? process.env.DB_PATH ?? path.resolve(process.cwd(), 'twiggy_genie.db');

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA cache_size = -16000;');
  db.exec('PRAGMA temp_store = MEMORY;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'customer',
      restaurant_id TEXT,
      phone TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL,
      address TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      diet TEXT NOT NULL DEFAULT 'veg',
      allergens_json TEXT NOT NULL DEFAULT '[]',
      budget INTEGER NOT NULL DEFAULT 500,
      is_eval INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved_addresses (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      label TEXT NOT NULL,
      address_line TEXT NOT NULL,
      street_area TEXT NOT NULL DEFAULT '',
      landmark TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL,
      pincode TEXT NOT NULL DEFAULT '',
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      confirmation_id TEXT NOT NULL,
      order_id TEXT,
      amount INTEGER NOT NULL,
      method TEXT NOT NULL,
      provider TEXT NOT NULL,
      status TEXT NOT NULL,
      gateway_order_id TEXT,
      failure_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT NOT NULL,
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      rating REAL NOT NULL,
      open_hours TEXT NOT NULL,
      is_open INTEGER NOT NULL,
      price_band INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL,
      spice_level INTEGER NOT NULL,
      allergens_json TEXT NOT NULL DEFAULT '[]',
      price INTEGER NOT NULL,
      prep_minutes INTEGER NOT NULL,
      rating REAL NOT NULL,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
    );

    CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
    CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants(city, is_open);
    CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
    CREATE INDEX IF NOT EXISTS idx_dishes_filters ON dishes(restaurant_id, veg_type, jain_friendly, price, rating);

    CREATE TABLE IF NOT EXISTS carts (
      user_id TEXT PRIMARY KEY,
      restaurant_id TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
    );

    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      UNIQUE(user_id, dish_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (dish_id) REFERENCES dishes(id)
    );

    CREATE TABLE IF NOT EXISTS order_confirmations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      cart_hash TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      delivery_fee INTEGER NOT NULL,
      total INTEGER NOT NULL,
      eta_minutes INTEGER NOT NULL,
      requires_high_value_confirm INTEGER NOT NULL DEFAULT 0,
      high_value_confirmed INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      restaurant_name TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      tax_amount INTEGER NOT NULL DEFAULT 0,
      delivery_fee INTEGER NOT NULL,
      total INTEGER NOT NULL,
      status TEXT NOT NULL,
      status_history_json TEXT NOT NULL DEFAULT '[]',
      delivery_address TEXT NOT NULL,
      restaurant_lat REAL,
      restaurant_lng REAL,
      delivery_lat REAL,
      delivery_lng REAL,
      driver_lat REAL,
      driver_lng REAL,
      driver_location_mode TEXT NOT NULL DEFAULT 'none',
      driver_updated_at TEXT,
      distance_km REAL,
      eta_minutes INTEGER NOT NULL,
      confirmation_id TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'COD',
      payment_provider TEXT NOT NULL DEFAULT 'Cash on Delivery',
      payment_status TEXT NOT NULL DEFAULT 'PENDING_COD',
      payment_id TEXT,
      refund_status TEXT NOT NULL DEFAULT 'NONE',
      cancel_reason TEXT,
      cancelled_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_orders_restaurant ON orders(restaurant_id, created_at);

    CREATE TABLE IF NOT EXISTS restaurant_admin_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT UNIQUE NOT NULL,
      restaurant_id TEXT NOT NULL,
      restaurant_name TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL DEFAULT '',
      customer_phone TEXT NOT NULL DEFAULT '',
      delivery_address TEXT NOT NULL,
      items_json TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      tax_amount INTEGER NOT NULL DEFAULT 0,
      delivery_fee INTEGER NOT NULL,
      total INTEGER NOT NULL,
      income_amount INTEGER NOT NULL DEFAULT 0,
      loss_amount INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL,
      payment_status TEXT NOT NULL,
      status TEXT NOT NULL,
      action_type TEXT NOT NULL,
      order_date TEXT NOT NULL,
      day_name TEXT NOT NULL,
      order_time TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
    );

    CREATE INDEX IF NOT EXISTS idx_admin_history_rest_date ON restaurant_admin_history(restaurant_id, order_date);

    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      messages_json TEXT NOT NULL DEFAULT '[]',
      pending_confirmation_id TEXT,
      pending_high_value INTEGER NOT NULL DEFAULT 0,
      last_restaurant_id TEXT,
      last_dishes_json TEXT NOT NULL DEFAULT '[]',
      pending_payment_id TEXT,
      pending_cancel_order_id TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Safe migrations for existing DBs
  const migrations = [
    "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'customer'",
    "ALTER TABLE users ADD COLUMN restaurant_id TEXT",
    "ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE orders ADD COLUMN tax_amount INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE orders ADD COLUMN status_history_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE orders ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'COD'",
    "ALTER TABLE orders ADD COLUMN payment_provider TEXT NOT NULL DEFAULT 'Cash on Delivery'",
    "ALTER TABLE orders ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'PENDING_COD'",
    "ALTER TABLE orders ADD COLUMN payment_id TEXT",
    "ALTER TABLE orders ADD COLUMN refund_status TEXT NOT NULL DEFAULT 'NONE'",
    "ALTER TABLE orders ADD COLUMN cancel_reason TEXT",
    "ALTER TABLE orders ADD COLUMN cancelled_at TEXT",
    "ALTER TABLE orders ADD COLUMN delivered_at TEXT",
    "ALTER TABLE orders ADD COLUMN restaurant_lat REAL",
    "ALTER TABLE orders ADD COLUMN restaurant_lng REAL",
    "ALTER TABLE orders ADD COLUMN delivery_lat REAL",
    "ALTER TABLE orders ADD COLUMN delivery_lng REAL",
    "ALTER TABLE orders ADD COLUMN driver_lat REAL",
    "ALTER TABLE orders ADD COLUMN driver_lng REAL",
    "ALTER TABLE orders ADD COLUMN driver_location_mode TEXT NOT NULL DEFAULT 'none'",
    "ALTER TABLE orders ADD COLUMN driver_updated_at TEXT",
    "ALTER TABLE orders ADD COLUMN distance_km REAL",
    "ALTER TABLE chat_sessions ADD COLUMN last_dishes_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE chat_sessions ADD COLUMN pending_payment_id TEXT",
    "ALTER TABLE chat_sessions ADD COLUMN pending_cancel_order_id TEXT",
    "ALTER TABLE chat_sessions ADD COLUMN last_selected_dish_id TEXT",
    "ALTER TABLE saved_addresses ADD COLUMN street_area TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE saved_addresses ADD COLUMN landmark TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE saved_addresses ADD COLUMN pincode TEXT NOT NULL DEFAULT ''",
  ];
  for (const sql of migrations) {
    try {
      db.exec(sql);
    } catch {
      // Column already exists
    }
  }

  seedDataset(db);
  dbInstance = db;
  return db;
}

function seedDataset(db: DatabaseSync): void {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM restaurants').get() as {
    cnt: number;
  };
  if (countRow.cnt > 0) return;

  const dataDir = path.resolve(process.cwd(), 'data', 'twiggy_genie_v1');
  const restaurantsPath = path.join(dataDir, 'restaurants.json');
  const dishesPath = path.join(dataDir, 'dishes.json');

  const restaurants: Restaurant[] = JSON.parse(fs.readFileSync(restaurantsPath, 'utf-8'));
  const dishes: Dish[] = JSON.parse(fs.readFileSync(dishesPath, 'utf-8'));

  const insertRest = db.prepare(`
    INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertDish = db.prepare(`
    INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN');
  try {
    for (const r of restaurants) {
      insertRest.run(
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.description,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open ? 1 : 0,
        r.price_band
      );
    }

    for (const d of dishes) {
      insertDish.run(
        d.id,
        d.restaurant_id,
        d.name,
        d.veg_type,
        d.jain_friendly ? 1 : 0,
        d.spice_level,
        JSON.stringify(d.allergens ?? []),
        d.price,
        d.prep_minutes,
        d.rating
      );
    }
    db.exec('COMMIT');
    console.log(
      `[Twiggy DB] Seeded ${restaurants.length} restaurants and ${dishes.length} dishes from official dataset.`
    );
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
