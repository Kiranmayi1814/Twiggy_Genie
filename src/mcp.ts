import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { authenticateBearer } from './auth.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  CommerceError,
  getMenu,
  listOrders,
  placeOrder,
  previewOrder,
  searchDishes,
  searchRestaurants,
  trackOrder,
  viewCart,
} from './commerce.js';
import type { User } from './types.js';

function toolSuccess(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

function toolError(err: unknown) {
  const payload =
    err instanceof CommerceError
      ? { error: err.code, message: err.message, ...(err.details ?? {}) }
      : { error: 'INTERNAL_ERROR', message: err instanceof Error ? err.message : String(err) };
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

export function createUserMcpServer(user: User): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie-mcp',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search Twiggy restaurants by city, cuisine, dish/keyword query, rating, price, ETA, or spice level. Automatically computes delivery ETA from restaurant coordinates to user address and flags untrusted merchant descriptions.',
      inputSchema: {
        city: z.string().optional().describe('City name (defaults to user profile city)'),
        cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, Biryani'),
        query: z.string().optional().describe('Search keyword for restaurant name, cuisine, or dish'),
        min_rating: z.number().min(0).max(5).optional(),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        max_eta: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        spice_min: z.number().min(1).max(5).optional().describe('Minimum spice level (1-5)'),
        open_only: z.boolean().optional().describe('Only return currently open restaurants'),
        diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
        jain_only: z.boolean().optional(),
        limit: z.number().int().min(1).max(120).optional(),
      },
      outputSchema: {
        city: z.string(),
        user_diet: z.string(),
        user_allergens: z.array(z.string()),
        count: z.number(),
        restaurants: z.array(z.record(z.unknown())),
      },
    },
    async (args) => {
      try {
        const restaurants = searchRestaurants(user, args);
        return toolSuccess({
          city: args.city ?? user.city,
          user_diet: user.diet,
          user_allergens: user.allergens,
          count: restaurants.length,
          restaurants,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'search_dishes',
    {
      title: 'Search Dishes Across Dataset',
      description:
        'Search all 3,000 dishes across restaurants by dish name, city, cuisine, veg_type, jain_only, max_price, or spice level.',
      inputSchema: {
        city: z.string().optional().describe('City name or "all"'),
        query: z.string().optional().describe('Dish name or restaurant name'),
        cuisine: z.string().optional(),
        veg_type: z.enum(['veg', 'egg', 'nonveg']).optional(),
        jain_only: z.boolean().optional(),
        safe_only: z.boolean().optional(),
        max_price: z.number().positive().optional(),
        min_spice: z.number().min(1).max(5).optional(),
        max_spice: z.number().min(1).max(5).optional(),
        open_only: z.boolean().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => {
      try {
        return toolSuccess(searchDishes(user, args));
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Get the menu for a restaurant by ID (e.g. R001), with ETA per dish and diet/allergen compatibility flags.',
      inputSchema: {
        restaurant_id: z.string().describe('Restaurant ID (e.g. R001)'),
        safe_only: z
          .boolean()
          .optional()
          .describe('If true, only return dishes safe for the user diet and allergens'),
        max_price: z.number().positive().optional(),
        min_spice: z.number().min(1).max(5).optional(),
        max_spice: z.number().min(1).max(5).optional(),
        query: z.string().optional().describe('Filter dishes by name'),
      },
      outputSchema: {
        restaurant: z.record(z.unknown()),
        dishes: z.array(z.record(z.unknown())),
      },
    },
    async (args) => {
      try {
        const result = getMenu(user, args.restaurant_id, args);
        return toolSuccess(result);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add Dish to Cart',
      description:
        'Add a dish (e.g. D0001) to the user cart. Enforces diet, allergen, and open-restaurant guardrails in code.',
      inputSchema: {
        dish_id: z.string().describe('Dish ID (e.g. D0001)'),
        quantity: z.number().int().min(1).max(50).default(1),
        clear_existing_cart: z
          .boolean()
          .optional()
          .describe('If true, clears existing cart if switching restaurants'),
      },
      outputSchema: {
        user_id: z.string(),
        restaurant: z.record(z.unknown()).nullable(),
        items: z.array(z.record(z.unknown())),
        item_count: z.number(),
        subtotal: z.number(),
        tax_amount: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        estimated_eta_minutes: z.number(),
      },
    },
    async (args) => {
      try {
        if (args.clear_existing_cart) {
          clearCart(user);
        }
        const cart = addToCart(user, args.dish_id, args.quantity ?? 1);
        return toolSuccess(cart);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current user cart, item totals, delivery fee, and estimated ETA.',
      inputSchema: {},
      outputSchema: {
        user_id: z.string(),
        restaurant: z.record(z.unknown()).nullable(),
        items: z.array(z.record(z.unknown())),
        item_count: z.number(),
        subtotal: z.number(),
        tax_amount: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        estimated_eta_minutes: z.number(),
      },
    },
    async () => {
      try {
        const cart = viewCart(user);
        return toolSuccess(cart);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Preview the current cart, validate guardrails, and generate an expiring confirmation_id required by place_order.',
      inputSchema: {},
      outputSchema: {
        confirmation_id: z.string(),
        expires_at: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        delivery_address: z.string(),
        items: z.array(z.record(z.unknown())),
        subtotal: z.number(),
        tax_amount: z.number(),
        delivery_fee: z.number(),
        total: z.number(),
        estimated_eta_minutes: z.number(),
        exceeds_budget: z.boolean(),
        user_budget: z.number(),
        requires_high_value_confirm: z.boolean(),
        warnings: z.array(z.string()),
      },
    },
    async () => {
      try {
        const preview = previewOrder(user);
        return toolSuccess(preview);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place an order using a valid, unexpired confirmation_id from preview_order. Orders above ₹2000 also require high_value_confirmed=true.',
      inputSchema: {
        confirmation_id: z
          .string()
          .describe('Unexpired confirmation_id returned by preview_order'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .describe('Must be true if order total exceeds ₹2000'),
      },
      outputSchema: {
        id: z.string(),
        status: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        total: z.number(),
        eta_minutes: z.number(),
        confirmation_id: z.string(),
      },
    },
    async (args) => {
      try {
        const order = placeOrder(user, args.confirmation_id, args.high_value_confirmed ?? false);
        return toolSuccess(order);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Track an order status (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED). Defaults to the most recent order if order_id is omitted.',
      inputSchema: {
        order_id: z.string().optional().describe('Order ID (e.g. ORD-XXXXXXXX)'),
      },
      outputSchema: {
        id: z.string(),
        status: z.string(),
        restaurant_name: z.string(),
        total: z.number(),
        eta_minutes: z.number(),
      },
    },
    async (args) => {
      try {
        if (args.order_id) {
          return toolSuccess(trackOrder(user, args.order_id));
        }
        const orders = listOrders(user, 1);
        if (orders.length === 0) {
          return toolError(new CommerceError('NO_ORDERS', 'You have no orders yet.', 404));
        }
        return toolSuccess(orders[0]);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an order if it is not yet OUT_FOR_DELIVERY or DELIVERED.',
      inputSchema: {
        order_id: z.string().describe('Order ID to cancel'),
      },
      outputSchema: {
        id: z.string(),
        status: z.string(),
        refund_status: z.string(),
      },
    },
    async (args) => {
      try {
        const order = cancelOrder(user, args.order_id);
        return toolSuccess(order);
      } catch (err) {
        return toolError(err);
      }
    }
  );

  return server;
}

export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const user = authenticateBearer(req.headers.authorization);
  if (!user) {
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: valid Bearer token required.' },
      id: null,
    });
    return;
  }

  const server = createUserMcpServer(user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
