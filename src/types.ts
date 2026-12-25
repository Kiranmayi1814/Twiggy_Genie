export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type VegType = 'veg' | 'egg' | 'nonveg';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REJECTED';

export type PaymentMethod = 'UPI' | 'COD' | 'CARD' | 'CREDIT_CARD' | 'DEBIT_CARD' | 'NETBANKING' | 'WALLET';

export type PaymentStatus = 'PENDING_COD' | 'PAY_ON_DELIVERY' | 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED' | 'COLLECTED';

export type RefundStatus = 'NONE' | 'NOT_APPLICABLE' | 'INITIATED' | 'REFUNDED';

export interface SavedAddress {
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
  is_default: boolean;
  created_at: string;
}

export type UserRole = 'customer' | 'restaurant';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  restaurant_id?: string | null;
  phone?: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
  is_eval: boolean;
  created_at: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RestaurantSearchResult extends Restaurant {
  distance_km: number;
  estimated_eta_minutes: number;
  safe_description: string;
  injection_flagged: boolean;
  matching_dishes_count?: number;
  dish_count?: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishCatalogItem extends Dish {
  restaurant_name: string;
  restaurant_city: string;
  restaurant_cuisine: string;
  restaurant_is_open: boolean;
  restaurant_rating: number;
  estimated_eta_minutes: number;
  diet_compatible: boolean;
  allergen_conflicts: string[];
  safe_for_user: boolean;
}

export interface CartItemDetail {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
}

export interface CartView {
  user_id: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
  } | null;
  items: CartItemDetail[];
  item_count: number;
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  estimated_eta_minutes: number;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  items: CartItemDetail[];
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  estimated_eta_minutes: number;
  exceeds_budget: boolean;
  user_budget: number;
  requires_high_value_confirm: boolean;
  warnings: string[];
}

export interface OrderStatusEvent {
  status: OrderStatus;
  timestamp: string;
  message: string;
}

export interface Order {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItemDetail[];
  subtotal: number;
  tax_amount: number;
  delivery_fee: number;
  total: number;
  status: OrderStatus;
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
  confirmation_id: string;
  payment_method: PaymentMethod;
  payment_provider: string;
  payment_status: PaymentStatus;
  payment_id?: string | null;
  refund_status: RefundStatus;
  cancel_reason?: string | null;
  cancelled_at?: string | null;
  delivered_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentRecord {
  id: string;
  user_id: string;
  confirmation_id: string;
  order_id?: string | null;
  amount: number;
  method: PaymentMethod;
  provider: string;
  status: PaymentStatus;
  gateway_order_id?: string | null;
  upi_uri?: string | null;
  qr_svg?: string | null;
  merchant_configured?: boolean;
  failure_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolTrace {
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  duration_ms: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_traces?: ToolTrace[];
  timestamp: string;
}
