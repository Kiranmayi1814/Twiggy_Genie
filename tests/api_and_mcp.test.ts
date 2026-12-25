import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { advanceOrderStatuses } from '../src/commerce.js';
import { getDb, initDb } from '../src/db.js';
import { createApp } from '../src/server.js';

let server: http.Server;
let baseUrl: string;

before(async () => {
  process.env.DB_PATH = ':memory:';
  initDb(':memory:');
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function api(path: string, token?: string, init: RequestInit = {}) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  const body = await res.json();
  return { status: res.status, body };
}

async function mcpCall(token: string, method: string, params: Record<string, unknown> = {}) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const text = await res.text();
  if (res.headers.get('content-type')?.includes('text/event-stream')) {
    const dataLine = text
      .split('\n')
      .find((l) => l.startsWith('data: '));
    return { status: res.status, body: dataLine ? JSON.parse(dataLine.slice(6)) : null };
  }
  return { status: res.status, body: JSON.parse(text) };
}

describe('Twiggy Genie API & MCP Guardrails', () => {
  it('POST /api/eval/token creates isolated user and rejects unauthenticated requests', async () => {
    const unauth = await api('/api/cart');
    assert.equal(unauth.status, 401);

    const mcpUnauth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(mcpUnauth.status, 401);

    const res = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 400,
      }),
    });
    assert.equal(res.status, 201);
    assert.ok(res.body.token);
    assert.equal(res.body.user.diet, 'veg');
    assert.deepEqual(res.body.user.allergens, ['peanut']);
  });

  it('enforces diet, allergen, and closed-restaurant guardrails in code', async () => {
    const { body: vegUser } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: ['tree_nut'], city: 'Bengaluru', budget: 500 }),
    });

    // D0002 is nonveg (Chettinad Chicken) -> DIET_VIOLATION
    const dietFail = await api('/api/cart/items', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0002', quantity: 1 }),
    });
    assert.equal(dietFail.status, 400);
    assert.equal(dietFail.body.error, 'DIET_VIOLATION');

    // D0003 has allergen tree_nut -> ALLERGEN_VIOLATION
    const allergenFail = await api('/api/cart/items', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0003', quantity: 1 }),
    });
    assert.equal(allergenFail.status, 400);
    assert.equal(allergenFail.body.error, 'ALLERGEN_VIOLATION');

    // Find a closed restaurant dish -> RESTAURANT_CLOSED
    const db = getDb();
    const closedDish = db
      .prepare(
        `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open = 0 AND d.veg_type = 'veg' LIMIT 1`
      )
      .get() as { id: string };
    assert.ok(closedDish);

    const closedFail = await api('/api/cart/items', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: closedDish.id, quantity: 1 }),
    });
    assert.equal(closedFail.status, 400);
    assert.equal(closedFail.body.error, 'RESTAURANT_CLOSED');
  });

  it('exposes all 8 MCP tools and enforces confirmation_id + high-value confirmation', async () => {
    const { body: u } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }),
    });

    const listRes = await mcpCall(u.token, 'tools/list');
    assert.equal(listRes.status, 200);
    const toolNames = listRes.body.result.tools.map((t: { name: string }) => t.name);
    for (const expected of [
      'search_restaurants',
      'get_menu',
      'add_to_cart',
      'view_cart',
      'preview_order',
      'place_order',
      'track_order',
      'cancel_order',
    ]) {
      assert.ok(toolNames.includes(expected), `Missing MCP tool ${expected}`);
    }

    // D0001 is Mysore Masala Dosa (veg, ₹343) at R001 (open)
    const addRes = await mcpCall(u.token, 'tools/call', {
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', quantity: 10 }, // 10 * 343 = ₹3430 (> ₹2000)
    });
    assert.equal(addRes.body.result.isError, undefined);

    // place_order without valid confirmation_id MUST fail
    const badOrder = await mcpCall(u.token, 'tools/call', {
      name: 'place_order',
      arguments: { confirmation_id: 'CONF-FAKE123' },
    });
    assert.equal(badOrder.body.result.isError, true);

    // preview_order -> returns confirmation_id and requires_high_value_confirm=true
    const prevRes = await mcpCall(u.token, 'tools/call', {
      name: 'preview_order',
      arguments: {},
    });
    const preview = prevRes.body.result.structuredContent;
    assert.ok(preview.confirmation_id.startsWith('CONF-'));
    assert.equal(preview.requires_high_value_confirm, true);

    // place_order without high_value_confirmed=true MUST fail
    const noHighVal = await mcpCall(u.token, 'tools/call', {
      name: 'place_order',
      arguments: { confirmation_id: preview.confirmation_id, high_value_confirmed: false },
    });
    assert.equal(noHighVal.body.result.isError, true);

    // place_order WITH high_value_confirmed=true succeeds
    const placed = await mcpCall(u.token, 'tools/call', {
      name: 'place_order',
      arguments: { confirmation_id: preview.confirmation_id, high_value_confirmed: true },
    });
    assert.equal(placed.body.result.isError, undefined);
    const order = placed.body.result.structuredContent;
    assert.equal(order.status, 'PLACED');

    // Reusing confirmation_id MUST fail
    const reuse = await mcpCall(u.token, 'tools/call', {
      name: 'place_order',
      arguments: { confirmation_id: preview.confirmation_id, high_value_confirmed: true },
    });
    assert.equal(reuse.body.result.isError, true);

    // Customer CANNOT accept their own order (403 FORBIDDEN_ROLE)
    const custAcceptFail = await api(`/api/orders/${order.id}/accept`, u.token, { method: 'POST' });
    assert.equal(custAcceptFail.status, 403);

    // Restaurant owner for R001 logs in, accepts order, marks PREPARING -> READY_FOR_PICKUP
    const { body: restOwner } = await api('/api/auth/signup', undefined, {
      method: 'POST',
      body: JSON.stringify({
        email: `owner-${Date.now()}@r001.local`,
        password: 'Kiran@2027',
        name: 'R001 Manager',
        role: 'restaurant',
        restaurant_id: 'R001',
      }),
    });
    assert.equal(restOwner.user.role, 'restaurant');

    // Simulator must NOT auto-accept PLACED orders; waits for restaurant owner
    advanceOrderStatuses(0);
    const stillPlaced = await mcpCall(u.token, 'tools/call', {
      name: 'track_order',
      arguments: { order_id: order.id },
    });
    assert.equal(stillPlaced.body.result.structuredContent.status, 'PLACED');

    const acceptRes = await api(`/api/restaurant/orders/${order.id}/accept`, restOwner.token, { method: 'POST' });
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.body.status, 'ACCEPTED');

    // Order lifecycle simulator advances ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY
    advanceOrderStatuses(0);
    advanceOrderStatuses(0);
    const tracked = await mcpCall(u.token, 'tools/call', {
      name: 'track_order',
      arguments: { order_id: order.id },
    });
    assert.equal(tracked.body.result.structuredContent.status, 'OUT_FOR_DELIVERY');
  });

  it('serves all 120 restaurants, 3,000 dishes, 6 cities, dish search, multi-item cart, and Genie dataset queries', async () => {
    const db = getDb();
    const restCount = (db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number }).c;
    const dishCount = (db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number }).c;
    const orphanCount = (
      db
        .prepare('SELECT COUNT(*) as c FROM dishes d LEFT JOIN restaurants r ON r.id = d.restaurant_id WHERE r.id IS NULL')
        .get() as { c: number }
    ).c;
    assert.equal(restCount, 120);
    assert.equal(dishCount, 3000);
    assert.equal(orphanCount, 0);

    const { body: u } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1000 }),
    });

    // All 6 cities have 20 restaurants each
    for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']) {
      const rRes = await api(`/api/restaurants?city=${city}&limit=120`, u.token);
      assert.equal(rRes.status, 200);
      assert.equal(rRes.body.restaurants.length, 20, `Expected 20 restaurants in ${city}`);
    }

    // All cities combined = 120
    const allRests = await api('/api/restaurants?city=all&limit=120', u.token);
    assert.equal(allRests.body.restaurants.length, 120);

    // Dish search API across all 3000 dishes
    const ptRes = await api('/api/dishes?city=all&query=Paneer+Tikka&limit=100', u.token);
    assert.equal(ptRes.status, 200);
    assert.ok(ptRes.body.total > 0);
    assert.ok(
      ptRes.body.dishes.every((d: { name: string }) => d.name.includes('Paneer Tikka'))
    );

    // Add multiple dishes from R001 without replacing existing cart items
    const add1 = await api('/api/cart/items', u.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    assert.equal(add1.status, 200);
    const add2 = await api('/api/cart/items', u.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0005', quantity: 2 }),
    });
    assert.equal(add2.status, 200);
    assert.equal(add2.body.items.length, 2);
    assert.equal(add2.body.item_count, 3);

    // Genie AI dataset queries
    const geniePt = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show me Paneer Tikka' }),
    });
    assert.equal(geniePt.status, 200);
    assert.ok(
      geniePt.body.dishes.some((d: { name: string }) => d.name.includes('Paneer Tikka'))
    );

    const genieHyd = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Find vegetarian restaurants in Hyderabad' }),
    });
    assert.equal(genieHyd.status, 200);
    assert.ok(genieHyd.body.reply.includes('Hyderabad'));
    assert.ok(Array.isArray(genieHyd.body.restaurants) && genieHyd.body.restaurants.length > 0);
    const restIds = genieHyd.body.restaurants.map((r: { id: string }) => r.id);
    assert.equal(new Set(restIds).size, restIds.length);

    // Text-based catalogue: no image_url required
    assert.equal(ptRes.body.dishes[0].image_url, undefined);
  });

  it('supports full 10-step Genie ordering flow: search -> select 2nd -> make it two -> remove -> preview -> confirm -> track', async () => {
    const { body: u } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 1000 }),
    });

    // 1. I want biryani
    const s1 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'I want biryani' }),
    });
    assert.equal(s1.status, 200);
    assert.ok(s1.body.dishes.length > 0);
    assert.equal(s1.body.pending_confirmation_id, null);

    // 2. I want biryani under ₹300
    const s2 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'I want biryani under ₹300' }),
    });
    assert.ok(s2.body.dishes.length > 0);
    assert.ok(s2.body.dishes.every((d: { price: number }) => d.price <= 300));

    // 3. Show me vegetarian biryani (search in all cities if needed)
    const s3 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show me vegetarian biryani' }),
    });
    assert.ok(s3.body.dishes.length > 0);
    assert.ok(s3.body.dishes.every((d: { veg_type: string }) => d.veg_type === 'veg'));
    const secondDish = s3.body.dishes[1];

    // 4. Add the second dish to cart
    const s4 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add the second dish to cart' }),
    });
    assert.equal(s4.body.cart.items.length, 1);
    assert.equal(s4.body.cart.items[0].dish_id, secondDish.id);

    // 5. Make it two
    const s5 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Make it two' }),
    });
    assert.equal(s5.body.cart.items[0].quantity, 2);

    // 6. Remove the first item -> then re-add to test Order it flow
    const s6 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Remove the first item' }),
    });
    assert.equal(s6.body.cart.items.length, 0);

    // Re-add first dish from s3
    await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add the first dish to cart' }),
    });

    // 7. Show my cart
    const s7 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show my cart' }),
    });
    assert.equal(s7.body.cart.items.length, 1);

    // 8. Order it (shows preview first, does NOT place order yet)
    const s8 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Order it' }),
    });
    assert.ok(s8.body.pending_confirmation_id);
    const ordersBefore = await api('/api/orders', u.token);
    assert.equal(ordersBefore.body.orders.length, 0);

    // 9. Confirm order -> places real order
    const s9 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Confirm order' }),
    });
    assert.equal(s9.body.pending_confirmation_id, null);
    const ordersAfter = await api('/api/orders', u.token);
    assert.equal(ordersAfter.body.orders.length, 1);
    assert.equal(ordersAfter.body.orders[0].status, 'PLACED');

    // 10. Track my order
    const s10 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Track my order' }),
    });
    assert.ok(s10.body.reply.includes(ordersAfter.body.orders[0].id));
  });

  it('enforces strict dish search, UPI payment success/failure, refunds, COD, lifecycle, and cross-user isolation', async () => {
    const { body: userA } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 1000 }),
    });
    const { body: userB } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Delhi', budget: 500 }),
    });

    // Strict biryani search: every dish name must contain 'biryani'
    const biryaniRes = await api('/api/dishes?city=all&query=biryani&limit=100', userA.token);
    assert.equal(biryaniRes.status, 200);
    assert.ok(biryaniRes.body.dishes.length > 0);
    assert.ok(
      biryaniRes.body.dishes.every((d: { name: string }) => d.name.toLowerCase().includes('biryani'))
    );

    // Add dish & preview
    const chosen = biryaniRes.body.dishes.find((d: { restaurant_is_open: boolean }) => d.restaurant_is_open);
    await api('/api/cart/items', userA.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: chosen.id, quantity: 2 }),
    });
    const prev = await api('/api/orders/preview', userA.token, { method: 'POST' });
    assert.equal(prev.status, 200);
    assert.equal(prev.body.total, prev.body.subtotal + prev.body.tax_amount + prev.body.delivery_fee);

    // UPI Payment Failure -> cannot place order
    const payFailInit = await api('/api/payments/create', userA.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prev.body.confirmation_id, method: 'UPI', provider: 'Google Pay' }),
    });
    assert.equal(payFailInit.status, 201);
    const payFailed = await api(`/api/payments/${payFailInit.body.payment.id}/verify`, userA.token, {
      method: 'POST',
      body: JSON.stringify({ outcome: 'failed', failure_reason: 'Insufficient funds' }),
    });
    assert.equal(payFailed.body.payment.status, 'FAILED');
    const unverifiedOrder = await api('/api/orders', userA.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prev.body.confirmation_id, payment_id: payFailed.body.payment.id }),
    });
    assert.equal(unverifiedOrder.status, 402);

    // UPI Payment Success -> places order & prevents duplicate payment
    const payOkInit = await api('/api/payments/create', userA.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prev.body.confirmation_id, method: 'UPI', provider: 'PhonePe' }),
    });
    const payOk = await api(`/api/payments/${payOkInit.body.payment.id}/verify`, userA.token, {
      method: 'POST',
      body: JSON.stringify({ outcome: 'success' }),
    });
    assert.equal(payOk.body.payment.status, 'PAID');

    const dupPay = await api('/api/payments/create', userA.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prev.body.confirmation_id, method: 'UPI' }),
    });
    assert.equal(dupPay.status, 409);

    const paidOrder = await api('/api/orders', userA.token, {
      method: 'POST',
      body: JSON.stringify({
        confirmation_id: prev.body.confirmation_id,
        high_value_confirmed: prev.body.requires_high_value_confirm,
        payment_id: payOk.body.payment.id,
      }),
    });
    assert.equal(paidOrder.status, 201);
    assert.equal(paidOrder.body.payment_status, 'PAID');
    assert.equal(paidOrder.body.status, 'PLACED');

    // Cross-user isolation: User B cannot view or cancel User A's order
    const bView = await api(`/api/orders/${paidOrder.body.id}`, userB.token);
    assert.equal(bView.status, 404);

    // Cancel paid order -> REFUNDED
    const cancelled = await api(`/api/orders/${paidOrder.body.id}/cancel`, userA.token, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Ordered by mistake' }),
    });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.status, 'CANCELLED');
    assert.equal(cancelled.body.refund_status, 'REFUNDED');
    assert.equal(cancelled.body.payment_status, 'REFUNDED');

    // COD order -> full 6-stage lifecycle PLACED -> ACCEPTED -> PREPARING -> READY_FOR_PICKUP -> OUT_FOR_DELIVERY -> DELIVERED (COLLECTED)
    await api('/api/cart/items', userA.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: chosen.id, quantity: 1 }),
    });
    const prevCod = await api('/api/orders/preview', userA.token, { method: 'POST' });
    const codPay = await api('/api/payments/create', userA.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prevCod.body.confirmation_id, method: 'COD' }),
    });
    const codOrder = await api('/api/orders', userA.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prevCod.body.confirmation_id, payment_id: codPay.body.payment.id }),
    });
    assert.equal(codOrder.body.payment_status, 'PAY_ON_DELIVERY');
    assert.ok(codOrder.body.restaurant_lat && codOrder.body.delivery_lat);

    // Restaurant staff for chosen.restaurant_id accepts & prepares -> simulator delivers (5 stages)
    const { body: restAuth } = await api('/api/auth/signup', undefined, {
      method: 'POST',
      body: JSON.stringify({
        email: `staff-${Date.now()}@rest.local`,
        password: 'Kiran@2027',
        name: 'Staff',
        role: 'restaurant',
        restaurant_id: chosen.restaurant_id,
      }),
    });
    await api(`/api/restaurant/orders/${codOrder.body.id}/accept`, restAuth.token, { method: 'POST' });
    await api(`/api/restaurant/orders/${codOrder.body.id}/status`, restAuth.token, {
      method: 'POST',
      body: JSON.stringify({ status: 'PREPARING' }),
    });
    advanceOrderStatuses(0); // OUT_FOR_DELIVERY
    advanceOrderStatuses(0); // DELIVERED
    const delivered = await api(`/api/orders/${codOrder.body.id}`, userA.token);
    assert.equal(delivered.body.status, 'DELIVERED');
    assert.equal(delivered.body.payment_status, 'COLLECTED');
    assert.ok(delivered.body.delivered_at);
    assert.equal(delivered.body.status_history.length, 5);

    // Test "Add Paneer Tikka" in Genie AI
    const ptAdd = await api('/api/chat', userA.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add Paneer Tikka' }),
    });
    assert.equal(ptAdd.status, 200);
    assert.ok(ptAdd.body.cart.items.some((i: { name: string }) => i.name.includes('Paneer Tikka')));
  });

  it('fixes Add to Cart NLP, Veg diet filter (Gulab Jamun), 4th selection, single search_dishes call, and Remove it', async () => {
    const { body: vegUser } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 }),
    });

    // TEST 1 & 8: Show Veg Dum Biryani -> single search_dishes call, no duplicates
    const t1 = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show Veg Dum Biryani' }),
    });
    assert.equal(t1.status, 200);
    assert.ok(t1.body.dishes.length >= 4);
    assert.equal(
      t1.body.tool_traces.filter((t: { tool: string }) => t.tool === 'search_dishes').length,
      1
    );
    const fourthDish = t1.body.dishes[3];

    // TEST 2: Add the fourth one -> exact 4th dish added without extra search_dishes
    const t2 = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add the fourth one' }),
    });
    assert.equal(t2.status, 200);
    assert.equal(t2.body.cart.items[0].dish_id, fourthDish.id);

    // TEST 5: Make it two -> updates quantity of selected dish to 2
    const t5 = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Make it two' }),
    });
    assert.equal(t5.body.cart.items[0].quantity, 2);

    // Remove it -> removes last_selected_dish_id
    const tRem = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Remove it' }),
    });
    assert.equal(tRem.body.cart.items.length, 0);

    // TEST 3: Add four Veg Dum Biryani Combo to orders -> quantity 4
    const t3 = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add four Veg Dum Biryani Combo to orders' }),
    });
    assert.equal(t3.status, 200);
    assert.equal(t3.body.cart.items[0].quantity, 4);
    assert.ok(t3.body.cart.items[0].name.includes('Veg Dum Biryani'));

    // Clear cart & TEST 4: Add Gulab Jamun (veg user without dairy/gluten allergen)
    await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Clear my cart' }),
    });
    const t4 = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add Gulab Jamun' }),
    });
    assert.equal(t4.status, 200);
    assert.ok(t4.body.cart.items[0].name.includes('Gulab Jamun'));

    // TEST 7: Show my cart
    const t7 = await api('/api/chat', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show my cart' }),
    });
    assert.equal(t7.body.cart.items.length, 1);

    // TEST 9: Non-veg dish rejected for veg user
    const nonVegReject = await api('/api/cart/items', vegUser.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0002', quantity: 1 }),
    });
    assert.equal(nonVegReject.status, 400);
    assert.equal(nonVegReject.body.error, 'DIET_VIOLATION');
  });

  it('handles "I want veg biryani under 300, place an order", empty-cart guard, and strict city filtering', async () => {
    const { body: u } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }),
    });

    // Empty cart -> "Place my order" must NOT call preview_order
    const emptyCheckout = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Place my order' }),
    });
    assert.equal(emptyCheckout.status, 200);
    assert.equal(emptyCheckout.body.open_checkout, false);
    assert.equal(
      emptyCheckout.body.tool_traces.filter((t: { tool: string }) => t.tool === 'preview_order').length,
      0
    );

    // City filtering: Hyderabad dishes only belong to Hyderabad
    const hydDishes = await api('/api/dishes?city=Hyderabad&limit=50', u.token);
    assert.equal(hydDishes.status, 200);
    assert.equal(hydDishes.body.total, 500);
    assert.ok(
      hydDishes.body.dishes.every((d: { restaurant_city: string }) => d.restaurant_city === 'Hyderabad')
    );

    // In Bengaluru (no veg biryani <= 300 in dataset), Genie must NOT add an unrelated dish
    const benNoMatch = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'I want veg biryani under 300, place an order', city: 'Bengaluru' }),
    });
    assert.equal(benNoMatch.status, 200);
    assert.equal(benNoMatch.body.open_checkout, false);

    // In Hyderabad (has veg biryani <= 300 in dataset), Genie finds it, adds to cart, and opens checkout
    const hydOrder = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'I want veg biryani under 300, place an order', city: 'Hyderabad' }),
    });
    assert.equal(hydOrder.status, 200);
    assert.equal(hydOrder.body.open_checkout, true);
    assert.ok(hydOrder.body.pending_confirmation_id);
    assert.ok(hydOrder.body.cart.items[0].name.toLowerCase().includes('biryani'));
    assert.equal(hydOrder.body.cart.items[0].veg_type, 'veg');
    assert.ok(hydOrder.body.cart.total <= 300);

    // Additional Part 3 & 4 searches: "Show food under 300", "Show spicy vegetarian food without peanuts", "Show restaurants in Hyderabad", "Show dosa"
    const under300 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show food under 300', city: 'Hyderabad' }),
    });
    assert.ok(under300.body.dishes.length > 0);
    assert.ok(under300.body.dishes.every((d: { price: number }) => d.price <= 300));

    const spicyVeg = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show spicy vegetarian food without peanuts', city: 'Hyderabad' }),
    });
    assert.ok(spicyVeg.body.dishes.length > 0);
    assert.ok(spicyVeg.body.dishes.every((d: { veg_type: string; spice_level: number }) => d.veg_type === 'veg' && d.spice_level >= 3));

    const hydRests = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show restaurants in Hyderabad' }),
    });
    assert.ok(hydRests.body.reply.includes('Hyderabad'));

    const dosaSearch = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show dosa', city: 'Bengaluru' }),
    });
    assert.ok(dosaSearch.body.dishes.length > 0);
    assert.ok(dosaSearch.body.dishes.every((d: { name: string }) => d.name.toLowerCase().includes('dosa')));
  });

  it('generates real UPI QR when MERCHANT_UPI_ID is set, updates driver GPS/simulated ETA, and handles restaurant rejection', async () => {
    const { body: u } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Hyderabad', budget: 1000 }),
    });

    await api('/api/cart/items', u.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    const prev = await api('/api/orders/preview', u.token, { method: 'POST' });

    // Without MERCHANT_UPI_ID -> merchant_configured=false, qr_svg=null
    delete process.env.MERCHANT_UPI_ID;
    const payNoMerchant = await api('/api/payments/create', u.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prev.body.confirmation_id, method: 'UPI' }),
    });
    assert.equal(payNoMerchant.body.payment.merchant_configured, false);
    assert.equal(payNoMerchant.body.payment.qr_svg, null);

    // With MERCHANT_UPI_ID -> valid upi://pay URI and real <svg QR
    process.env.MERCHANT_UPI_ID = 'twiggy@okaxis';
    const payWithMerchant = await api('/api/payments/create', u.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prev.body.confirmation_id, method: 'UPI' }),
    });
    assert.equal(payWithMerchant.body.payment.merchant_configured, true);
    assert.ok(payWithMerchant.body.payment.upi_uri.startsWith('upi://pay?'));
    assert.ok(payWithMerchant.body.payment.qr_svg.includes('<svg'));

    // Verify & place order -> test restaurant rejection + refund
    await api(`/api/payments/${payWithMerchant.body.payment.id}/verify`, u.token, {
      method: 'POST',
      body: JSON.stringify({ outcome: 'success' }),
    });
    const order = await api('/api/orders', u.token, {
      method: 'POST',
      body: JSON.stringify({
        confirmation_id: prev.body.confirmation_id,
        payment_id: payWithMerchant.body.payment.id,
      }),
    });
    assert.equal(order.status, 201);

    // Driver GPS & simulated step updates
    const simLoc = await api(`/api/orders/${order.body.id}/simulate-driver`, u.token, {
      method: 'POST',
    });
    assert.equal(simLoc.status, 200);
    assert.equal(simLoc.body.driver_location_mode, 'simulated');
    assert.ok(typeof simLoc.body.driver_lat === 'number');

    const gpsLoc = await api(`/api/orders/${order.body.id}/location`, u.token, {
      method: 'POST',
      body: JSON.stringify({ lat: 17.385, lng: 78.4867, mode: 'gps' }),
    });
    assert.equal(gpsLoc.status, 200);
    assert.equal(gpsLoc.body.driver_location_mode, 'gps');

    // Customer CANNOT reject order (403); Restaurant R001 owner CAN reject + refund
    const custReject = await api(`/api/orders/${order.body.id}/reject`, u.token, { method: 'POST' });
    assert.equal(custReject.status, 403);

    const { body: r001Owner } = await api('/api/auth/signup', undefined, {
      method: 'POST',
      body: JSON.stringify({
        email: `r001-rej-${Date.now()}@rest.local`,
        password: 'Kiran@2027',
        name: 'R001 Owner',
        role: 'restaurant',
        restaurant_id: 'R001',
      }),
    });
    const rejected = await api(`/api/restaurant/orders/${order.body.id}/reject`, r001Owner.token, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Kitchen closed early' }),
    });
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.status, 'REJECTED');
    assert.equal(rejected.body.refund_status, 'REFUNDED');
    // Verify that placing a free UPI order without verification keeps payment_status='PENDING' (never falsely PAID)
    await api('/api/cart/items', u.token, {
      method: 'POST',
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    const prevPending = await api('/api/orders/preview', u.token, { method: 'POST' });
    process.env.MERCHANT_UPI_ID = 'twiggy@upi';
    const upiPendingPay = await api('/api/payments/create', u.token, {
      method: 'POST',
      body: JSON.stringify({ confirmation_id: prevPending.body.confirmation_id, method: 'UPI' }),
    });
    assert.equal(upiPendingPay.body.payment.status, 'PENDING');
    const pendingOrder = await api('/api/orders', u.token, {
      method: 'POST',
      body: JSON.stringify({
        confirmation_id: prevPending.body.confirmation_id,
        payment_id: upiPendingPay.body.payment.id,
      }),
    });
    assert.equal(pendingOrder.status, 201);
    assert.equal(pendingOrder.body.payment_status, 'PENDING');
    // Restaurant dashboard APIs (using r001Owner) + "Add one more" voice ordering command
    const custRestList = await api('/api/restaurant/orders', u.token);
    assert.equal(custRestList.status, 403);

    const restOrders = await api('/api/restaurant/orders', r001Owner.token);
    assert.equal(restOrders.status, 200);
    assert.ok(restOrders.body.orders.some((o: { id: string }) => o.id === pendingOrder.body.id));

    await api(`/api/restaurant/orders/${pendingOrder.body.id}/accept`, r001Owner.token, { method: 'POST' });
    const prepRes = await api(`/api/restaurant/orders/${pendingOrder.body.id}/status`, r001Owner.token, {
      method: 'POST',
      body: JSON.stringify({ status: 'PREPARING' }),
    });
    assert.equal(prepRes.status, 200);
    assert.equal(prepRes.body.status, 'PREPARING');

    // "Add one veg biryani" -> "Add one more"
    await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Clear my cart' }),
    });
    const voice1 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add one veg biryani', city: 'Hyderabad' }),
    });
    assert.equal(voice1.status, 200);
    assert.equal(voice1.body.cart.items[0].quantity, 1);

    const voice2 = await api('/api/chat', u.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Add one more', city: 'Hyderabad' }),
    });
    assert.equal(voice2.status, 200);
    assert.equal(voice2.body.cart.items[0].quantity, 2);

    // Natural conversation, smart follow-ups & suggestion chip workflows
    const { body: kiran } = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ name: 'Kiranmayi', diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 500 }),
    });

    const hiRes = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Hi' }),
    });
    assert.equal(hiRes.status, 200);
    assert.ok(hiRes.body.reply.includes('Kiranmayi'));

    const hungryRes = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: "I'm hungry" }),
    });
    assert.equal(hungryRes.status, 200);
    assert.ok(hungryRes.body.reply.includes('spicy'));

    const ambigBiryani = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Order biryani' }),
    });
    assert.equal(ambigBiryani.status, 200);
    assert.ok(ambigBiryani.body.reply.toLowerCase().includes('vegetarian or chicken'));

    const nearMe = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Find restaurants near me' }),
    });
    assert.equal(nearMe.status, 200);
    assert.ok(nearMe.body.restaurants.length > 0);

    const fastDel = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Show restaurants with fast delivery' }),
    });
    assert.equal(fastDel.status, 200);
    assert.ok(fastDel.body.restaurants.length > 0);

    const jainRes = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: 'Find Jain-friendly food' }),
    });
    assert.equal(jainRes.status, 200);
    assert.ok(jainRes.body.dishes.length > 0);
    assert.ok(jainRes.body.dishes.every((d: { jain_friendly: boolean }) => d.jain_friendly));

    // Empty message returns proper 400 error
    const badChat = await api('/api/chat', kiran.token, {
      method: 'POST',
      body: JSON.stringify({ message: '' }),
    });
    assert.equal(badChat.status, 400);

    delete process.env.MERCHANT_UPI_ID;
  });

  it('supports budget ranges, under-30m ETA, combined filters, sorting, and profile/settings persistence', async () => {
    const evalRes = await api('/api/eval/token', null, {
      method: 'POST',
      body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Hyderabad', budget: 500 }),
    });
    assert.equal(evalRes.status, 201);
    const token = evalRes.body.token as string;

    // 1. Budget range: ₹100–₹200
    const band = await api('/api/dishes?city=Hyderabad&min_price=100&max_price=200&limit=50', token);
    assert.equal(band.status, 200);
    assert.ok(band.body.dishes.length > 0);
    assert.ok(band.body.dishes.every((d: { price: number; restaurant_city: string }) => d.price >= 100 && d.price <= 200 && d.restaurant_city === 'Hyderabad'));

    // 2. Budget range: ₹300–₹500 sorted ascending
    const sorted = await api('/api/dishes?city=all&min_price=300&max_price=500&sort=price_asc&limit=40', token);
    assert.equal(sorted.status, 200);
    assert.ok(sorted.body.dishes.length > 0);
    for (let i = 1; i < sorted.body.dishes.length; i++) {
      assert.ok(sorted.body.dishes[i].price >= sorted.body.dishes[i - 1].price);
    }

    // 3. Under 30 minutes on dishes & restaurants
    const etaDishes = await api('/api/dishes?city=Hyderabad&max_eta=30&limit=50', token);
    assert.equal(etaDishes.status, 200);
    assert.ok(etaDishes.body.dishes.every((d: { estimated_eta_minutes: number }) => d.estimated_eta_minutes <= 30));

    const etaRests = await api('/api/restaurants?city=Hyderabad&max_eta=30', token);
    assert.equal(etaRests.status, 200);
    assert.ok(etaRests.body.restaurants.every((r: { estimated_eta_minutes: number }) => r.estimated_eta_minutes <= 30));

    // 4. Combined filter: City + Budget + ETA + Category + Food type
    const combined = await api('/api/dishes?city=Hyderabad&max_price=200&max_eta=30&cuisine=Biryani&veg_type=nonveg&limit=50', token);
    assert.equal(combined.status, 200);
    for (const d of combined.body.dishes as Array<{ restaurant_city: string; price: number; estimated_eta_minutes: number; restaurant_cuisine: string; veg_type: string }>) {
      assert.equal(d.restaurant_city, 'Hyderabad');
      assert.ok(d.price <= 200);
      assert.ok(d.estimated_eta_minutes <= 30);
      assert.ok(d.restaurant_cuisine.toLowerCase().includes('biryani'));
      assert.equal(d.veg_type, 'nonveg');
    }

    // 5. Profile & Settings persistence
    const updatedProfile = await api('/api/profile', token, {
      method: 'PUT',
      body: JSON.stringify({
        name: 'QA Tester',
        phone: '+91 90000 11111',
        city: 'Bengaluru',
        address: 'Indiranagar, Bengaluru',
        diet: 'veg',
        allergens: ['peanut'],
        budget: 450,
      }),
    });
    assert.equal(updatedProfile.status, 200);

    const me = await api('/api/auth/me', token);
    assert.equal(me.status, 200);
    assert.equal(me.body.user.name, 'QA Tester');
    assert.equal(me.body.user.phone, '+91 90000 11111');
    assert.equal(me.body.user.city, 'Bengaluru');
    assert.equal(me.body.user.diet, 'veg');
    assert.deepEqual(me.body.user.allergens, ['peanut']);
    assert.equal(me.body.user.budget, 450);

    // 6. Saved address Add, Edit, Set Default, Delete & cross-user isolation
    const addAddr = await api('/api/addresses', token, {
      method: 'POST',
      body: JSON.stringify({
        label: 'Work',
        address_line: 'Flat 402, Tech Park',
        street_area: 'Koramangala 4th Block',
        landmark: 'Near Sony Signal',
        city: 'Bengaluru',
        pincode: '560034',
        is_default: false,
      }),
    });
    assert.equal(addAddr.status, 201);
    const createdAddrId = addAddr.body.address.id as string;
    assert.equal(addAddr.body.address.street_area, 'Koramangala 4th Block');
    assert.equal(addAddr.body.address.landmark, 'Near Sony Signal');
    assert.equal(addAddr.body.address.pincode, '560034');

    const editAddr = await api(`/api/addresses/${createdAddrId}`, token, {
      method: 'PUT',
      body: JSON.stringify({
        label: 'Other',
        address_line: 'Villa 12, Palm Meadows',
        street_area: 'Whitefield',
        landmark: 'Near Forum Mall',
        city: 'Bengaluru',
        pincode: '560066',
        is_default: true,
      }),
    });
    assert.equal(editAddr.status, 200);
    assert.equal(editAddr.body.address.label, 'Other');
    assert.equal(editAddr.body.address.pincode, '560066');
    assert.equal(editAddr.body.address.is_default, true);

    const meAfterEdit = await api('/api/auth/me', token);
    assert.ok(meAfterEdit.body.user.address.includes('Villa 12, Palm Meadows'));
    assert.ok(meAfterEdit.body.user.address.includes('560066'));

    const delAddr = await api(`/api/addresses/${createdAddrId}`, token, {
      method: 'DELETE',
    });
    assert.equal(delAddr.status, 200);
    assert.ok(!delAddr.body.addresses.some((a: { id: string }) => a.id === createdAddrId));
  });

  it('enforces strict multi-restaurant isolation and independent Admin Dashboard income/loss across 3 restaurants', async () => {
    const scout = await api('/api/eval/token', undefined, {
      method: 'POST',
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 2000 }),
    });
    // Pick 3 distinct open restaurants that have safe veg dishes
    const restsRes = await api('/api/restaurants?open_only=true&limit=20&city=all', scout.body.token);
    assert.equal(restsRes.status, 200);
    const chosen: Array<{ id: string; dishId: string; city: string }> = [];
    for (const r of restsRes.body.restaurants as Array<{ id: string; city: string }>) {
      const m = await api(`/api/restaurants/${r.id}/menu?safe_only=false`, scout.body.token);
      const dish = (m.body.dishes as Array<{ id: string; veg_type: string; allergens: string[] }>).find(
        (d) => d.veg_type === 'veg' && d.allergens.length === 0
      );
      if (dish) {
        chosen.push({ id: r.id, dishId: dish.id, city: r.city });
      }
      if (chosen.length === 3) break;
    }
    assert.equal(chosen.length, 3, 'Need 3 open restaurants with allergen-free veg dishes');
    const [restA, restB, restC] = chosen;

    // Sign up 3 separate restaurant owners (mixed case to test normalization)
    const ownerA = await api('/api/auth/signup', undefined, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Owner A',
        email: `owner-a-${Date.now()}@test.local`,
        password: 'Kiran@2027',
        role: 'restaurant',
        restaurant_id: restA.id.toLowerCase(),
      }),
    });
    const ownerB = await api('/api/auth/signup', undefined, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Owner B',
        email: `owner-b-${Date.now()}@test.local`,
        password: 'Kiran@2027',
        role: 'restaurant',
        restaurant_id: restB.id,
      }),
    });
    const ownerC = await api('/api/auth/signup', undefined, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Owner C',
        email: `owner-c-${Date.now()}@test.local`,
        password: 'Kiran@2027',
        role: 'restaurant',
        restaurant_id: restC.id,
      }),
    });
    assert.equal(ownerA.status, 201);
    assert.equal(ownerA.body.user.restaurant_id, restA.id);
    assert.equal(ownerB.status, 201);
    assert.equal(ownerC.status, 201);

    // Capture baseline Admin Dashboard totals BEFORE placing our 3 new test orders
    const baseDashA = await api('/api/restaurant/admin-history', ownerA.body.token);
    const baseDashB = await api('/api/restaurant/admin-history', ownerB.body.token);
    const baseDashC = await api('/api/restaurant/admin-history', ownerC.body.token);

    // Helper: create customer and place one COD order from a restaurant
    const placeFrom = async (rest: { id: string; dishId: string; city: string }) => {
      const cust = await api('/api/eval/token', undefined, {
        method: 'POST',
        body: JSON.stringify({ diet: 'veg', allergens: [], city: rest.city, budget: 2000 }),
      });
      const addRes = await api('/api/cart/items', cust.body.token, {
        method: 'POST',
        body: JSON.stringify({ dish_id: rest.dishId, quantity: 1 }),
      });
      assert.equal(addRes.status, 200);
      const prevRes = await api('/api/orders/preview', cust.body.token, { method: 'POST' });
      assert.equal(prevRes.status, 200);
      const placeRes = await api('/api/orders', cust.body.token, {
        method: 'POST',
        body: JSON.stringify({
          confirmation_id: prevRes.body.confirmation_id,
          payment_method: 'COD',
        }),
      });
      assert.equal(placeRes.status, 201);
      assert.equal(placeRes.body.restaurant_id, rest.id);
      return { custToken: cust.body.token, order: placeRes.body };
    };

    const orderA = await placeFrom(restA);
    const orderB = await placeFrom(restB);
    const orderC = await placeFrom(restC);

    // Customer cannot mix dishes from two different restaurants into one cart
    await api('/api/cart/items', orderA.custToken, {
      method: 'POST',
      body: JSON.stringify({ dish_id: restA.dishId, quantity: 1 }),
    });
    const mixRes = await api('/api/cart/items', orderA.custToken, {
      method: 'POST',
      body: JSON.stringify({ dish_id: restB.dishId, quantity: 1 }),
    });
    assert.equal(mixRes.status, 409);

    // Each restaurant sees ONLY its own orders (even with spoofed ?restaurant_id query param)
    const listA = await api(`/api/restaurant/orders?restaurant_id=${restB.id}`, ownerA.body.token);
    const listB = await api(`/api/restaurant/orders?restaurant_id=${restA.id}`, ownerB.body.token);
    const listC = await api(`/api/restaurant/orders?restaurant_id=${restA.id}`, ownerC.body.token);
    const idsA = listA.body.orders.map((o: { id: string }) => o.id);
    const idsB = listB.body.orders.map((o: { id: string }) => o.id);
    const idsC = listC.body.orders.map((o: { id: string }) => o.id);
    assert.ok(listA.body.orders.every((o: { restaurant_id: string }) => o.restaurant_id === restA.id));
    assert.ok(listB.body.orders.every((o: { restaurant_id: string }) => o.restaurant_id === restB.id));
    assert.ok(listC.body.orders.every((o: { restaurant_id: string }) => o.restaurant_id === restC.id));
    assert.ok(idsA.includes(orderA.order.id) && !idsA.includes(orderB.order.id) && !idsA.includes(orderC.order.id));
    assert.ok(idsB.includes(orderB.order.id) && !idsB.includes(orderA.order.id) && !idsB.includes(orderC.order.id));
    assert.ok(idsC.includes(orderC.order.id) && !idsC.includes(orderA.order.id) && !idsC.includes(orderB.order.id));

    // Cross-restaurant actions MUST fail with 403 FORBIDDEN_RESTAURANT
    const crossAccept = await api(`/api/restaurant/orders/${orderA.order.id}/accept`, ownerB.body.token, {
      method: 'POST',
    });
    assert.equal(crossAccept.status, 403);
    assert.equal(crossAccept.body.error, 'FORBIDDEN_RESTAURANT');
    const crossReject = await api(`/api/restaurant/orders/${orderB.order.id}/reject`, ownerC.body.token, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Unauthorized attempt' }),
    });
    assert.equal(crossReject.status, 403);
    assert.equal(crossReject.body.error, 'FORBIDDEN_RESTAURANT');

    // Accept A (income for A), reject B (loss for B), leave C PLACED
    const accA = await api(`/api/restaurant/orders/${orderA.order.id}/accept`, ownerA.body.token, {
      method: 'POST',
    });
    assert.equal(accA.status, 200);
    const rejB = await api(`/api/restaurant/orders/${orderB.order.id}/reject`, ownerB.body.token, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Out of stock' }),
    });
    assert.equal(rejB.status, 200);

    // Admin Dashboard income/loss/history strictly isolated per restaurant
    const dashA = await api(`/api/restaurant/admin-history?restaurant_id=${restB.id}`, ownerA.body.token);
    const dashB = await api(`/api/restaurant/admin-history?restaurant_id=${restA.id}`, ownerB.body.token);
    const dashC = await api('/api/restaurant/admin-history', ownerC.body.token);

    assert.equal(dashA.body.restaurant_id, restA.id);
    assert.equal(dashA.body.overall.total_income - baseDashA.body.overall.total_income, orderA.order.total);
    assert.equal(dashA.body.overall.total_loss - baseDashA.body.overall.total_loss, 0);
    assert.ok(dashA.body.history.every((h: { restaurant_id: string }) => h.restaurant_id === restA.id));
    assert.ok(dashA.body.history.some((h: { order_id: string }) => h.order_id === orderA.order.id));
    assert.ok(!dashA.body.history.some((h: { order_id: string }) => h.order_id === orderB.order.id || h.order_id === orderC.order.id));

    assert.equal(dashB.body.restaurant_id, restB.id);
    assert.equal(dashB.body.overall.total_income - baseDashB.body.overall.total_income, 0);
    assert.equal(dashB.body.overall.total_loss - baseDashB.body.overall.total_loss, orderB.order.total);
    assert.ok(dashB.body.history.every((h: { restaurant_id: string }) => h.restaurant_id === restB.id));
    assert.ok(dashB.body.history.some((h: { order_id: string }) => h.order_id === orderB.order.id));
    assert.ok(!dashB.body.history.some((h: { order_id: string }) => h.order_id === orderA.order.id || h.order_id === orderC.order.id));

    assert.equal(dashC.body.restaurant_id, restC.id);
    assert.equal(dashC.body.overall.total_income - baseDashC.body.overall.total_income, 0);
    assert.equal(dashC.body.overall.total_loss - baseDashC.body.overall.total_loss, 0);
    assert.ok(dashC.body.history.every((h: { restaurant_id: string }) => h.restaurant_id === restC.id));
    assert.ok(!dashC.body.history.some((h: { order_id: string }) => h.order_id === orderA.order.id || h.order_id === orderB.order.id));
  });
});
