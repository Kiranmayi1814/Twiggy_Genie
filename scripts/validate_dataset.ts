import fs from 'node:fs';
import path from 'node:path';
import { getDb, initDb } from '../src/db.js';
import type { Dish, Restaurant } from '../src/types.js';

function main() {
  initDb();
  const db = getDb();

  const dataDir = path.resolve(process.cwd(), 'data', 'twiggy_genie_v1');
  const expectedRestaurants: Restaurant[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'restaurants.json'), 'utf-8')
  );
  const expectedDishes: Dish[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, 'dishes.json'), 'utf-8')
  );

  const actualRestaurants = (
    db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }
  ).c;
  const actualDishes = (
    db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }
  ).c;

  const restByCity = db
    .prepare('SELECT city, COUNT(*) as count FROM restaurants GROUP BY city ORDER BY city')
    .all() as Array<{ city: string; count: number }>;

  const dishesByCity = db
    .prepare(
      'SELECT r.city, COUNT(*) as count FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id GROUP BY r.city ORDER BY r.city'
    )
    .all() as Array<{ city: string; count: number }>;

  const dupRestIds = (
    db
      .prepare('SELECT COUNT(*) as c FROM (SELECT id FROM restaurants GROUP BY id HAVING COUNT(*) > 1)')
      .get() as { c: number }
  ).c;
  const dupDishIds = (
    db
      .prepare('SELECT COUNT(*) as c FROM (SELECT id FROM dishes GROUP BY id HAVING COUNT(*) > 1)')
      .get() as { c: number }
  ).c;

  const orphanDishes = (
    db
      .prepare(
        'SELECT COUNT(*) as c FROM dishes d LEFT JOIN restaurants r ON r.id = d.restaurant_id WHERE r.id IS NULL'
      )
      .get() as { c: number }
  ).c;

  const report = {
    expected_restaurant_count: expectedRestaurants.length,
    actual_restaurant_count: actualRestaurants,
    expected_dish_count: expectedDishes.length,
    actual_dish_count: actualDishes,
    restaurants_per_city: restByCity,
    dishes_per_city: dishesByCity,
    duplicate_restaurant_count: dupRestIds,
    duplicate_dish_count: dupDishIds,
    invalid_restaurant_references: orphanDishes,
  };

  console.log('=== Twiggy Genie Dataset Validation Report ===');
  console.log(JSON.stringify(report, null, 2));

  if (
    actualRestaurants !== expectedRestaurants.length ||
    actualDishes !== expectedDishes.length ||
    dupRestIds > 0 ||
    dupDishIds > 0 ||
    orphanDishes > 0
  ) {
    process.exitCode = 1;
  }
}

main();
