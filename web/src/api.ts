
export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type PaymentMethod = 'UPI' | 'COD' | 'CARD' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'NETBANKING' | 'WALLET';

export interface SavedAddress {
  id: string;
  label: string;
  address_line: string;
  street_area?: string;
  landmark?: string;
  city: string;
  pincode?: string;
  is_default: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'customer' | 'restaurant';
  restaurant_id?: string | null;
  phone?: string;
  city: string;
  address: string;
  diet: DietType;
  allergens: string[];
  budget: number;
}

export interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  safe_description: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  estimated_eta_minutes: number;
  matching_dishes_count?: number;
  dish_count?: number;
}

export interface DishItem {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  restaurant_city?: string;
  restaurant_cuisine?: string;
  restaurant_is_open?: boolean;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
  estimated_eta_minutes: number;
  diet_compatible: boolean;
  allergen_conflicts: string[];
  safe_for_user: boolean;
}

export interface ToolTrace {
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  duration_ms: number;
}

export interface CartItemDetail {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
}

export interface CartView {
  restaurant: { id: string; name: string; city: string; cuisine: string; is_open: boolean } | null;
  items: CartItemDetail[];
  item_count: number;
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  estimated_eta_minutes: number;
}

export interface OrderStatusEvent {
  status: string;
  timestamp: string;
  message: string;
}

export interface Order {
  id: string;
  user_id?: string;
  restaurant_id?: string;
  restaurant_name: string;
  items: CartItemDetail[];
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  status: string;
  status_history: OrderStatusEvent[];
  delivery_address: string;
  restaurant_lat?: number;
  restaurant_lng?: number;
  delivery_lat?: number;
  delivery_lng?: number;
  driver_lat?: number;
  driver_lng?: number;
  driver_location_mode?: 'none' | 'gps' | 'simulated';
  driver_updated_at?: string | null;
  distance_km?: number;
  eta_minutes: number;
  payment_method: PaymentMethod;
  payment_provider: string;
  payment_status: string;
  refund_status: string;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  delivered_at?: string | null;
  created_at: string;
}

export interface PaymentRecord {
  id: string;
  confirmation_id: string;
  amount: number;
  method: PaymentMethod;
  provider: string;
  status: string;
  gateway_order_id?: string | null;
  upi_uri?: string | null;
  qr_svg?: string | null;
  merchant_configured?: boolean;
  failure_reason?: string | null;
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

// Backend API base URL
export const API_BASE_URL = (
  import.meta.env.VITE_API_URL || ''
).replace(/\/+$/, '');

export async function apiFetch<T>(
  path: string,
  token: string | null,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';

  if (!contentType.includes('application/json')) {
    const responseText = await res.text();

    throw new Error(
      `API returned non-JSON response (${res.status}). URL: ${url}. Response: ${responseText.slice(0, 200)}`
    );
  }

  const data = await res.json();

  if (!res.ok) {
    throw new Error(data.message || data.error || `HTTP ${res.status}`);
  }

  return data as T;
}
