import {
  ArrowLeft,
  BarChart3,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Lock,
  LogOut,
  MapPin,
  Package,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  Trash2,
  TrendingDown,
  TrendingUp,
  User as UserIcon,
  Users,
  UtensilsCrossed,
  XCircle,
  Zap,
} from 'lucide-react';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import {
  apiFetch,
  type CartView,
  type DietType,
  type DishItem,
  type Order,
  type PaymentMethod,
  type PaymentRecord,
  type RestaurantAdminDashboard,
  type RestaurantItem,
  type SavedAddress,
  type ToolTrace,
  type User,
} from './api';
import AuthPage from './AuthPage';
import MarkdownText from './MarkdownText';
import TrackOrderPage from './TrackOrderPage';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const CUISINES = [
  'South Indian',
  'North Indian',
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'Seafood',
  'Street Food',
];
const ALLERGENS = ['peanut', 'dairy', 'gluten', 'shellfish', 'egg', 'soy', 'tree_nut'];

type ActiveTab = 'home' | 'restaurants' | 'dishes' | 'genie' | 'orders' | 'track' | 'profile' | 'settings' | 'checkout' | 'restaurant';

interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  traces?: ToolTrace[];
  dishes?: DishItem[];
  restaurants?: RestaurantItem[];
  cart?: CartView;
}

const SUGGESTIONS = [
  'Find restaurants near me',
  'Show me vegetarian dishes',
  'Find biryani under ₹300',
  'Suggest something spicy',
  'Show me Paneer Tikka',
  'Find Jain-friendly food',
  'Show restaurants with fast delivery',
  'Help me order food',
];

const DishCard = memo(function DishCard({
  d,
  showRestaurant = true,
  onAdd,
  addingDishId,
}: {
  d: DishItem;
  showRestaurant?: boolean;
  onAdd: (dishId: string, dishName: string, restaurantId?: string) => void;
  addingDishId?: string | null;
}) {
  return (
    <div className="food-card">
      <div className={`food-card-accent ${d.restaurant_is_open === false ? 'closed' : ''}`} />
      <div className="food-card-body">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, minWidth: 0 }}>
            <span className={`veg-dot ${d.veg_type}`} style={{ marginTop: 4 }} title={d.veg_type.toUpperCase()} />
            <div>
              <strong style={{ fontSize: 15, lineHeight: 1.35, display: 'block' }}>{d.name}</strong>
              {showRestaurant && d.restaurant_name && (
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                  {d.restaurant_name} · {d.restaurant_city}
                </div>
              )}
            </div>
          </div>
          <strong style={{ fontSize: 16, fontWeight: 800, color: 'var(--accent-hover)', whiteSpace: 'nowrap' }}>
            ₹{d.price}
          </strong>
        </div>

        <div className="badge-row">
          <span className="rating-pill">
            <Star size={11} fill="currentColor" /> {d.rating}
          </span>
          {d.jain_friendly && <span className="badge badge-jain">Jain-Friendly</span>}
          <span className="badge">
            <Flame size={11} style={{ display: 'inline', marginRight: 3 }} />
            Spice {d.spice_level}/5
          </span>
          <span className="badge">
            <Clock size={11} style={{ display: 'inline', marginRight: 3 }} />
            {d.prep_minutes}m prep
          </span>
        </div>

        <div
          style={{
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            color: d.allergen_conflicts.length > 0 ? 'var(--red)' : d.safe_for_user ? 'var(--green)' : 'var(--muted)',
            fontWeight: 500,
          }}
        >
          <ShieldCheck size={14} />
          {d.allergen_conflicts.length > 0
            ? `Contains ${d.allergen_conflicts.join(', ')} (restricted)`
            : d.allergens.length > 0
            ? `Allergens: ${d.allergens.join(', ')} · Safe for you`
            : 'Allergen-free · Safe for your profile'}
        </div>

        <div style={{ marginTop: 'auto', paddingTop: 6 }}>
          <button
            type="button"
            className={`btn ${d.safe_for_user ? 'btn-primary' : ''}`}
            style={{ width: '100%', justifyContent: 'center', padding: '10px 14px' }}
            disabled={d.restaurant_is_open === false || addingDishId === d.id}
            onClick={() => onAdd(d.id, d.name, d.restaurant_id)}
          >
            {d.restaurant_is_open === false ? (
              'Restaurant Closed'
            ) : addingDishId === d.id ? (
              'Adding...'
            ) : !d.safe_for_user ? (
              'Restricted by Profile (Test Add)'
            ) : (
              <>
                <Plus size={15} /> Add to Cart · ₹{d.price}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
});

export default function App() {
  const [token, setToken] = useState<string | null>(
    () => localStorage.getItem('twiggy_token') || sessionStorage.getItem('twiggy_token')
  );
  const [user, setUser] = useState<User | null>(null);

  const [activeTab, setActiveTabState] = useState<ActiveTab>(() => {
    const saved = localStorage.getItem('twiggy_active_tab') as ActiveTab | null;
    return saved && saved !== 'home' && saved !== 'checkout' ? saved : 'genie';
  });
  const setActiveTab = useCallback((tab: ActiveTab) => {
    localStorage.setItem('twiggy_active_tab', tab);
    setActiveTabState(tab);
  }, []);
  const [toast, setToast] = useState<string | null>(null);

  // Restaurants Catalogue state
  const [selectedCity, setSelectedCity] = useState<string>('Bengaluru');
  const [restQuery, setRestQuery] = useState('');
  const [debouncedRestQuery, setDebouncedRestQuery] = useState('');
  const [restCuisine, setRestCuisine] = useState('all');
  const [restOpenOnly, setRestOpenOnly] = useState(false);
  const [restMinRating, setRestMinRating] = useState<string>('');
  const [restMaxEta, setRestMaxEta] = useState<string>('');
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [loadingRests, setLoadingRests] = useState(false);

  // Selected Restaurant Menu state
  const [activeRestaurant, setActiveRestaurant] = useState<RestaurantItem | null>(null);
  const [menuDishes, setMenuDishes] = useState<DishItem[]>([]);
  const [loadingMenu, setLoadingMenu] = useState(false);

  // Dishes Catalogue state (uses unified selectedCity by default)
  const [dishQuery, setDishQuery] = useState('');
  const [debouncedDishQuery, setDebouncedDishQuery] = useState('');
  const [dishCuisine, setDishCuisine] = useState('all');
  const [dishVegType, setDishVegType] = useState<string>('all');
  const [dishJainOnly, setDishJainOnly] = useState(false);
  const [dishSafeOnly, setDishSafeOnly] = useState(false);
  const [dishMinPrice, setDishMinPrice] = useState<string>('');
  const [dishMaxPrice, setDishMaxPrice] = useState<string>('');
  const [dishBudgetPreset, setDishBudgetPreset] = useState<string>('all');
  const [dishMaxEta, setDishMaxEta] = useState<string>('');
  const [dishMinRating, setDishMinRating] = useState<string>('');
  const [dishSort, setDishSort] = useState<string>('rating');
  const [dishes, setDishes] = useState<DishItem[]>([]);
  const [dishesTotal, setDishesTotal] = useState(0);
  const [dishOffset, setDishOffset] = useState(0);
  const [loadingDishes, setLoadingDishes] = useState(false);
  const lastRestKeyRef = useRef<string>('');
  const lastDishKeyRef = useRef<string>('');

  // Genie Chat state
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [toolStatus, setToolStatus] = useState<string | null>(null);
  const [expandedTrace, setExpandedTrace] = useState<string | null>(null);

  // Cart, Orders & Restaurant Dashboard state
  const [cart, setCart] = useState<CartView | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderFilter, setOrderFilter] = useState<'all' | 'active' | 'delivered' | 'cancelled'>('all');
  const [restaurantOrders, setRestaurantOrders] = useState<Order[]>([]);
  const [showAdminDashboard, setShowAdminDashboard] = useState(false);
  const [adminData, setAdminData] = useState<RestaurantAdminDashboard | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminFilterOpen, setAdminFilterOpen] = useState(false);
  const [adminAppliedFrom, setAdminAppliedFrom] = useState<{ year: number; month: number; day: number } | null>(null);
  const [adminAppliedTo, setAdminAppliedTo] = useState<{ year: number; month: number; day: number } | null>(null);
  const [adminDraftFrom, setAdminDraftFrom] = useState<{ year: number; month: number; day: number } | null>(null);
  const [adminDraftTo, setAdminDraftTo] = useState<{ year: number; month: number; day: number } | null>(null);
  const [adminSelectedDay, setAdminSelectedDay] = useState<string | null>(null);
  const [adminSearch, setAdminSearch] = useState('');
  const adminFilterRef = useRef<HTMLDivElement | null>(null);
  const [sidebarTab, setSidebarTab] = useState<'cart' | 'orders'>('cart');

  // Profile & Saved Addresses state
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [showAddAddressForm, setShowAddAddressForm] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addressSaving, setAddressSaving] = useState(false);
  const [addressError, setAddressError] = useState('');
  const [addrForm, setAddrForm] = useState({
    label: 'Home' as 'Home' | 'Work' | 'Other',
    address_line: '',
    street_area: '',
    landmark: '',
    city: 'Bengaluru',
    pincode: '',
    is_default: true,
  });
  const [profileForm, setProfileForm] = useState<{
    name: string;
    phone: string;
    city: string;
    address: string;
    diet: DietType;
    allergens: string[];
    budget: number;
  }>({
    name: '',
    phone: '',
    city: 'Bengaluru',
    address: '',
    diet: 'veg',
    allergens: [],
    budget: 500,
  });

  // Checkout & Payment page (opens only when paying for an order)
  const [checkoutPreview, setCheckoutPreview] = useState<{
    confirmation_id: string;
    total: number;
    subtotal: number;
    tax_amount: number;
    delivery_fee: number;
    delivery_address: string;
    estimated_eta_minutes: number;
    requires_high_value_confirm: boolean;
  } | null>(null);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('UPI');
  const [payProvider, setPayProvider] = useState('Google Pay');
  const [upiId, setUpiId] = useState('');
  const [showQrCode, setShowQrCode] = useState(false);
  const [activePayment, setActivePayment] = useState<PaymentRecord | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<Order | null>(null);
  const [payBusy, setPayBusy] = useState(false);

  // Track / Order Details / Cancel modal
  const [trackedOrder, setTrackedOrder] = useState<Order | null>(null);
  const [cancelTargetOrder, setCancelTargetOrder] = useState<Order | null>(null);
  const [cancelReason, setCancelReason] = useState('Changed my mind');

  const chatEndRef = useRef<HTMLDivElement>(null);
  const sendingRef = useRef(false);
  const addingRef = useRef(false);
  const welcomedUserIdRef = useRef<string | null>(null);
  const [paymentConfig, setPaymentConfig] = useState<{ merchant_upi_id: string | null; merchant_name: string }>({
    merchant_upi_id: null,
    merchant_name: 'Twiggy Genie',
  });

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3500);
  };

  const refreshCartAndOrders = useCallback(async (tk: string, role?: 'customer' | 'restaurant') => {
    try {
      if (role === 'restaurant') {
        const ro = await apiFetch<{ orders: Order[] }>('/api/restaurant/orders', tk);
        setRestaurantOrders(ro.orders);
        return;
      }
      const [c, o, a, pc] = await Promise.all([
        apiFetch<CartView>('/api/cart', tk),
        apiFetch<{ orders: Order[] }>('/api/orders', tk),
        apiFetch<{ addresses: SavedAddress[] }>('/api/addresses', tk),
        apiFetch<{ merchant_upi_id: string | null; merchant_name: string }>('/api/payments/config', tk),
      ]);
      setCart(c);
      setOrders(o.orders);
      const savedTrackId = localStorage.getItem('twiggy_tracked_order_id');
      if (savedTrackId) {
        const found = o.orders.find((ord) => ord.id === savedTrackId);
        if (found) setTrackedOrder(found);
      }
      setSavedAddresses(a.addresses);
      setPaymentConfig(pc);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    apiFetch<{ user: User }>('/api/auth/me', token)
      .then((res) => {
        setUser(res.user);
        if (res.user.role === 'restaurant') {
          setActiveTab('restaurant');
        }
        setSelectedCity(res.user.city);
        setProfileForm({
          name: res.user.name,
          phone: res.user.phone ?? '',
          city: res.user.city,
          address: res.user.address,
          diet: res.user.diet,
          allergens: res.user.allergens,
          budget: res.user.budget,
        });
        refreshCartAndOrders(token, res.user.role);
      })
      .catch(() => {
        localStorage.removeItem('twiggy_token');
        setToken(null);
      });
  }, [token, refreshCartAndOrders, setActiveTab]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedRestQuery(restQuery), 220);
    return () => clearTimeout(t);
  }, [restQuery]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedDishQuery(dishQuery), 220);
    return () => clearTimeout(t);
  }, [dishQuery]);

  // Fetch Restaurants from backend DB
  const fetchRestaurants = useCallback(async () => {
    if (!token) return;
    const params = new URLSearchParams();
    params.set('city', selectedCity);
    if (debouncedRestQuery.trim()) params.set('query', debouncedRestQuery.trim());
    if (restCuisine !== 'all') params.set('cuisine', restCuisine);
    if (restOpenOnly) params.set('open_only', 'true');
    if (restMinRating) params.set('min_rating', restMinRating);
    if (restMaxEta) params.set('max_eta', restMaxEta);
    params.set('limit', '120');
    const key = `${token.slice(-8)}|${params.toString()}`;
    if (lastRestKeyRef.current === key) return;
    lastRestKeyRef.current = key;
    setLoadingRests(true);
    try {
      const res = await apiFetch<{ total: number; restaurants: RestaurantItem[] }>(
        `/api/restaurants?${params.toString()}`,
        token
      );
      setRestaurants(res.restaurants);
    } catch (err) {
      lastRestKeyRef.current = '';
      showToast(err instanceof Error ? err.message : 'Failed to load restaurants');
    } finally {
      setLoadingRests(false);
    }
  }, [token, selectedCity, debouncedRestQuery, restCuisine, restOpenOnly, restMinRating, restMaxEta]);

  useEffect(() => {
    if (token && (activeTab === 'home' || activeTab === 'restaurants')) {
      fetchRestaurants();
    }
  }, [token, activeTab, fetchRestaurants]);

  // Fetch Dishes from backend DB (filtered by unified selectedCity)
  const fetchDishes = useCallback(
    async (offsetVal = 0, append = false) => {
      if (!token) return;
      const params = new URLSearchParams();
      params.set('city', selectedCity);
      if (debouncedDishQuery.trim()) params.set('query', debouncedDishQuery.trim());
      if (dishCuisine !== 'all') params.set('cuisine', dishCuisine);
      if (dishVegType !== 'all') params.set('veg_type', dishVegType);
      if (dishJainOnly) params.set('jain_only', 'true');
      if (dishSafeOnly) params.set('safe_only', 'true');
      if (dishMinPrice) params.set('min_price', dishMinPrice);
      if (dishMaxPrice) params.set('max_price', dishMaxPrice);
      if (dishMaxEta) params.set('max_eta', dishMaxEta);
      if (dishMinRating) params.set('min_rating', dishMinRating);
      if (dishSort && dishSort !== 'rating') params.set('sort', dishSort);
      params.set('limit', '48');
      params.set('offset', String(offsetVal));
      const key = `${token.slice(-8)}|${params.toString()}`;
      if (!append && lastDishKeyRef.current === key) return;
      lastDishKeyRef.current = key;
      setLoadingDishes(true);
      try {
        const res = await apiFetch<{ total: number; dishes: DishItem[] }>(
          `/api/dishes?${params.toString()}`,
          token
        );
        setDishesTotal(res.total);
        setDishOffset(offsetVal);
        setDishes((prev) => (append ? [...prev, ...res.dishes] : res.dishes));
      } catch (err) {
        if (!append) lastDishKeyRef.current = '';
        showToast(err instanceof Error ? err.message : 'Failed to load dishes');
      } finally {
        setLoadingDishes(false);
      }
    },
    [token, selectedCity, debouncedDishQuery, dishCuisine, dishVegType, dishJainOnly, dishSafeOnly, dishMinPrice, dishMaxPrice, dishMaxEta, dishMinRating, dishSort]
  );

  useEffect(() => {
    if (token && (activeTab === 'home' || activeTab === 'dishes')) {
      fetchDishes(0, false);
    }
  }, [token, activeTab, fetchDishes]);

  // Open Restaurant Menu
  const openRestaurantMenu = async (rest: RestaurantItem) => {
    if (!token) return;
    setActiveRestaurant(rest);
    setLoadingMenu(true);
    try {
      const res = await apiFetch<{ restaurant: RestaurantItem; dishes: DishItem[] }>(
        `/api/restaurants/${rest.id}/menu`,
        token
      );
      setActiveRestaurant(res.restaurant);
      setMenuDishes(res.dishes);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load menu');
    } finally {
      setLoadingMenu(false);
    }
  };

  // Add to cart (enforces backend guardrails, handles restaurant switch cleanly, prevents duplicate clicks)
  const handleAddToCart = async (dishId: string, dishName: string, restaurantId?: string) => {
    if (!token || addingRef.current) return;
    if (!dishId) {
      showToast('Could not identify this dish. Please refresh and try again.');
      return;
    }
    addingRef.current = true;
    setAddingDishId(dishId);
    try {
      const updated = await apiFetch<CartView>('/api/cart/items', token, {
        method: 'POST',
        body: JSON.stringify({
          dish_id: dishId,
          restaurant_id: restaurantId,
          quantity: 1,
        }),
      });
      setCart(updated);
      setSidebarTab('cart');
      showToast('Item added to cart successfully!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Clear the cart before adding')) {
        if (window.confirm(`${msg}\n\nClear current cart and add ${dishName}?`)) {
          try {
            const updated = await apiFetch<CartView>('/api/cart/items', token, {
              method: 'POST',
              body: JSON.stringify({
                dish_id: dishId,
                restaurant_id: restaurantId,
                quantity: 1,
                clear_existing_cart: true,
              }),
            });
            setCart(updated);
            setSidebarTab('cart');
            showToast('Item added to cart successfully!');
          } catch (retryErr) {
            showToast(retryErr instanceof Error ? retryErr.message : 'Failed to update cart.');
          }
        }
      } else {
        showToast(msg || 'Failed to add item to cart.');
      }
    } finally {
      addingRef.current = false;
      setAddingDishId(null);
    }
  };

  // Live order tracking SSE
  useEffect(() => {
    if (!token || !user) return;
    const es = new EventSource(`/api/events?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (ev) => {
      const order = JSON.parse((ev as MessageEvent).data) as Order;
      if (user.role === 'customer' && order.user_id === user.id) {
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === order.id);
          return exists ? prev.map((o) => (o.id === order.id ? order : o)) : [order, ...prev];
        });
        setTrackedOrder((prev) => (prev && prev.id === order.id ? order : prev));
      }
      if (user.role === 'restaurant' && order.restaurant_id === user.restaurant_id) {
        setRestaurantOrders((prev) => {
          const exists = prev.some((o) => o.id === order.id);
          return exists ? prev.map((o) => (o.id === order.id ? order : o)) : [order, ...prev];
        });
      }
    });
    return () => es.close();
  }, [token, user]);

  // Personalized Welcome Message + Automatic Assistant Introduction once per session
  useEffect(() => {
    if (!user || user.role !== 'customer') return;
    if (welcomedUserIdRef.current === user.id) return;
    welcomedUserIdRef.current = user.id;
    setMessages((prev) => {
      if (prev.length > 0) return prev;
      const prefNote = user.allergens.length
        ? `${user.diet} diet, avoiding ${user.allergens.join(', ')}`
        : `${user.diet} diet`;
      return [
        {
          id: `welcome-${user.id}`,
          role: 'assistant',
          content: `Hey ${user.name}! 👋 Welcome to **Twiggy Genie**!\n\nI'm your personal food assistant. What are you craving today?\n\nI can help you discover restaurants, find delicious dishes, check your preferences (**${prefNote}** in **${user.city}**), and place food orders.`,
        },
        {
          id: `intro-${user.id}`,
          role: 'assistant',
          content: 'How can I help you today? 😊',
        },
      ];
    });
  }, [user]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || !token || sending || sendingRef.current) return;
    sendingRef.current = true;
    if (!textOverride) setInput('');
    setActiveTab('genie');
    setSending(true);
    setToolStatus('Understanding request...');

    const userMsg: UiMessage = { id: `u-${Date.now()}`, role: 'user', content: text };
    const assistantId = `a-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: 'assistant', content: '', traces: [] },
    ]);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20000);

    try {
      const resp = await fetch('/api/chat/stream', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: text, city: selectedCity }),
      });

      if (!resp.ok) {
        let errMsg = `Request failed (HTTP ${resp.status})`;
        try {
          const errJson = (await resp.json()) as { message?: string; error?: string };
          errMsg = errJson.message || errJson.error || errMsg;
        } catch {
          // ignore
        }
        throw new Error(errMsg);
      }

      const reader = resp.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalReply = '';

      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? '';

        for (const raw of events) {
          const lines = raw.split('\n');
          const evLine = lines.find((l) => l.startsWith('event: '));
          const dataLine = lines.find((l) => l.startsWith('data: '));
          if (!evLine || !dataLine) continue;
          const evName = evLine.slice(7).trim();
          const data = JSON.parse(dataLine.slice(6));

          if (evName === 'tool_call') {
            setToolStatus(data.label || `Running ${data.tool}...`);
          } else if (evName === 'tool_result') {
            const trace = data as ToolTrace;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, traces: [...(m.traces ?? []), trace] } : m
              )
            );
          } else if (evName === 'delta') {
            finalReply += data.chunk;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: finalReply } : m))
            );
          } else if (evName === 'error') {
            throw new Error(data.message || 'Genie AI service error');
          } else if (evName === 'done') {
            finalReply = data.reply;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: data.reply,
                      traces: data.tool_traces,
                      dishes: data.dishes,
                      restaurants: data.restaurants,
                      cart: data.cart,
                    }
                  : m
              )
            );
            if (data.open_checkout && data.preview) {
              setCheckoutPreview(data.preview);
              setActivePayment(null);
              setConfirmedOrder(null);
              setActiveTab('checkout');
            }
          }
        }
      }

      if (!finalReply) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: 'Sorry, I did not receive a complete response. Please try again.' }
              : m
          )
        );
      }

      await refreshCartAndOrders(token);
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, content: `Error: ${err instanceof Error ? err.message : String(err)}` }
            : m
        )
      );
    } finally {
      clearTimeout(timeoutId);
      setSending(false);
      setToolStatus(null);
      sendingRef.current = false;
    }
  };

  const saveProfile = async (toastMsg = 'Profile updated') => {
    if (!token) return;
    const res = await apiFetch<{ user: User }>('/api/profile', token, {
      method: 'PUT',
      body: JSON.stringify(profileForm),
    });
    setUser(res.user);
    setSelectedCity(res.user.city);
    showToast(toastMsg);
  };

  const resetAddressForm = (defaultCity = user?.city || 'Bengaluru') => {
    setAddrForm({
      label: 'Home',
      address_line: '',
      street_area: '',
      landmark: '',
      city: defaultCity,
      pincode: '',
      is_default: savedAddresses.length === 0,
    });
    setAddressError('');
  };

  const startAddAddress = () => {
    setEditingAddressId(null);
    resetAddressForm(user?.city || 'Bengaluru');
    setShowAddAddressForm(true);
  };

  const startEditAddress = (addr: SavedAddress) => {
    setShowAddAddressForm(false);
    setAddressError('');
    const normalizedLabel: 'Home' | 'Work' | 'Other' =
      addr.label === 'Home' || addr.label === 'Work' ? addr.label : 'Other';
    setAddrForm({
      label: normalizedLabel,
      address_line: addr.address_line,
      street_area: addr.street_area ?? '',
      landmark: addr.landmark ?? '',
      city: addr.city,
      pincode: addr.pincode ?? '',
      is_default: addr.is_default,
    });
    setEditingAddressId(addr.id);
  };

  const validateAddressForm = (): string | null => {
    if (!addrForm.address_line.trim()) return 'Full Address is required.';
    if (!addrForm.street_area.trim()) return 'Street / Area is required.';
    if (!addrForm.city.trim()) return 'City is required.';
    if (!/^\d{6}$/.test(addrForm.pincode.trim())) return 'Please enter a valid 6-digit pincode.';
    return null;
  };

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    const validationErr = validateAddressForm();
    if (validationErr) {
      setAddressError(validationErr);
      return;
    }
    setAddressError('');
    setAddressSaving(true);
    try {
      const payload = {
        label: addrForm.label,
        address_line: addrForm.address_line.trim(),
        street_area: addrForm.street_area.trim(),
        landmark: addrForm.landmark.trim(),
        city: addrForm.city,
        pincode: addrForm.pincode.trim(),
        is_default: addrForm.is_default,
      };
      const isEdit = Boolean(editingAddressId);
      const res = await apiFetch<{ addresses: SavedAddress[] }>(
        isEdit ? `/api/addresses/${editingAddressId}` : '/api/addresses',
        token,
        {
          method: isEdit ? 'PUT' : 'POST',
          body: JSON.stringify(payload),
        }
      );
      setSavedAddresses(res.addresses);
      const me = await apiFetch<{ user: User }>('/api/auth/me', token);
      setUser(me.user);
      setSelectedCity(me.user.city);
      setProfileForm((f) => ({ ...f, address: me.user.address, city: me.user.city }));
      setShowAddAddressForm(false);
      setEditingAddressId(null);
      resetAddressForm(me.user.city);
      showToast(isEdit ? 'Address updated successfully' : 'Address saved successfully');
    } catch (err) {
      setAddressError(err instanceof Error ? err.message : 'Could not save address.');
    } finally {
      setAddressSaving(false);
    }
  };

  const handleSetDefaultAddress = async (addressId: string) => {
    if (!token) return;
    try {
      const res = await apiFetch<{ addresses: SavedAddress[] }>(`/api/addresses/${addressId}/default`, token, {
        method: 'POST',
      });
      setSavedAddresses(res.addresses);
      const me = await apiFetch<{ user: User }>('/api/auth/me', token);
      setUser(me.user);
      setSelectedCity(me.user.city);
      setProfileForm((f) => ({ ...f, address: me.user.address, city: me.user.city }));
      showToast('Default delivery address updated');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update default address');
    }
  };

  const handleDeleteAddress = async (addr: SavedAddress) => {
    if (!token) return;
    if (!window.confirm(`Delete "${addr.label}" address (${addr.address_line})?`)) return;
    try {
      const res = await apiFetch<{ addresses: SavedAddress[] }>(`/api/addresses/${addr.id}`, token, {
        method: 'DELETE',
      });
      setSavedAddresses(res.addresses);
      if (editingAddressId === addr.id) {
        setEditingAddressId(null);
      }
      const me = await apiFetch<{ user: User }>('/api/auth/me', token);
      setUser(me.user);
      setSelectedCity(me.user.city);
      setProfileForm((f) => ({ ...f, address: me.user.address, city: me.user.city }));
      showToast('Address deleted');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete address');
    }
  };

  const renderInlineAddressForm = (isEdit: boolean) => (
    <form className="addr-inline-form" onSubmit={handleSaveAddress} noValidate>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <strong style={{ fontSize: 13.5, color: 'var(--text)' }}>
          {isEdit ? 'Edit Delivery Address' : 'Add New Delivery Address'}
        </strong>
        <div className="addr-type-pills">
          {(['Home', 'Work', 'Other'] as const).map((type) => (
            <button
              key={type}
              type="button"
              className={`addr-type-pill ${addrForm.label === type ? 'active' : ''}`}
              onClick={() => setAddrForm((f) => ({ ...f, label: type }))}
            >
              {type}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label>Full Address *</label>
        <input
          placeholder="Flat / House No., Building Name"
          value={addrForm.address_line}
          onChange={(e) => setAddrForm((f) => ({ ...f, address_line: e.target.value }))}
          required
        />
      </div>

      <div className="addr-form-grid-2">
        <div className="field">
          <label>Street / Area *</label>
          <input
            placeholder="e.g. MG Road, Indiranagar"
            value={addrForm.street_area}
            onChange={(e) => setAddrForm((f) => ({ ...f, street_area: e.target.value }))}
            required
          />
        </div>
        <div className="field">
          <label>Landmark (optional)</label>
          <input
            placeholder="e.g. Near Metro Station"
            value={addrForm.landmark}
            onChange={(e) => setAddrForm((f) => ({ ...f, landmark: e.target.value }))}
          />
        </div>
      </div>

      <div className="addr-form-grid-2">
        <div className="field">
          <label>City *</label>
          <select
            value={addrForm.city}
            onChange={(e) => setAddrForm((f) => ({ ...f, city: e.target.value }))}
          >
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Pincode *</label>
          <input
            placeholder="6-digit pincode"
            maxLength={6}
            inputMode="numeric"
            value={addrForm.pincode}
            onChange={(e) => setAddrForm((f) => ({ ...f, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
            required
          />
        </div>
      </div>

      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', color: 'var(--text)' }}>
        <input
          type="checkbox"
          checked={addrForm.is_default}
          onChange={(e) => setAddrForm((f) => ({ ...f, is_default: e.target.checked }))}
        />
        <span>Set as Default Address</span>
      </label>

      {addressError && <div className="addr-error-text">{addressError}</div>}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn btn-sm"
          disabled={addressSaving}
          onClick={() => {
            setShowAddAddressForm(false);
            setEditingAddressId(null);
            setAddressError('');
          }}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary" disabled={addressSaving} style={{ padding: '8px 16px' }}>
          {addressSaving ? 'Saving...' : 'Save Address'}
        </button>
      </div>
    </form>
  );

  const updateQty = async (dishId: string, qty: number) => {
    if (!token) return;
    const updated = await apiFetch<CartView>(`/api/cart/items/${dishId}`, token, {
      method: 'PATCH',
      body: JSON.stringify({ quantity: qty }),
    });
    setCart(updated);
  };

  const clearUserCart = async () => {
    if (!token) return;
    const updated = await apiFetch<CartView>('/api/cart', token, { method: 'DELETE' });
    setCart(updated);
  };

  const loadAdminHistory = useCallback(
    async (tk?: string | null) => {
      const activeTk = tk ?? token;
      if (!activeTk) return;
      setAdminLoading(true);
      try {
        const data = await apiFetch<RestaurantAdminDashboard>('/api/restaurant/admin-history', activeTk);
        setAdminData(data);
        const [y, m] = data.today_date.split('-').map(Number);
        const daysInCur = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const defaultFrom = { year: y, month: m, day: 1 };
        const defaultTo = { year: y, month: m, day: daysInCur };
        setAdminAppliedFrom((prev) => prev ?? defaultFrom);
        setAdminAppliedTo((prev) => prev ?? defaultTo);
        setAdminDraftFrom((prev) => prev ?? defaultFrom);
        setAdminDraftTo((prev) => prev ?? defaultTo);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to load Admin Dashboard');
      } finally {
        setAdminLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    if (!adminFilterOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (adminFilterRef.current && !adminFilterRef.current.contains(e.target as Node)) {
        setAdminFilterOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [adminFilterOpen]);

  const acceptRestaurantOrder = async (orderId: string) => {
    if (!token) return;
    const updated = await apiFetch<Order>(`/api/restaurant/orders/${orderId}/accept`, token, {
      method: 'POST',
    });
    setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
    setRestaurantOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
    setTrackedOrder((prev) => (prev && prev.id === orderId ? updated : prev));
    void loadAdminHistory(token);
    showToast(`Order ${orderId} accepted & saved to Admin Dashboard!`);
  };

  const rejectRestaurantOrder = async (orderId: string) => {
    if (!token) return;
    const updated = await apiFetch<Order>(`/api/restaurant/orders/${orderId}/reject`, token, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Item unavailable at restaurant' }),
    });
    setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
    setRestaurantOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
    setTrackedOrder((prev) => (prev && prev.id === orderId ? updated : prev));
    void loadAdminHistory(token);
    showToast(`Order ${orderId} rejected & recorded as loss in Admin Dashboard`);
  };

  const updateRestaurantStage = async (orderId: string, status: string) => {
    if (!token) return;
    try {
      const updated = await apiFetch<Order>(`/api/restaurant/orders/${orderId}/status`, token, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setRestaurantOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setTrackedOrder((prev) => (prev && prev.id === orderId ? updated : prev));
      void loadAdminHistory(token);
      showToast(`Order ${orderId} → ${updated.status}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Status update failed');
    }
  };

  const cancelUserOrder = async (orderId: string, reason = 'Cancelled by customer') => {
    if (!token) return;
    try {
      const updated = await apiFetch<Order>(`/api/orders/${orderId}/cancel`, token, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setTrackedOrder((prev) => (prev && prev.id === orderId ? updated : prev));
      setCancelTargetOrder(null);
      showToast(
        updated.refund_status === 'REFUNDED'
          ? `Order ${orderId} cancelled & refund initiated`
          : `Order ${orderId} cancelled`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cancellation failed');
    }
  };

  const openCheckout = async () => {
    if (!token) return;
    try {
      const prev = await apiFetch<NonNullable<typeof checkoutPreview>>('/api/orders/preview', token, {
        method: 'POST',
      });
      setCheckoutPreview(prev);
      setActivePayment(null);
      setConfirmedOrder(null);
      setActiveTab('checkout');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not preview order');
    }
  };

  const initiateCheckoutPayment = async () => {
    if (!token || !checkoutPreview) return;
    setPayBusy(true);
    try {
      const { payment } = await apiFetch<{ payment: PaymentRecord }>('/api/payments/create', token, {
        method: 'POST',
        body: JSON.stringify({
          confirmation_id: checkoutPreview.confirmation_id,
          method: payMethod,
          provider:
            payMethod === 'UPI'
              ? showQrCode
                ? 'UPI QR'
                : upiId.trim()
                ? `${payProvider} (${upiId.trim()})`
                : payProvider
              : undefined,
        }),
      });
      setActivePayment(payment);
      if (payMethod === 'UPI' && !showQrCode && payment.upi_uri) {
        const deepLink =
          payProvider === 'Google Pay'
            ? payment.upi_uri.replace('upi://', 'tez://upi/')
            : payProvider === 'PhonePe'
            ? payment.upi_uri.replace('upi://', 'phonepe://')
            : payProvider === 'Paytm'
            ? payment.upi_uri.replace('upi://', 'paytmmp://')
            : payment.upi_uri;
        window.location.href = deepLink;
      }
      if (payMethod === 'COD') {
        const order = await apiFetch<Order>('/api/orders', token, {
          method: 'POST',
          body: JSON.stringify({
            confirmation_id: checkoutPreview.confirmation_id,
            high_value_confirmed: checkoutPreview.requires_high_value_confirm,
            payment_id: payment.id,
            payment_method: 'COD',
            payment_provider: 'Cash on Delivery',
          }),
        });
        setConfirmedOrder(order);
        await refreshCartAndOrders(token);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Payment initiation failed');
    } finally {
      setPayBusy(false);
    }
  };

  // Auto-poll UPI payment status (never fakes success; reacts only to real backend PAID/FAILED status)
  useEffect(() => {
    if (!token || !activePayment || !checkoutPreview) return;
    if (activeTab !== 'checkout' || activePayment.method !== 'UPI' || activePayment.status !== 'PENDING') return;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch<{ payment: PaymentRecord }>(`/api/payments/${activePayment.id}`, token);
        if (res.payment.status !== activePayment.status) {
          setActivePayment(res.payment);
          if (res.payment.status === 'PAID') {
            const order = await apiFetch<Order>('/api/orders', token, {
              method: 'POST',
              body: JSON.stringify({
                confirmation_id: checkoutPreview.confirmation_id,
                high_value_confirmed: checkoutPreview.requires_high_value_confirm,
                payment_id: res.payment.id,
                payment_method: res.payment.method,
                payment_provider: res.payment.provider,
              }),
            });
            setConfirmedOrder(order);
            await refreshCartAndOrders(token);
            showToast('Payment Successful! Enjoy your order!');
          } else if (res.payment.status === 'FAILED') {
            showToast('Payment was not completed. Please try again.');
          }
        }
      } catch {
        // ignore transient poll error
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [token, activePayment, checkoutPreview, activeTab, refreshCartAndOrders]);

  const reorderItems = async (order: Order) => {
    if (!token) return;
    try {
      await apiFetch('/api/cart', token, { method: 'DELETE' });
      for (const item of order.items) {
        await apiFetch('/api/cart/items', token, {
          method: 'POST',
          body: JSON.stringify({ dish_id: item.dish_id, quantity: item.quantity }),
        });
      }
      await refreshCartAndOrders(token);
      setSidebarTab('cart');
      showToast(`Loaded items from ${order.restaurant_name} into cart`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not reorder');
    }
  };

  const renderDishCard = (d: DishItem, showRestaurant = true) => (
    <DishCard
      key={d.id}
      d={d}
      showRestaurant={showRestaurant}
      onAdd={handleAddToCart}
      addingDishId={addingDishId}
    />
  );

  if (!token || !user) {
    return (
      <AuthPage
        onAuthenticated={(newToken, newUser, remember) => {
          if (remember) {
            localStorage.setItem('twiggy_token', newToken);
            sessionStorage.removeItem('twiggy_token');
          } else {
            sessionStorage.setItem('twiggy_token', newToken);
            localStorage.removeItem('twiggy_token');
          }
          setOrders([]);
          setRestaurantOrders([]);
          setShowAdminDashboard(false);
          setAdminData(null);
          setAdminSelectedDay(null);
          setAdminAppliedFrom(null);
          setAdminAppliedTo(null);
          setAdminDraftFrom(null);
          setAdminDraftTo(null);
          setAdminFilterOpen(false);
          setAdminSearch('');
          setToken(newToken);
          setUser(newUser);
          setSelectedCity(newUser.city);
          setActiveTab(newUser.role === 'restaurant' ? 'restaurant' : 'genie');
          refreshCartAndOrders(newToken, newUser.role);
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <main className={`main-grid ${user.role === 'restaurant' ? 'restaurant-mode' : ''}`}>
        {/* Left Sidebar */}
        <aside className="left-sidebar">
          <div className="sidebar-brand">
            <div className="sidebar-brand-mark" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4 16H20C20 11.58 16.42 8 12 8C7.58 8 4 11.58 4 16Z"
                  fill="#ffffff"
                />
                <rect x="3" y="17.2" width="18" height="2.2" rx="1.1" fill="#ffffff" />
                <circle cx="12" cy="5.5" r="1.6" fill="#fef08a" />
              </svg>
            </div>
            <div>
              <div className="sidebar-brand-title">Twiggy Genie</div>
              <div className="sidebar-brand-sub">Fresh Food Delivery</div>
            </div>
          </div>

          <nav className="sidebar-nav">
            <div className="sidebar-section-label">Menu</div>
            {user.role === 'restaurant' ? (
              <>
                <button
                  className={`sidebar-item ${activeTab === 'restaurant' && !showAdminDashboard ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab('restaurant');
                    setShowAdminDashboard(false);
                    setAdminFilterOpen(false);
                    refreshCartAndOrders(token, 'restaurant');
                  }}
                >
                  <Store size={17} /> Restaurant ({user.restaurant_id})
                </button>
                <button
                  className={`sidebar-item ${activeTab === 'restaurant' && showAdminDashboard ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab('restaurant');
                    setShowAdminDashboard(true);
                    void loadAdminHistory(token);
                  }}
                >
                  <BarChart3 size={17} /> Admin Dashboard
                </button>
              </>
            ) : (
              <>
                <button
                  className={`sidebar-item ${activeTab === 'genie' ? 'active' : ''}`}
                  onClick={() => setActiveTab('genie')}
                >
                  <Sparkles size={17} /> Chat with Genie
                </button>
                <button
                  className={`sidebar-item ${activeTab === 'restaurants' ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab('restaurants');
                    setActiveRestaurant(null);
                  }}
                >
                  <Store size={17} /> Browse Restaurants
                </button>
                <button
                  className={`sidebar-item ${activeTab === 'dishes' ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab('dishes');
                    setActiveRestaurant(null);
                  }}
                >
                  <UtensilsCrossed size={17} /> Explore Dishes
                </button>
                <button
                  className={`sidebar-item ${activeTab === 'orders' || activeTab === 'track' ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab('orders');
                    refreshCartAndOrders(token, user.role);
                  }}
                >
                  <Package size={17} />
                  <span>My Orders</span>
                  <span className="sidebar-count">{orders.length}</span>
                </button>
                <button
                  className={`sidebar-item ${activeTab === 'profile' ? 'active' : ''}`}
                  onClick={() => setActiveTab('profile')}
                >
                  <UserIcon size={17} /> Profile
                </button>
                <button
                  className={`sidebar-item ${activeTab === 'settings' ? 'active' : ''}`}
                  onClick={() => setActiveTab('settings')}
                >
                  <Settings size={17} /> Settings
                </button>
              </>
            )}
          </nav>

          <div className="sidebar-footer">
            {user.role !== 'restaurant' && (
              <>
                <div className="sidebar-section-label" style={{ padding: '0 2px', marginBottom: 0 }}>
                  Location &amp; Preferences
                </div>
                <div className="sidebar-city-wrap">
                  <MapPin size={14} color="#ea580c" style={{ flexShrink: 0 }} />
                  <select
                    className="sidebar-city-select"
                    value={selectedCity}
                    onChange={(e) => {
                      const newCity = e.target.value;
                      setSelectedCity(newCity);
                      if (newCity !== 'all') {
                        apiFetch('/api/profile', token, {
                          method: 'PUT',
                          body: JSON.stringify({ city: newCity }),
                        }).then(() => {
                          setUser((u) => (u ? { ...u, city: newCity } : u));
                        }).catch(() => {});
                      }
                    }}
                  >
                    <option value="all">All 6 Cities</option>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>

                <div className="sidebar-pref-row">
                  <span className="sidebar-pref-chip">{user.diet.toUpperCase()}</span>
                  <span className="sidebar-pref-chip">₹{user.budget}</span>
                  {user.allergens.length > 0 && (
                    <span className="sidebar-pref-chip danger">
                      No {user.allergens.join(', ')}
                    </span>
                  )}
                </div>
              </>
            )}

            <div className="sidebar-user-card">
              <div className="sidebar-avatar">
                {user.name.slice(0, 2).toUpperCase()}
              </div>
              <div className="sidebar-user-info">
                <div className="sidebar-user-name" title={user.name}>{user.name}</div>
                <div className="sidebar-user-role">{user.role}</div>
              </div>
              <button
                type="button"
                className="sidebar-logout-btn"
                title="Log out"
                aria-label="Log out"
                onClick={() => {
                  localStorage.removeItem('twiggy_token');
                  sessionStorage.removeItem('twiggy_token');
                  localStorage.removeItem('twiggy_tracked_order_id');
                  setToken(null);
                  setUser(null);
                  setOrders([]);
                  setRestaurantOrders([]);
                  setShowAdminDashboard(false);
                  setAdminData(null);
                  setAdminSelectedDay(null);
                  setAdminAppliedFrom(null);
                  setAdminAppliedTo(null);
                  setAdminDraftFrom(null);
                  setAdminDraftTo(null);
                  setAdminFilterOpen(false);
                  setAdminSearch('');
                  setCart(null);
                  setTrackedOrder(null);
                  setMessages([]);
                  setSavedAddresses([]);
                  setActiveRestaurant(null);
                  setCheckoutPreview(null);
                  setActivePayment(null);
                  setConfirmedOrder(null);
                  welcomedUserIdRef.current = null;
                  lastRestKeyRef.current = '';
                  lastDishKeyRef.current = '';
                }}
              >
                <LogOut size={14} />
              </button>
            </div>
          </div>
        </aside>

        {/* Center Content Panel */}
        <section className="panel">
          {activeTab === 'home' && (
            <div className="scroll-body">
              <div className="dash-hero">
                <div>
                  <h2 className="dash-hero-title">Good to see you, {user.name}</h2>
                  <p className="dash-hero-sub">
                    Curated for your <strong>{user.diet}</strong> profile in{' '}
                    <strong>{selectedCity === 'all' ? 'All 6 Cities' : selectedCity}</strong> · Budget ₹{user.budget}
                  </p>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn btn-primary" onClick={() => setActiveTab('genie')}>
                    <Sparkles size={15} /> Ask Genie AI
                  </button>
                  <button className="btn" onClick={() => setActiveTab('restaurants')}>
                    <Store size={15} /> Browse Restaurants
                  </button>
                </div>
              </div>

              <div className="kpi-grid">
                <div className="kpi-card">
                  <span className="kpi-lbl">Partner Restaurants</span>
                  <span className="kpi-val">{restaurants.length}</span>
                </div>
                <div className="kpi-card">
                  <span className="kpi-lbl">Matching Dishes</span>
                  <span className="kpi-val">{dishesTotal}</span>
                </div>
                <div className="kpi-card">
                  <span className="kpi-lbl">Active Diet Guardrail</span>
                  <span className="kpi-val" style={{ color: 'var(--purple)' }}>{user.diet.toUpperCase()}</span>
                </div>
                <div className="kpi-card">
                  <span className="kpi-lbl">Default Budget</span>
                  <span className="kpi-val" style={{ color: 'var(--accent-hover)' }}>₹{user.budget}</span>
                </div>
              </div>

              <div className="category-strip">
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)' }}>Quick Categories:</span>
                {['Biryani', 'North Indian', 'South Indian', 'Desserts', 'Healthy', 'Chinese'].map((cat) => (
                  <button
                    key={cat}
                    className="category-pill"
                    onClick={() => {
                      setDishCuisine(cat);
                      setActiveTab('dishes');
                    }}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {orders.length > 0 && (
                <div className="recent-order-banner">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <Package size={16} color="var(--accent-hover)" />
                    <span style={{ fontSize: 13 }}>
                      <strong>Latest Order {orders[0].id}</strong> · {orders[0].restaurant_name} · ₹{orders[0].total}
                    </span>
                    <span className={`status-badge ${orders[0].status}`}>{orders[0].status}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        localStorage.setItem('twiggy_tracked_order_id', orders[0].id);
                        setTrackedOrder(orders[0]);
                        setActiveTab('track');
                      }}
                    >
                      Track Order
                    </button>
                    <button className="btn btn-sm" onClick={() => setActiveTab('orders')}>
                      All Orders ({orders.length})
                    </button>
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>
                  Top Restaurants in {selectedCity === 'all' ? 'All Cities' : selectedCity} ({restaurants.length})
                </h3>
                <button className="btn btn-sm" onClick={() => setActiveTab('restaurants')}>
                  Explore All →
                </button>
              </div>

              <div className="cards-grid">
                {restaurants.slice(0, 6).map((r) => (
                  <div
                    key={r.id}
                    className="food-card"
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      setActiveTab('restaurants');
                      openRestaurantMenu(r);
                    }}
                  >
                    <div className={`food-card-accent ${r.is_open ? '' : 'closed'}`} />
                    <div className="food-card-body">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 15 }}>{r.name}</strong>
                            <span
                              className="badge"
                              title="Restaurant ID"
                              style={{
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                fontSize: 10.5,
                                fontWeight: 700,
                                color: 'var(--purple-dark)',
                                background: 'var(--purple-soft)',
                                padding: '2px 6px',
                              }}
                            >
                              {r.id}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                            {r.cuisine} · {r.city}
                          </div>
                        </div>
                        <span className="rating-pill">
                          <Star size={11} fill="currentColor" /> {r.rating}
                        </span>
                      </div>
                      <div className="card-metrics-strip">
                        <div>
                          <div className="card-metric-val">{r.estimated_eta_minutes} min</div>
                          <div className="card-metric-lbl">ETA</div>
                        </div>
                        <div>
                          <div className="card-metric-val">{r.distance_km} km</div>
                          <div className="card-metric-lbl">Distance</div>
                        </div>
                        <div>
                          <div className="card-metric-val">{r.dish_count ?? 25}</div>
                          <div className="card-metric-lbl">Dishes</div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto' }}>
                        <span className={`badge ${r.is_open ? 'badge-open' : 'badge-closed'}`}>
                          {r.is_open ? 'Open Now' : 'Closed'}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--purple)' }}>Explore Menu →</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>Popular Dishes ({dishesTotal} in catalogue)</h3>
                <button className="btn btn-sm" onClick={() => setActiveTab('dishes')}>
                  View All Dishes →
                </button>
              </div>

              <div className="cards-grid">
                {dishes.slice(0, 6).map((d) => renderDishCard(d))}
              </div>
            </div>
          )}

          {activeTab === 'restaurants' && !activeRestaurant && (
            <>
              <div className="scroll-body">
                <div className="orders-hero-head" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <h2>Browse Restaurants</h2>
                      <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                        Discover top-rated kitchens near you with live delivery estimates
                      </div>
                    </div>
                    <span className="pill pill-accent" style={{ fontSize: 13, fontWeight: 800 }}>
                      {restaurants.length} {restaurants.length === 1 ? 'Restaurant' : 'Restaurants'}
                    </span>
                  </div>
                  <div className="filter-bar" style={{ padding: '8px 12px', background: 'rgba(255,255,255,0.85)' }}>
                    <Search size={14} color="var(--muted)" />
                    <input
                      placeholder="Search restaurant, cuisine, dish..."
                      value={restQuery}
                      onChange={(e) => setRestQuery(e.target.value)}
                    />
                    <select value={selectedCity} onChange={(e) => setSelectedCity(e.target.value)}>
                      <option value="all">All 6 Cities</option>
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select value={restCuisine} onChange={(e) => setRestCuisine(e.target.value)}>
                      <option value="all">All Cuisines</option>
                      {CUISINES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select value={restMinRating} onChange={(e) => setRestMinRating(e.target.value)}>
                      <option value="">Any Rating</option>
                      <option value="4">4.0+ Rating</option>
                      <option value="4.5">4.5+ Rating</option>
                    </select>
                    <select value={restMaxEta} onChange={(e) => setRestMaxEta(e.target.value)}>
                      <option value="">Any Delivery Time</option>
                      <option value="30">Under 30 mins</option>
                      <option value="40">Under 40 mins</option>
                      <option value="50">Under 50 mins</option>
                    </select>
                    <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={restOpenOnly}
                        onChange={(e) => setRestOpenOnly(e.target.checked)}
                      />
                      Open only
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setRestQuery('');
                        setDebouncedRestQuery('');
                        setRestCuisine('all');
                        setRestOpenOnly(false);
                        setRestMinRating('');
                        setRestMaxEta('');
                        lastRestKeyRef.current = '';
                      }}
                    >
                      Reset
                    </button>
                  </div>
                </div>
                {loadingRests ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                    Loading restaurants...
                  </div>
                ) : restaurants.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                    No restaurants match your filters.
                  </div>
                ) : (
                  <div className="cards-grid">
                    {restaurants.map((r) => (
                      <div key={r.id} className="food-card">
                        <div className={`food-card-accent ${r.is_open ? '' : 'closed'}`} />
                        <div className="food-card-body">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: 15.5, lineHeight: 1.3 }}>{r.name}</strong>
                                <span
                                  className="badge"
                                  title="Restaurant ID"
                                  style={{
                                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                    fontSize: 10.5,
                                    fontWeight: 700,
                                    color: 'var(--purple-dark)',
                                    background: 'var(--purple-soft)',
                                    padding: '2px 6px',
                                  }}
                                >
                                  {r.id}
                                </span>
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 4, marginTop: 3 }}>
                                <MapPin size={12} /> {r.city} · {r.cuisine}
                              </div>
                            </div>
                            <span className="rating-pill">
                              <Star size={11} fill="currentColor" /> {r.rating}
                            </span>
                          </div>
                          <div style={{ fontSize: 12.5, color: '#475569', lineHeight: 1.45 }}>{r.safe_description}</div>
                          <div className="card-metrics-strip">
                            <div>
                              <div className="card-metric-val">{r.estimated_eta_minutes} min</div>
                              <div className="card-metric-lbl">Delivery ETA</div>
                            </div>
                            <div>
                              <div className="card-metric-val">{r.distance_km} km</div>
                              <div className="card-metric-lbl">Distance</div>
                            </div>
                            <div>
                              <div className="card-metric-val">{r.dish_count ?? 25}</div>
                              <div className="card-metric-lbl">Menu Items</div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 'auto', paddingTop: 4 }}>
                            <span className={`badge ${r.is_open ? 'badge-open' : 'badge-closed'}`}>
                              {r.is_open ? 'Open Now' : 'Closed'}
                            </span>
                            <button
                              className="btn btn-primary"
                              style={{ flex: 1, justifyContent: 'center', padding: '9px 14px' }}
                              onClick={() => openRestaurantMenu(r)}
                            >
                              View Menu ({r.dish_count ?? 25})
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === 'restaurants' && activeRestaurant && (
            <>
              <div className="panel-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button className="btn btn-sm" onClick={() => setActiveRestaurant(null)}>
                    <ArrowLeft size={14} /> Back
                  </button>
                  <div>
                    <div style={{ fontWeight: 700 }}>{activeRestaurant.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 400 }}>
                      {activeRestaurant.city} · {activeRestaurant.cuisine} · ★ {activeRestaurant.rating} · ETA ~
                      {activeRestaurant.estimated_eta_minutes}m ·{' '}
                      {activeRestaurant.is_open ? 'Open' : 'Closed'}
                    </div>
                  </div>
                </div>
                <span className="pill">{menuDishes.length} dishes</span>
              </div>

              <div className="scroll-body">
                {loadingMenu ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                    Loading menu...
                  </div>
                ) : (
                  <div className="cards-grid">{menuDishes.map((d) => renderDishCard(d, false))}</div>
                )}
              </div>
            </>
          )}

          {activeTab === 'dishes' && (
            <>
              <div className="scroll-body">
                <div className="orders-hero-head" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div>
                      <h2>Explore Dishes</h2>
                      <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                        Filter by budget, delivery time, cuisine, and dietary preferences
                      </div>
                    </div>
                    <span className="pill pill-accent" style={{ fontSize: 13, fontWeight: 800 }}>
                      {dishesTotal} {dishesTotal === 1 ? 'Dish' : 'Dishes'}
                    </span>
                  </div>
                  <div className="filter-bar" style={{ padding: '8px 12px', background: 'rgba(255,255,255,0.85)' }}>
                    <Search size={14} color="var(--muted)" />
                    <input
                      placeholder="Search Paneer Tikka, Idli, Biryani..."
                      value={dishQuery}
                      onChange={(e) => setDishQuery(e.target.value)}
                    />
                    <select value={selectedCity} onChange={(e) => setSelectedCity(e.target.value)}>
                      <option value="all">All 6 Cities</option>
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select value={dishCuisine} onChange={(e) => setDishCuisine(e.target.value)}>
                      <option value="all">All Cuisines</option>
                      {CUISINES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <select value={dishVegType} onChange={(e) => setDishVegType(e.target.value)}>
                      <option value="all">All Types</option>
                      <option value="veg">Veg</option>
                      <option value="egg">Egg</option>
                      <option value="nonveg">Non-Veg</option>
                    </select>
                    <select
                      value={dishBudgetPreset}
                      onChange={(e) => {
                        const v = e.target.value;
                        setDishBudgetPreset(v);
                        if (v === 'all') {
                          setDishMinPrice('');
                          setDishMaxPrice('');
                        } else if (v === 'under100') {
                          setDishMinPrice('');
                          setDishMaxPrice('100');
                        } else if (v === '100-200') {
                          setDishMinPrice('100');
                          setDishMaxPrice('200');
                        } else if (v === '200-300') {
                          setDishMinPrice('200');
                          setDishMaxPrice('300');
                        } else if (v === '300-500') {
                          setDishMinPrice('300');
                          setDishMaxPrice('500');
                        } else if (v === '500-1000') {
                          setDishMinPrice('500');
                          setDishMaxPrice('1000');
                        }
                      }}
                    >
                      <option value="all">All Budgets</option>
                      <option value="under100">Under ₹100</option>
                      <option value="100-200">₹100–₹200</option>
                      <option value="200-300">₹200–₹300</option>
                      <option value="300-500">₹300–₹500</option>
                      <option value="500-1000">₹500–₹1000</option>
                    </select>
                    <input
                      type="number"
                      placeholder="Min ₹"
                      style={{ width: 72 }}
                      value={dishMinPrice}
                      onChange={(e) => {
                        setDishBudgetPreset('custom');
                        setDishMinPrice(e.target.value);
                      }}
                    />
                    <input
                      type="number"
                      placeholder="Max ₹"
                      style={{ width: 72 }}
                      value={dishMaxPrice}
                      onChange={(e) => {
                        setDishBudgetPreset('custom');
                        setDishMaxPrice(e.target.value);
                      }}
                    />
                    <select value={dishMinRating} onChange={(e) => setDishMinRating(e.target.value)}>
                      <option value="">Any Rating</option>
                      <option value="4">4.0+</option>
                      <option value="4.5">4.5+</option>
                    </select>
                    <select value={dishSort} onChange={(e) => setDishSort(e.target.value)}>
                      <option value="rating">Sort: Top Rated</option>
                      <option value="price_asc">Price: Low to High</option>
                      <option value="price_desc">Price: High to Low</option>
                      <option value="eta_asc">Fastest Delivery</option>
                    </select>
                    <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={dishMaxEta === '30'}
                        onChange={(e) => setDishMaxEta(e.target.checked ? '30' : '')}
                      />
                      Under 30m
                    </label>
                    <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={dishJainOnly}
                        onChange={(e) => setDishJainOnly(e.target.checked)}
                      />
                      Jain
                    </label>
                    <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={dishSafeOnly}
                        onChange={(e) => setDishSafeOnly(e.target.checked)}
                      />
                      Safe for me
                    </label>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setDishQuery('');
                        setDebouncedDishQuery('');
                        setDishCuisine('all');
                        setDishVegType('all');
                        setDishBudgetPreset('all');
                        setDishMinPrice('');
                        setDishMaxPrice('');
                        setDishMaxEta('');
                        setDishMinRating('');
                        setDishSort('rating');
                        setDishJainOnly(false);
                        setDishSafeOnly(false);
                        lastDishKeyRef.current = '';
                      }}
                    >
                      Reset
                    </button>
                  </div>
                </div>
                {loadingDishes && dishes.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                    Loading dishes...
                  </div>
                ) : dishes.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                    No dishes match your filters.
                  </div>
                ) : (
                  <>
                    <div className="cards-grid">{dishes.map((d) => renderDishCard(d, true))}</div>
                    {dishes.length < dishesTotal && (
                      <div style={{ textAlign: 'center', padding: 12 }}>
                        <button
                          className="btn"
                          disabled={loadingDishes}
                          onClick={() => fetchDishes(dishOffset + 48, true)}
                        >
                          {loadingDishes
                            ? 'Loading...'
                            : `Load More (${dishes.length} of ${dishesTotal})`}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}

          {activeTab === 'genie' && (
            <>
              <div style={{ padding: '16px 20px 0' }}>
                <div className="orders-hero-head" style={{ padding: '14px 18px' }}>
                  <div>
                    <h2 style={{ fontSize: 20 }}>Chat with Genie</h2>
                    <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>
                      Tell us what you are craving and we will handle the rest
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="pill pill-accent" style={{ fontSize: 12, fontWeight: 800 }}>
                      {user.diet.toUpperCase()} · {selectedCity === 'all' ? 'All Cities' : selectedCity}
                    </span>
                    <button
                      className="btn btn-sm"
                      onClick={async () => {
                        await apiFetch('/api/chat/session', token, { method: 'DELETE' });
                        welcomedUserIdRef.current = null;
                        setMessages([]);
                        setUser((u) => (u ? { ...u } : u));
                      }}
                    >
                      New Chat
                    </button>
                  </div>
                </div>
              </div>

              {!messages.some((m) => m.role === 'user') && (
                <div className="suggestions" style={{ flexWrap: 'wrap', paddingBottom: 10 }}>
                  {SUGGESTIONS.map((s) => (
                    <button key={s} className="chip-btn" onClick={() => sendMessage(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              )}

              <div className="chat-messages">
                {messages.length === 0 && (
                  <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--muted)', maxWidth: 440 }}>
                    <Sparkles size={32} color="var(--accent)" />
                    <h3>Ask Genie to search or order food</h3>
                    <p style={{ fontSize: 13 }}>
                      Genie helps you discover restaurants and dishes that match your{' '}
                      <strong>{user.diet}</strong> diet and{' '}
                      <strong>{user.allergens.join(', ') || 'no allergy'}</strong> preferences.
                    </p>
                  </div>
                )}

                {messages.map((m) => (
                  <div key={m.id} className={`msg msg-${m.role}`}>
                    {m.traces && m.traces.length > 0 && (
                      <div className="trace-list">
                        {m.traces.map((t, idx) => {
                          const traceKey = `${m.id}-${idx}`;
                          const isOpen = expandedTrace === traceKey;
                          return (
                            <div key={traceKey}>
                            <button
                              className={`trace-chip ${t.ok ? 'ok' : 'err'}`}
                              onClick={() => setExpandedTrace(isOpen ? null : traceKey)}
                            >
                              {t.ok ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                              {t.tool} · {t.ok ? 'Completed' : 'Failed'} ({t.duration_ms}ms)
                              {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                            </button>
                            {isOpen && (
                              <div className="trace-detail" style={{ fontFamily: 'inherit', whiteSpace: 'normal' }}>
                                <div style={{ marginBottom: 4 }}>
                                  <strong>Inputs:</strong>{' '}
                                  <code>{Object.keys(t.args).length ? JSON.stringify(t.args) : 'none'}</code>
                                </div>
                                <details>
                                  <summary style={{ cursor: 'pointer', color: '#9ca3af' }}>Raw output</summary>
                                  <pre style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>
                                    {JSON.stringify(t.result, null, 2)}
                                  </pre>
                                </details>
                              </div>
                            )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {m.role === 'assistant' ? (
                      m.content ? (
                        <MarkdownText content={m.content} />
                      ) : (
                        <span>{sending ? toolStatus || 'Running...' : ''}</span>
                      )
                    ) : (
                      <div>{m.content}</div>
                    )}
                    {m.restaurants && m.restaurants.length > 0 && (
                      <div className="chat-cards-grid">
                        {m.restaurants.map((r) => (
                          <div key={r.id} className="chat-result-card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: 14 }}>{r.name}</strong>
                                <span
                                  className="badge"
                                  title="Restaurant ID"
                                  style={{
                                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                                    fontSize: 10,
                                    fontWeight: 700,
                                    color: 'var(--purple-dark)',
                                    background: 'var(--purple-soft)',
                                    padding: '1px 5px',
                                  }}
                                >
                                  {r.id}
                                </span>
                              </div>
                              <span className="rating-pill" style={{ fontSize: 11, padding: '2px 7px' }}>
                                <Star size={10} fill="currentColor" /> {r.rating}
                              </span>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                              {r.cuisine} · {r.city}
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <span className={`badge ${r.is_open ? 'badge-open' : 'badge-closed'}`}>
                                {r.is_open ? 'Open' : 'Closed'}
                              </span>
                              <span className="badge">ETA ~{r.estimated_eta_minutes}m</span>
                              <span className="badge">{r.matching_dishes_count ?? r.dish_count ?? 25} dishes</span>
                            </div>
                            <button
                              className="btn btn-sm btn-primary"
                              style={{ marginTop: 'auto', justifyContent: 'center', padding: '8px 12px' }}
                              onClick={() => {
                                setActiveTab('restaurants');
                                openRestaurantMenu(r);
                              }}
                            >
                              View Menu
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {m.dishes && m.dishes.length > 0 && (
                      <div className="chat-cards-grid">
                        {m.dishes.map((d, idx) => (
                          <div key={d.id} className="chat-result-card">
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                                <span className={`veg-dot ${d.veg_type}`} style={{ marginTop: 3 }} />
                                <div style={{ fontWeight: 700, fontSize: 13.5, lineHeight: 1.3 }}>
                                  #{idx + 1} {d.name}
                                </div>
                              </div>
                              <strong style={{ fontSize: 14, fontWeight: 800, color: 'var(--accent-hover)', whiteSpace: 'nowrap' }}>
                                ₹{d.price}
                              </strong>
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                              {d.restaurant_name} · {d.restaurant_city}
                            </div>
                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                              <span className="rating-pill" style={{ fontSize: 11, padding: '2px 6px' }}>
                                <Star size={10} fill="currentColor" /> {d.rating}
                              </span>
                              {d.jain_friendly && <span className="badge badge-jain">Jain</span>}
                              <span className="badge">Spice {d.spice_level}/5</span>
                              <span className="badge">{d.prep_minutes}m</span>
                            </div>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              style={{ marginTop: 'auto', justifyContent: 'center', padding: '8px 12px' }}
                              disabled={d.restaurant_is_open === false || addingDishId === d.id}
                              onClick={() => handleAddToCart(d.id, d.name, d.restaurant_id)}
                            >
                              {d.restaurant_is_open === false ? (
                                'Restaurant Closed'
                              ) : addingDishId === d.id ? (
                                'Adding...'
                              ) : (
                                <>
                                  <Plus size={13} /> Add to Cart
                                </>
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <div ref={chatEndRef} />
              </div>

              <form
                className="chat-input-bar"
                onSubmit={(e) => {
                  e.preventDefault();
                  sendMessage();
                }}
              >
                <input
                  className="chat-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Try 'Show me Paneer Tikka' or 'Order spicy food under 300'..."
                />
                <button className="btn btn-primary" type="submit" disabled={sending}>
                  <Send size={16} /> Send
                </button>
              </form>
            </>
          )}

          {activeTab === 'orders' && (() => {
            const filteredOrders = orders.filter((o) => {
              if (orderFilter === 'active') return ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'].includes(o.status);
              if (orderFilter === 'delivered') return o.status === 'DELIVERED';
              if (orderFilter === 'cancelled') return o.status === 'CANCELLED' || o.status === 'REJECTED';
              return true;
            });
            return (
              <>
                <div className="scroll-body">
                  <div className="orders-hero-head">
                    <div>
                      <h2>Orders ({orders.length})</h2>
                      <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                        Track live deliveries, view receipts, or reorder your favourites
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                      {(
                        [
                          { id: 'all', label: `All (${orders.length})` },
                          { id: 'active', label: 'Active' },
                          { id: 'delivered', label: 'Delivered' },
                          { id: 'cancelled', label: 'Cancelled' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          className={`btn btn-sm ${orderFilter === f.id ? 'btn-primary' : ''}`}
                          onClick={() => setOrderFilter(f.id)}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {filteredOrders.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: 48, color: 'var(--muted)' }}>
                      <Package size={36} color="var(--accent)" style={{ opacity: 0.6, marginBottom: 8 }} />
                      <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>
                        {orderFilter === 'all' ? 'No orders yet' : `No ${orderFilter} orders`}
                      </div>
                      <div style={{ fontSize: 13, marginTop: 4 }}>
                        Explore restaurants or ask Genie to find something delicious!
                      </div>
                      {orderFilter === 'all' && (
                        <button className="btn btn-primary" style={{ marginTop: 14 }} onClick={() => setActiveTab('restaurants')}>
                          Browse Restaurants
                        </button>
                      )}
                    </div>
                  ) : (
                    filteredOrders.map((o) => (
                      <div key={o.id} className="order-card-featured">
                        <div className={`food-card-accent ${o.status === 'CANCELLED' || o.status === 'REJECTED' ? 'closed' : ''}`} />
                        <div className="order-card-body">
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                            <div>
                              <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--text)' }}>{o.restaurant_name}</div>
                              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                                <strong style={{ color: 'var(--purple-dark)' }}>{o.id}</strong> · {new Date(o.created_at).toLocaleString()}
                              </div>
                            </div>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                              <span className="badge">{o.payment_method} ({o.payment_status === 'PAY_ON_DELIVERY' ? 'Pay on Delivery' : o.payment_status})</span>
                              <span className={`status-badge ${o.status}`}>{o.status}</span>
                            </div>
                          </div>

                          <div style={{ fontSize: 12.5, color: 'var(--muted)', display: 'flex', alignItems: 'center', gap: 5 }}>
                            <MapPin size={13} color="var(--accent)" /> Deliver to: {o.delivery_address}
                          </div>

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                            {o.items.map((item) => (
                              <div
                                key={item.dish_id}
                                style={{
                                  background: '#faf9ff',
                                  border: '1px solid rgba(124, 58, 237, 0.1)',
                                  padding: '7px 12px',
                                  borderRadius: 10,
                                  fontSize: 12.5,
                                }}
                              >
                                <strong>{item.quantity}× {item.name}</strong>{' '}
                                <span style={{ color: 'var(--muted)' }}>· ₹{item.line_total}</span>
                              </div>
                            ))}
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, borderTop: '1px dashed var(--border)', paddingTop: 10 }}>
                            <div>
                              <span style={{ fontSize: 12, color: 'var(--muted)', marginRight: 6 }}>Total</span>
                              <strong style={{ fontSize: 16, fontWeight: 800, color: 'var(--accent-hover)' }}>₹{o.total}</strong>
                              {o.refund_status === 'REFUNDED' && (
                                <span className="badge badge-veg" style={{ marginLeft: 8 }}>Refunded</span>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                              {o.status === 'PLACED' && (
                                <span className="badge" style={{ color: 'var(--accent-hover)' }}>
                                  Waiting for Restaurant
                                </span>
                              )}
                              <button
                                className="btn btn-sm btn-primary"
                                onClick={() => {
                                  localStorage.setItem('twiggy_tracked_order_id', o.id);
                                  setTrackedOrder(o);
                                  setActiveTab('track');
                                }}
                              >
                                Track Order
                              </button>
                              <button className="btn btn-sm" onClick={() => reorderItems(o)}>
                                Reorder
                              </button>
                              {['PLACED', 'ACCEPTED', 'PREPARING'].includes(o.status) && (
                                <button className="btn btn-sm btn-danger" onClick={() => setCancelTargetOrder(o)}>
                                  Cancel Order
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            );
          })()}
          {activeTab === 'track' && trackedOrder && (
            <TrackOrderPage
              order={trackedOrder}
              token={token}
              onBack={() => setActiveTab('orders')}
              onOrderUpdated={(updated) => {
                setTrackedOrder(updated);
                setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
                setRestaurantOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
              }}
            />
          )}

          {activeTab === 'profile' && (
            <>
              <div className="scroll-body">
                <div className="modal-header-profile">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <div style={{ width: 48, height: 48, borderRadius: 14, background: 'linear-gradient(135deg, #fc8019 0%, #f97316 100%)', color: '#fff', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 18, boxShadow: '0 6px 14px rgba(249, 115, 22, 0.28)' }}>
                      {user.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <h3 style={{ margin: 0, fontSize: 19, color: 'var(--text)' }}>{user.name}</h3>
                      <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>{user.email}</div>
                    </div>
                  </div>
                  <button className="btn btn-primary" style={{ padding: '9px 18px' }} onClick={() => saveProfile('Profile updated')}>
                    Save Profile
                  </button>
                </div>

                <div className="modal-section">
                  <strong style={{ fontSize: 14 }}>Personal Details</strong>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div className="field">
                      <label>Full Name</label>
                      <input
                        value={profileForm.name}
                        onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label>Phone Number</label>
                      <input
                        placeholder="+91 98765 43210"
                        value={profileForm.phone}
                        onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.6fr', gap: 14 }}>
                    <div className="field">
                      <label>Primary City</label>
                      <select
                        value={profileForm.city}
                        onChange={(e) => setProfileForm({ ...profileForm, city: e.target.value })}
                      >
                        {CITIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Default Delivery Address</label>
                      <input
                        value={profileForm.address}
                        onChange={(e) => setProfileForm({ ...profileForm, address: e.target.value })}
                      />
                    </div>
                  </div>
                </div>

                <div className="modal-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong style={{ fontSize: 14 }}>Saved Delivery Addresses</strong>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      {savedAddresses.length} {savedAddresses.length === 1 ? 'address' : 'addresses'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {savedAddresses.length === 0 ? (
                      <div style={{ fontSize: 13, color: 'var(--muted)', padding: '12px 14px', background: '#fff', border: '1px dashed var(--border)', borderRadius: 10 }}>
                        No saved delivery addresses yet. Add your first address below.
                      </div>
                    ) : (
                      savedAddresses.map((addr) => {
                        const isEditingThis = editingAddressId === addr.id;
                        const detailParts = [
                          addr.street_area?.trim(),
                          addr.landmark?.trim() ? `Near ${addr.landmark.trim()}` : '',
                          addr.pincode?.trim() ? `${addr.city} - ${addr.pincode.trim()}` : addr.city,
                        ].filter(Boolean);

                        return (
                          <div key={addr.id} className={`addr-card ${addr.is_default ? 'is-default' : ''}`}>
                            <div className="addr-card-top">
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', marginBottom: 4 }}>
                                  <span className="addr-type-badge">{addr.label}</span>
                                  {addr.is_default && <span className="badge badge-veg">Default</span>}
                                </div>
                                <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--text)' }}>
                                  {addr.address_line}
                                </div>
                                {detailParts.length > 0 && (
                                  <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>
                                    {detailParts.join(', ')}
                                  </div>
                                )}
                              </div>

                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                {!addr.is_default && (
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => handleSetDefaultAddress(addr.id)}
                                  >
                                    Set Default
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => (isEditingThis ? setEditingAddressId(null) : startEditAddress(addr))}
                                >
                                  {isEditingThis ? 'Close' : 'Edit'}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger"
                                  onClick={() => handleDeleteAddress(addr)}
                                >
                                  Delete
                                </button>
                              </div>
                            </div>

                            {isEditingThis && renderInlineAddressForm(true)}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Prominent orange + Add Address button BELOW the list, aligned right */}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ padding: '10px 18px' }}
                      onClick={() => {
                        if (showAddAddressForm) {
                          setShowAddAddressForm(false);
                          setAddressError('');
                        } else {
                          startAddAddress();
                        }
                      }}
                    >
                      <Plus size={15} /> Add Address
                    </button>
                  </div>

                  {/* Inline Add Address form directly BELOW the + Add Address button */}
                  {showAddAddressForm && renderInlineAddressForm(false)}
                </div>
              </div>
            </>
          )}

          {activeTab === 'settings' && (
            <>
              <div className="scroll-body">
                <div className="modal-header-settings">
                  <div>
                    <h3 style={{ margin: 0, fontSize: 19, color: 'var(--text)' }}>Food Preferences &amp; App Settings</h3>
                    <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 3 }}>
                      Customize your diet, allergies, and default budget
                    </div>
                  </div>
                  <Settings size={24} color="var(--accent-hover)" />
                </div>

                <div className="modal-section">
                  <strong style={{ fontSize: 14 }}>Dietary Preference</strong>
                  <div className="diet-card-grid">
                    {(
                      [
                        { id: 'veg', label: 'Vegetarian' },
                        { id: 'jain', label: 'Jain' },
                        { id: 'eggetarian', label: 'Eggetarian' },
                        { id: 'nonveg', label: 'Non-Veg' },
                      ] as const
                    ).map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        className={`diet-choice ${profileForm.diet === d.id ? 'active' : ''}`}
                        onClick={() => setProfileForm({ ...profileForm, diet: d.id })}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="modal-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14 }}>Allergies to Avoid</strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--muted)' }}>Default Budget (₹)</span>
                      <input
                        type="number"
                        style={{ width: 110, padding: '7px 10px', borderRadius: 9, border: '1px solid var(--border)', fontWeight: 700 }}
                        value={profileForm.budget}
                        onChange={(e) =>
                          setProfileForm({ ...profileForm, budget: Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>
                  <div className="allergen-grid">
                    {ALLERGENS.map((a) => {
                      const active = profileForm.allergens.includes(a);
                      return (
                        <button
                          type="button"
                          key={a}
                          className={`allergen-tag ${active ? 'active' : ''}`}
                          style={{ padding: '8px 15px', fontSize: 13 }}
                          onClick={() =>
                            setProfileForm({
                              ...profileForm,
                              allergens: active
                                ? profileForm.allergens.filter((x) => x !== a)
                                : [...profileForm.allergens, a],
                            })
                          }
                        >
                          {a}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button className="btn btn-primary" style={{ padding: '10px 22px' }} onClick={() => saveProfile('Settings saved')}>
                    Save Settings
                  </button>
                </div>
              </div>
            </>
          )}

          {activeTab === 'checkout' && checkoutPreview && (
            <>
              <div className="panel-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <button className="btn btn-sm" onClick={() => setActiveTab('genie')}>
                    <ArrowLeft size={14} /> Back
                  </button>
                  <span>Complete Payment</span>
                </div>
                <span className="zpay-total-chip">₹{checkoutPreview.total}</span>
              </div>
              <div className="scroll-body">
                <div style={{ maxWidth: 560, width: '100%', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
                  {confirmedOrder ? (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--green)' }}>
                        <CheckCircle2 size={28} />
                        <div>
                          <h3 style={{ margin: 0, fontSize: 20 }}>Order Placed Successfully!</h3>
                          <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                            {confirmedOrder.restaurant_name} · ETA ~{confirmedOrder.eta_minutes} mins
                          </div>
                        </div>
                      </div>
                      <div className="zpay-bill-card">
                        <div className="zpay-addr-row">
                          <MapPin size={14} color="#fc8019" />
                          <span>{confirmedOrder.delivery_address}</span>
                        </div>
                        <div className="zpay-bill-line">
                          <span>Order ID</span>
                          <strong>{confirmedOrder.id}</strong>
                        </div>
                        <div className="zpay-bill-line">
                          <span>Payment Method</span>
                          <strong>{confirmedOrder.payment_provider}</strong>
                        </div>
                        <div className="zpay-bill-line">
                          <span>Payment Status</span>
                          <strong>{confirmedOrder.payment_status === 'PAY_ON_DELIVERY' ? 'Pay on Delivery' : confirmedOrder.payment_status}</strong>
                        </div>
                        <div className="zpay-bill-total">
                          <span>Total Amount</span>
                          <span>₹{confirmedOrder.total}</span>
                        </div>
                      </div>
                      <div className="zpay-footer">
                        <button
                          className="btn"
                          style={{ flex: 1, justifyContent: 'center', padding: '12px 14px' }}
                          onClick={() => setActiveTab('orders')}
                        >
                          My Orders
                        </button>
                        <button
                          className="zpay-cta"
                          onClick={() => {
                            localStorage.setItem('twiggy_tracked_order_id', confirmedOrder.id);
                            setTrackedOrder(confirmedOrder);
                            setActiveTab('track');
                          }}
                        >
                          Track Live Order
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="zpay-bill-card">
                        <div className="zpay-addr-row">
                          <MapPin size={14} color="#fc8019" />
                          <span>
                            {cart?.restaurant?.name ? `${cart.restaurant.name} · ` : ''}
                            Delivering to {checkoutPreview.delivery_address}
                          </span>
                        </div>
                        <div className="zpay-bill-line">
                          <span>Item Total</span>
                          <span>₹{checkoutPreview.subtotal}</span>
                        </div>
                        <div className="zpay-bill-line">
                          <span>Taxes &amp; GST (5%)</span>
                          <span>₹{checkoutPreview.tax_amount}</span>
                        </div>
                        <div className="zpay-bill-line">
                          <span>Delivery Partner Fee</span>
                          <span style={{ color: checkoutPreview.delivery_fee === 0 ? '#15803d' : undefined, fontWeight: checkoutPreview.delivery_fee === 0 ? 700 : 400 }}>
                            {checkoutPreview.delivery_fee === 0 ? 'FREE' : `₹${checkoutPreview.delivery_fee}`}
                          </span>
                        </div>
                        <div className="zpay-bill-total">
                          <span>To Pay</span>
                          <span>₹{checkoutPreview.total}</span>
                        </div>
                      </div>

                      {!activePayment ? (
                        <>
                          <div>
                            <div className="zpay-group-label">UPI</div>
                            <div className="zpay-list">
                              {[
                                { id: 'GPAY', badge: 'G', cls: 'gpay', title: 'Google Pay', sub: 'Instant UPI payment', provider: 'Google Pay', qr: false },
                                { id: 'PHONEPE', badge: 'Pe', cls: 'phonepe', title: 'PhonePe', sub: 'Instant UPI payment', provider: 'PhonePe', qr: false },
                                { id: 'PAYTM', badge: 'Pay', cls: 'paytm', title: 'Paytm', sub: 'Instant UPI payment', provider: 'Paytm', qr: false },
                                { id: 'UPI_QR', badge: 'QR', cls: 'qr', title: 'Scan any UPI QR', sub: 'GPay, PhonePe, Paytm & BHIM', provider: 'UPI QR', qr: true },
                              ].map((opt) => {
                                const selected = payMethod === 'UPI' && showQrCode === opt.qr && payProvider === opt.provider;
                                return (
                                  <button
                                    type="button"
                                    key={opt.id}
                                    className={`zpay-row ${selected ? 'selected' : ''}`}
                                    onClick={() => {
                                      setPayMethod('UPI');
                                      setPayProvider(opt.provider);
                                      setShowQrCode(opt.qr);
                                    }}
                                  >
                                    <div className={`zpay-icon ${opt.cls}`}>{opt.badge}</div>
                                    <div className="zpay-row-text">
                                      <div className="zpay-row-title">{opt.title}</div>
                                      <div className="zpay-row-sub">{opt.sub}</div>
                                    </div>
                                    <span className="zpay-radio" />
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {payMethod === 'UPI' && !showQrCode && (
                            <div className="field">
                              <label>Enter UPI ID (optional)</label>
                              <input
                                placeholder="yourname@okaxis"
                                value={upiId}
                                onChange={(e) => setUpiId(e.target.value)}
                              />
                            </div>
                          )}

                          <div>
                            <div className="zpay-group-label">Pay on Delivery</div>
                            <div className="zpay-list">
                              <button
                                type="button"
                                className={`zpay-row ${payMethod === 'COD' ? 'selected' : ''}`}
                                onClick={() => {
                                  setPayMethod('COD');
                                  setPayProvider('Cash on Delivery');
                                  setShowQrCode(false);
                                }}
                              >
                                <div className="zpay-icon cod">₹</div>
                                <div className="zpay-row-text">
                                  <div className="zpay-row-title">Cash on Delivery</div>
                                  <div className="zpay-row-sub">Pay cash or UPI when your order arrives</div>
                                </div>
                                <span className="zpay-radio" />
                              </button>
                            </div>
                          </div>

                          {payMethod === 'UPI' && (
                            <div className="zpay-note">
                              <ShieldCheck size={15} color="#15803d" />
                              <span>
                                {paymentConfig.merchant_upi_id
                                  ? `Paying ${paymentConfig.merchant_name} (${paymentConfig.merchant_upi_id})`
                                  : 'Online UPI is in test mode. Choose Cash on Delivery for instant ordering.'}
                              </span>
                            </div>
                          )}

                          <div className="zpay-footer">
                            <button className="btn" style={{ padding: '12px 16px' }} onClick={() => setActiveTab('genie')}>
                              Cancel
                            </button>
                            <button className="zpay-cta" disabled={payBusy} onClick={initiateCheckoutPayment}>
                              {payBusy
                                ? 'Processing...'
                                : payMethod === 'COD'
                                ? `Place Order · ₹${checkoutPreview.total}`
                                : showQrCode
                                ? `Show UPI QR · ₹${checkoutPreview.total}`
                                : `Pay ₹${checkoutPreview.total} via ${payProvider}`}
                            </button>
                          </div>
                        </>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                          <div className="zpay-bill-card">
                            <div className="zpay-bill-line">
                              <span>Payment Method</span>
                              <strong>{activePayment.provider}</strong>
                            </div>
                            <div className="zpay-bill-line">
                              <span>Reference</span>
                              <strong>{activePayment.id}</strong>
                            </div>
                            <div className="zpay-bill-line">
                              <span>Status</span>
                              <strong
                                style={{
                                  color:
                                    activePayment.status === 'PAID'
                                      ? '#15803d'
                                      : activePayment.status === 'FAILED'
                                      ? '#dc2626'
                                      : '#1d4ed8',
                                }}
                              >
                                {activePayment.status === 'PAID'
                                  ? 'Payment Successful'
                                  : activePayment.status === 'FAILED'
                                  ? 'Payment not completed'
                                  : 'Awaiting payment'}
                              </strong>
                            </div>
                            {activePayment.method === 'UPI' && (
                              <div style={{ marginTop: 8, padding: 12, background: '#fff', borderRadius: 10, border: '1px solid #e2e8f0', textAlign: 'center' }}>
                                {activePayment.qr_svg ? (
                                  <>
                                    <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                                      Scan to pay ₹{activePayment.amount}
                                    </div>
                                    <div
                                      style={{ display: 'inline-block', background: '#fff', padding: 6, borderRadius: 8, border: '1px solid #e2e8f0' }}
                                      dangerouslySetInnerHTML={{ __html: activePayment.qr_svg }}
                                    />
                                    {activePayment.upi_uri && (
                                      <div style={{ display: 'flex', gap: 6, justifyContent: 'center', flexWrap: 'wrap', marginTop: 10 }}>
                                        <a className="btn btn-sm" href={activePayment.upi_uri.replace('upi://', 'phonepe://')}>Open PhonePe</a>
                                        <a className="btn btn-sm" href={activePayment.upi_uri.replace('upi://', 'tez://upi/')}>Open Google Pay</a>
                                        <a className="btn btn-sm" href={activePayment.upi_uri.replace('upi://', 'paytmmp://')}>Open Paytm</a>
                                        <a className="btn btn-sm" href={activePayment.upi_uri}>Other UPI App</a>
                                      </div>
                                    )}
                                    <div
                                      style={{
                                        marginTop: 10,
                                        padding: '10px 14px',
                                        borderRadius: 10,
                                        fontSize: 13,
                                        fontWeight: 700,
                                        background:
                                          activePayment.status === 'PAID'
                                            ? '#dcfce7'
                                            : activePayment.status === 'FAILED'
                                            ? '#fee2e2'
                                            : '#eff6ff',
                                        color:
                                          activePayment.status === 'PAID'
                                            ? '#15803d'
                                            : activePayment.status === 'FAILED'
                                            ? '#b91c1c'
                                            : '#1d4ed8',
                                      }}
                                    >
                                      {activePayment.status === 'PAID'
                                        ? 'Payment Successful! Enjoy your order!'
                                        : activePayment.status === 'FAILED'
                                        ? 'Payment was not completed. Please try again.'
                                        : 'Scan with PhonePe, Google Pay, or Paytm to complete payment'}
                                    </div>
                                  </>
                                ) : (
                                  <div style={{ fontSize: 12.5, color: '#475569' }}>
                                    Payment has not been done yet. Please choose Cash on Delivery or scan with a configured merchant UPI ID.
                                  </div>
                                )}
                              </div>
                            )}
                            {activePayment.failure_reason && <div style={{ color: 'var(--red)', marginTop: 6 }}>{activePayment.failure_reason}</div>}
                          </div>
                          <div className="zpay-footer" style={{ justifyContent: 'center' }}>
                            <button className="btn" style={{ padding: '11px 18px' }} disabled={payBusy} onClick={() => setActivePayment(null)}>
                              Back to Payment Options
                            </button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          )}

          {activeTab === 'restaurant' && (() => {
            const MONTH_NAMES = [
              'January',
              'February',
              'March',
              'April',
              'May',
              'June',
              'July',
              'August',
              'September',
              'October',
              'November',
              'December',
            ];

            const lastDay = (year: number, month: number) =>
              new Date(Date.UTC(year, month, 0)).getUTCDate();
            const toIso = (d: { year: number; month: number; day: number }) =>
              `${d.year}-${String(d.month).padStart(2, '0')}-${String(Math.min(d.day, lastDay(d.year, d.month))).padStart(2, '0')}`;
            const parseYmd = (isoDate: string): { year: number; month: number; day: number } => {
              const [y, m, d] = isoDate.split('-').map(Number);
              return { year: y, month: m, day: d || 1 };
            };

            const scopedAdminData =
              adminData && (!user.restaurant_id || adminData.restaurant_id === user.restaurant_id)
                ? adminData
                : null;
            const scopedRestaurantOrders = restaurantOrders.filter(
              (o) => !user.restaurant_id || o.restaurant_id === user.restaurant_id
            );

            const fallbackToday = scopedAdminData?.today_date ?? new Date().toISOString().slice(0, 10);
            const cur = parseYmd(fallbackToday);
            const defaultFrom = { year: cur.year, month: cur.month, day: 1 };
            const defaultTo = { year: cur.year, month: cur.month, day: lastDay(cur.year, cur.month) };
            const activeFrom = adminAppliedFrom ?? defaultFrom;
            const activeTo = adminAppliedTo ?? defaultTo;
            const draftFrom = adminDraftFrom ?? activeFrom;
            const draftTo = adminDraftTo ?? activeTo;

            const yearSet = new Set<number>([cur.year, activeFrom.year, activeTo.year, draftFrom.year, draftTo.year]);
            for (let y = 2000; y <= 2060; y += 1) {
              yearSet.add(y);
            }
            if (scopedAdminData) {
              for (const h of scopedAdminData.history) {
                const hy = Number(h.order_date.slice(0, 4));
                if (Number.isFinite(hy) && hy > 0) yearSet.add(hy);
              }
            }
            const availableYears = Array.from(yearSet).sort((a, b) => a - b);

            const formatYmdShort = (d: { year: number; month: number; day: number }) =>
              `${String(Math.min(d.day, lastDay(d.year, d.month))).padStart(2, '0')} ${MONTH_NAMES[(d.month - 1 + 12) % 12].slice(0, 3)} ${d.year}`;
            const isDefaultRange =
              toIso(activeFrom) === toIso(defaultFrom) && toIso(activeTo) === toIso(defaultTo);

            const startIso = toIso(activeFrom);
            const endIso = toIso(activeTo);
            const rangeLabel = isDefaultRange
              ? `${MONTH_NAMES[(cur.month - 1 + 12) % 12]} ${cur.year}`
              : startIso === endIso
              ? formatYmdShort(activeFrom)
              : `${formatYmdShort(activeFrom)} – ${formatYmdShort(activeTo)}`;

            const draftInvalid = toIso(draftFrom) > toIso(draftTo);
            const draftFromDays = Array.from({ length: lastDay(draftFrom.year, draftFrom.month) }, (_, i) => i + 1);
            const draftToDays = Array.from({ length: lastDay(draftTo.year, draftTo.month) }, (_, i) => i + 1);

            const inMonthRange = (isoDate: string) => isoDate >= startIso && isoDate <= endIso;
            const monthFilteredHistory = scopedAdminData
              ? scopedAdminData.history.filter((h) => inMonthRange(h.order_date))
              : [];
            const filteredDailySummary = scopedAdminData
              ? scopedAdminData.daily_summary.filter((d) => inMonthRange(d.date))
              : [];
            const filteredHistory = adminSelectedDay
              ? monthFilteredHistory.filter((h) => h.order_date === adminSelectedDay)
              : monthFilteredHistory;

            const uniqueCustomers = new Set<string>();
            let approvedOrders = 0;
            let deliveredOrders = 0;
            let rejectedOrders = 0;
            let cancelledOrders = 0;
            let totalIncome = 0;
            let totalLoss = 0;
            for (const h of filteredHistory) {
              uniqueCustomers.add(h.customer_id);
              if (h.status === 'REJECTED') {
                rejectedOrders += 1;
              } else if (h.status === 'CANCELLED') {
                cancelledOrders += 1;
              } else {
                approvedOrders += 1;
                if (h.status === 'DELIVERED') deliveredOrders += 1;
              }
              totalIncome += h.income_amount;
              totalLoss += h.loss_amount;
            }
            const netAmount = totalIncome - totalLoss;

            const q = adminSearch.trim().toLowerCase();
            const visibleHistory = filteredHistory.filter((h) => {
              if (!q) return true;
              return (
                h.order_id.toLowerCase().includes(q) ||
                h.customer_name.toLowerCase().includes(q) ||
                h.customer_phone.toLowerCase().includes(q) ||
                h.customer_email.toLowerCase().includes(q) ||
                h.items.some((i) => i.name.toLowerCase().includes(q))
              );
            });

            const displayRangeTitle = adminSelectedDay ?? rangeLabel;

            return (
              <>
                <div
                  className="panel-header"
                  style={{
                    flexWrap: 'wrap',
                    gap: 12,
                    background: 'linear-gradient(135deg, #f5f3ff 0%, #ede9fe 58%, #ffffff 100%)',
                    borderBottom: '1px solid #ddd6fe',
                    padding: '16px 22px',
                    borderTopLeftRadius: 18,
                    borderTopRightRadius: 18,
                    boxShadow: '0 4px 16px rgba(124, 58, 237, 0.06)',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    {showAdminDashboard ? (
                      <>
                        <span
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 12,
                            background: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)',
                            color: '#ffffff',
                            display: 'inline-grid',
                            placeItems: 'center',
                            boxShadow: '0 6px 14px rgba(124, 58, 237, 0.28)',
                          }}
                          aria-hidden="true"
                        >
                          <BarChart3 size={18} />
                        </span>
                        <span style={{ fontSize: 18, fontWeight: 800, color: '#0f172a', letterSpacing: '-0.02em' }}>
                          Admin Dashboard – Income &amp; Loss Management
                        </span>
                        {user.restaurant_id && (
                          <span
                            className="badge"
                            style={{
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontSize: 11.5,
                              fontWeight: 700,
                              color: '#6d28d9',
                              background: '#ffffff',
                              border: '1px solid #ddd6fe',
                              padding: '3px 9px',
                              borderRadius: 999,
                            }}
                          >
                            {user.restaurant_id}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span
                          style={{
                            width: 38,
                            height: 38,
                            borderRadius: 12,
                            background: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)',
                            color: '#ffffff',
                            display: 'inline-grid',
                            placeItems: 'center',
                            boxShadow: '0 6px 14px rgba(124, 58, 237, 0.28)',
                          }}
                          aria-hidden="true"
                        >
                          <Store size={18} />
                        </span>
                        <span style={{ fontSize: 19, fontWeight: 800, color: '#0f172a', letterSpacing: '-0.02em' }}>
                          Restaurant Operator Dashboard
                        </span>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 700,
                            color: '#6d28d9',
                            background: '#ede9fe',
                            border: '1px solid #c4b5fd',
                            padding: '3px 10px',
                            borderRadius: 999,
                          }}
                        >
                          {scopedRestaurantOrders.length} {scopedRestaurantOrders.length === 1 ? 'order' : 'orders'}
                        </span>
                      </>
                    )}
                  </span>

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {showAdminDashboard && (
                      <div ref={adminFilterRef} style={{ position: 'relative' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            if (!adminFilterOpen) {
                              setAdminDraftFrom(activeFrom);
                              setAdminDraftTo(activeTo);
                            }
                            setAdminFilterOpen((o) => !o);
                          }}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            background: adminFilterOpen || !isDefaultRange
                              ? '#fff7ed'
                              : '#ffffff',
                            border: adminFilterOpen || !isDefaultRange
                              ? '1px solid #fdba74'
                              : '1px solid #e2e8f0',
                            color: adminFilterOpen || !isDefaultRange
                              ? '#c2410c'
                              : '#334155',
                            fontWeight: 600,
                          }}
                        >
                          <Calendar size={14} color="#ea580c" />
                          <span>{rangeLabel}</span>
                          {adminFilterOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                        </button>

                        {adminFilterOpen && (
                          <div
                            style={{
                              position: 'absolute',
                              top: 'calc(100% + 8px)',
                              right: 0,
                              zIndex: 50,
                              width: 340,
                              maxWidth: 'calc(100vw - 32px)',
                              background: '#ffffff',
                              border: '1px solid #e2e8f0',
                              borderRadius: 14,
                              boxShadow: '0 14px 36px rgba(15, 23, 42, 0.14)',
                              padding: 14,
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 12,
                            }}
                          >
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a' }}>
                              Filter by Day, Month &amp; Year Range
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <div style={{ fontSize: 11.5, fontWeight: 600, color: '#64748b' }}>From Date</div>
                              <div style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.4fr 1fr', gap: 6 }}>
                                <select
                                  value={Math.min(draftFrom.day, lastDay(draftFrom.year, draftFrom.month))}
                                  onChange={(e) =>
                                    setAdminDraftFrom({ ...draftFrom, day: Number(e.target.value) })
                                  }
                                  aria-label="From Day"
                                  style={{
                                    padding: '6px 6px',
                                    borderRadius: 8,
                                    border: '1px solid #cbd5e1',
                                    fontSize: 12.5,
                                    color: '#0f172a',
                                    background: '#fff',
                                  }}
                                >
                                  {draftFromDays.map((dayNum) => (
                                    <option key={dayNum} value={dayNum}>
                                      {String(dayNum).padStart(2, '0')}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={draftFrom.month}
                                  onChange={(e) => {
                                    const nextM = Number(e.target.value);
                                    const maxD = lastDay(draftFrom.year, nextM);
                                    setAdminDraftFrom({
                                      ...draftFrom,
                                      month: nextM,
                                      day: Math.min(draftFrom.day, maxD),
                                    });
                                  }}
                                  aria-label="From Month"
                                  style={{
                                    padding: '6px 6px',
                                    borderRadius: 8,
                                    border: '1px solid #cbd5e1',
                                    fontSize: 12.5,
                                    color: '#0f172a',
                                    background: '#fff',
                                  }}
                                >
                                  {MONTH_NAMES.map((name, idx) => (
                                    <option key={name} value={idx + 1}>
                                      {name}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={draftFrom.year}
                                  onChange={(e) => {
                                    const nextY = Number(e.target.value);
                                    const maxD = lastDay(nextY, draftFrom.month);
                                    setAdminDraftFrom({
                                      ...draftFrom,
                                      year: nextY,
                                      day: Math.min(draftFrom.day, maxD),
                                    });
                                  }}
                                  aria-label="From Year"
                                  style={{
                                    padding: '6px 6px',
                                    borderRadius: 8,
                                    border: '1px solid #cbd5e1',
                                    fontSize: 12.5,
                                    color: '#0f172a',
                                    background: '#fff',
                                  }}
                                >
                                  {availableYears.map((yr) => (
                                    <option key={yr} value={yr}>
                                      {yr}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <div style={{ fontSize: 11.5, fontWeight: 600, color: '#64748b' }}>To Date</div>
                              <div style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.4fr 1fr', gap: 6 }}>
                                <select
                                  value={Math.min(draftTo.day, lastDay(draftTo.year, draftTo.month))}
                                  onChange={(e) =>
                                    setAdminDraftTo({ ...draftTo, day: Number(e.target.value) })
                                  }
                                  aria-label="To Day"
                                  style={{
                                    padding: '6px 6px',
                                    borderRadius: 8,
                                    border: '1px solid #cbd5e1',
                                    fontSize: 12.5,
                                    color: '#0f172a',
                                    background: '#fff',
                                  }}
                                >
                                  {draftToDays.map((dayNum) => (
                                    <option key={dayNum} value={dayNum}>
                                      {String(dayNum).padStart(2, '0')}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={draftTo.month}
                                  onChange={(e) => {
                                    const nextM = Number(e.target.value);
                                    const maxD = lastDay(draftTo.year, nextM);
                                    setAdminDraftTo({
                                      ...draftTo,
                                      month: nextM,
                                      day: Math.min(draftTo.day, maxD),
                                    });
                                  }}
                                  aria-label="To Month"
                                  style={{
                                    padding: '6px 6px',
                                    borderRadius: 8,
                                    border: '1px solid #cbd5e1',
                                    fontSize: 12.5,
                                    color: '#0f172a',
                                    background: '#fff',
                                  }}
                                >
                                  {MONTH_NAMES.map((name, idx) => (
                                    <option key={name} value={idx + 1}>
                                      {name}
                                    </option>
                                  ))}
                                </select>
                                <select
                                  value={draftTo.year}
                                  onChange={(e) => {
                                    const nextY = Number(e.target.value);
                                    const maxD = lastDay(nextY, draftTo.month);
                                    setAdminDraftTo({
                                      ...draftTo,
                                      year: nextY,
                                      day: Math.min(draftTo.day, maxD),
                                    });
                                  }}
                                  aria-label="To Year"
                                  style={{
                                    padding: '6px 6px',
                                    borderRadius: 8,
                                    border: '1px solid #cbd5e1',
                                    fontSize: 12.5,
                                    color: '#0f172a',
                                    background: '#fff',
                                  }}
                                >
                                  {availableYears.map((yr) => (
                                    <option key={yr} value={yr}>
                                      {yr}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            {draftInvalid && (
                              <div style={{ fontSize: 11.5, color: '#dc2626', fontWeight: 600 }}>
                                From Date cannot be later than To Date.
                              </div>
                            )}

                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setAdminDraftFrom(defaultFrom);
                                  setAdminDraftTo(defaultTo);
                                  setAdminAppliedFrom(defaultFrom);
                                  setAdminAppliedTo(defaultTo);
                                  setAdminSelectedDay(null);
                                  setAdminFilterOpen(false);
                                }}
                              >
                                Reset
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={draftInvalid}
                                onClick={() => {
                                  if (draftInvalid) return;
                                  setAdminAppliedFrom(draftFrom);
                                  setAdminAppliedTo(draftTo);
                                  setAdminSelectedDay(null);
                                  setAdminFilterOpen(false);
                                }}
                                style={{
                                  background: draftInvalid ? '#fed7aa' : '#ea580c',
                                  color: '#ffffff',
                                  border: '1px solid transparent',
                                  fontWeight: 700,
                                  cursor: draftInvalid ? 'not-allowed' : 'pointer',
                                }}
                              >
                                Apply Filter
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      className="btn btn-sm"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        background: '#ffffff',
                        border: '1px solid #c4b5fd',
                        color: '#5b21b6',
                        fontWeight: 600,
                        borderRadius: 10,
                        padding: '7px 12px',
                        boxShadow: '0 2px 6px rgba(124, 58, 237, 0.08)',
                      }}
                      onClick={() => {
                        if (showAdminDashboard) {
                          void loadAdminHistory(token);
                        } else {
                          void refreshCartAndOrders(token, user.role);
                        }
                      }}
                    >
                      <RefreshCw size={13} />
                      {showAdminDashboard ? 'Refresh Data' : 'Refresh Orders'}
                    </button>
                  </div>
                </div>

                <div className="scroll-body">
                  {showAdminDashboard ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                      {adminLoading && !scopedAdminData ? (
                        <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                          Loading Admin Dashboard...
                        </div>
                      ) : !scopedAdminData ? (
                        <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                          Unable to load Admin Dashboard. Click Refresh Data.
                        </div>
                      ) : (
                        <>
                          {/* Active Period Summary Banner */}
                          <div
                            style={{
                              padding: '14px 18px',
                              borderRadius: 16,
                              background: 'linear-gradient(135deg, #fff7ed 0%, #f5f3ff 60%, #f0fdf4 100%)',
                              border: '1px solid #fed7aa',
                              boxShadow: '0 2px 10px rgba(15, 23, 42, 0.04)',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 10,
                            }}
                          >
                            <div>
                              <div
                                style={{
                                  fontWeight: 800,
                                  fontSize: 16,
                                  color: '#0f172a',
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 8,
                                }}
                              >
                                <Calendar size={16} color="#ea580c" />
                                {rangeLabel}
                                {adminSelectedDay && (
                                  <span style={{ fontSize: 12.5, fontWeight: 600, color: '#ea580c' }}>
                                    (Day: {adminSelectedDay})
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: 12.5, color: '#64748b', marginTop: 2 }}>
                                Showing orders from {startIso} to {endIso} using actual order dates &amp; statuses.
                              </div>
                            </div>
                            {adminSelectedDay && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setAdminSelectedDay(null)}
                              >
                                Show Full Range
                              </button>
                            )}
                          </div>

                          {/* Dynamic KPI Cards */}
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))',
                              gap: 12,
                            }}
                          >
                            <div
                              className="order-card"
                              style={{ gap: 4, borderLeft: '4px solid #7c3aed', background: '#faf5ff' }}
                            >
                              <div style={{ fontSize: 12, color: '#5b21b6', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                                <Users size={13} color="#7c3aed" /> People Ordered
                              </div>
                              <div style={{ fontSize: 24, fontWeight: 800, color: '#0f172a' }}>
                                {uniqueCustomers.size}
                              </div>
                              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                                {filteredHistory.length} total order{filteredHistory.length === 1 ? '' : 's'}
                              </div>
                            </div>

                            <div
                              className="order-card"
                              style={{ gap: 4, borderLeft: '4px solid #2563eb', background: '#eff6ff' }}
                            >
                              <div style={{ fontSize: 12, color: '#1e40af', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                                <CheckCircle2 size={13} color="#2563eb" /> Approved Orders
                              </div>
                              <div style={{ fontSize: 24, fontWeight: 800, color: '#1d4ed8' }}>
                                {approvedOrders}
                              </div>
                              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                                {deliveredOrders} delivered
                              </div>
                            </div>

                            <div
                              className="order-card"
                              style={{ gap: 4, borderLeft: '4px solid #16a34a', background: '#f0fdf4' }}
                            >
                              <div style={{ fontSize: 12, color: '#166534', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                                <TrendingUp size={13} color="#16a34a" /> Total Income
                              </div>
                              <div style={{ fontSize: 24, fontWeight: 800, color: '#15803d' }}>
                                ₹{totalIncome.toLocaleString('en-IN')}
                              </div>
                              <div style={{ fontSize: 11.5, color: '#15803d' }}>
                                From accepted &amp; delivered
                              </div>
                            </div>

                            <div
                              className="order-card"
                              style={{ gap: 4, borderLeft: '4px solid #dc2626', background: '#fef2f2' }}
                            >
                              <div style={{ fontSize: 12, color: '#991b1b', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                                <TrendingDown size={13} color="#dc2626" /> Total Loss
                              </div>
                              <div style={{ fontSize: 24, fontWeight: 800, color: '#b91c1c' }}>
                                ₹{totalLoss.toLocaleString('en-IN')}
                              </div>
                              <div style={{ fontSize: 11.5, color: '#b91c1c' }}>
                                {rejectedOrders} rejected · {cancelledOrders} cancelled
                              </div>
                            </div>

                            <div
                              className="order-card"
                              style={{ gap: 4, borderLeft: '4px solid #ea580c', background: '#fff7ed' }}
                            >
                              <div style={{ fontSize: 12, color: '#9a3412', fontWeight: 600 }}>Net Balance</div>
                              <div
                                style={{
                                  fontSize: 24,
                                  fontWeight: 800,
                                  color: netAmount >= 0 ? '#15803d' : '#b91c1c',
                                }}
                              >
                                {netAmount >= 0 ? '+' : '-'}₹
                                {Math.abs(netAmount).toLocaleString('en-IN')}
                              </div>
                              <div style={{ fontSize: 11.5, color: '#64748b' }}>
                                All-time net: ₹{scopedAdminData.overall.net_amount.toLocaleString('en-IN')}
                              </div>
                            </div>
                          </div>

                          {/* Overall Lifetime Summary Bar */}
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: 16,
                              padding: '10px 16px',
                              borderRadius: 12,
                              background: '#f8fafc',
                              border: '1px solid #e2e8f0',
                              fontSize: 12.5,
                              color: '#334155',
                            }}
                          >
                            <span><strong>All-Time Customers:</strong> {scopedAdminData.overall.customers_count}</span>
                            <span><strong>Total Orders:</strong> {scopedAdminData.overall.total_orders}</span>
                            <span><strong>Approved:</strong> {scopedAdminData.overall.approved_orders}</span>
                            <span><strong>Rejected/Cancelled:</strong> {scopedAdminData.overall.rejected_orders + scopedAdminData.overall.cancelled_orders}</span>
                            <span style={{ color: '#15803d' }}><strong>Total Income:</strong> ₹{scopedAdminData.overall.total_income.toLocaleString('en-IN')}</span>
                            <span style={{ color: '#b91c1c' }}><strong>Total Loss:</strong> ₹{scopedAdminData.overall.total_loss.toLocaleString('en-IN')}</span>
                          </div>

                          {/* Income & Loss History Table */}
                          <div className="order-card" style={{ gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                              <strong style={{ fontSize: 14.5 }}>
                                Income &amp; Loss History ({rangeLabel})
                              </strong>
                              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                                Click a day to filter order details below
                              </span>
                            </div>
                            {filteredDailySummary.length === 0 ? (
                              <div style={{ fontSize: 13, color: 'var(--muted)', padding: '12px 0' }}>
                                No orders recorded for {rangeLabel}. Use the date range filter above to view other months or years.
                              </div>
                            ) : (
                              <div style={{ overflowX: 'auto' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                                  <thead>
                                    <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                                      <th style={{ padding: '8px 10px' }}>Date</th>
                                      <th style={{ padding: '8px 10px' }}>Day</th>
                                      <th style={{ padding: '8px 10px' }}>Customers</th>
                                      <th style={{ padding: '8px 10px' }}>Approved</th>
                                      <th style={{ padding: '8px 10px' }}>Rejected / Cancelled</th>
                                      <th style={{ padding: '8px 10px', color: '#15803d' }}>Income</th>
                                      <th style={{ padding: '8px 10px', color: '#b91c1c' }}>Loss</th>
                                      <th style={{ padding: '8px 10px' }}>Net</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {filteredDailySummary.map((day) => {
                                      const isSelected = adminSelectedDay === day.date;
                                      return (
                                        <tr
                                          key={day.date}
                                          onClick={() =>
                                            setAdminSelectedDay(isSelected ? null : day.date)
                                          }
                                          style={{
                                            cursor: 'pointer',
                                            borderBottom: '1px solid #f1f5f9',
                                            background: isSelected ? '#fff7ed' : 'transparent',
                                            fontWeight: isSelected ? 700 : 400,
                                          }}
                                        >
                                          <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{day.date}</td>
                                          <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>{day.day_name}</td>
                                          <td style={{ padding: '8px 10px' }}>{day.customers_count}</td>
                                          <td style={{ padding: '8px 10px' }}>{day.approved_orders}</td>
                                          <td style={{ padding: '8px 10px' }}>
                                            {day.rejected_orders + day.cancelled_orders}
                                          </td>
                                          <td style={{ padding: '8px 10px', color: '#15803d', fontWeight: 700 }}>
                                            +₹{day.total_income.toLocaleString('en-IN')}
                                          </td>
                                          <td style={{ padding: '8px 10px', color: '#b91c1c', fontWeight: 700 }}>
                                            -₹{day.total_loss.toLocaleString('en-IN')}
                                          </td>
                                          <td
                                            style={{
                                              padding: '8px 10px',
                                              fontWeight: 700,
                                              color: day.net_amount >= 0 ? '#15803d' : '#b91c1c',
                                            }}
                                          >
                                            {day.net_amount >= 0 ? '+' : '-'}₹{Math.abs(day.net_amount).toLocaleString('en-IN')}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          {/* Detailed Customer & Food Order History */}
                          <div className="order-card" style={{ gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                              <strong style={{ fontSize: 14.5 }}>
                                Order History ({displayRangeTitle} · {visibleHistory.length})
                              </strong>
                              <input
                                type="text"
                                placeholder="Search customer, order ID, or dish..."
                                value={adminSearch}
                                onChange={(e) => setAdminSearch(e.target.value)}
                                style={{
                                  padding: '6px 10px',
                                  borderRadius: 8,
                                  border: '1px solid #cbd5e1',
                                  fontSize: 12.5,
                                  minWidth: 220,
                                }}
                              />
                            </div>

                            {visibleHistory.length === 0 ? (
                              <div style={{ fontSize: 13, color: 'var(--muted)', padding: '12px 0' }}>
                                No order history found for {displayRangeTitle}.
                              </div>
                            ) : (
                              <div style={{ overflowX: 'auto' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                                  <thead>
                                    <tr style={{ textAlign: 'left', borderBottom: '1px solid #e2e8f0', color: '#475569' }}>
                                      <th style={{ padding: '8px 10px' }}>Date / Day / Time</th>
                                      <th style={{ padding: '8px 10px' }}>Order ID</th>
                                      <th style={{ padding: '8px 10px' }}>Customer Details</th>
                                      <th style={{ padding: '8px 10px' }}>Food Items Ordered</th>
                                      <th style={{ padding: '8px 10px' }}>Payment</th>
                                      <th style={{ padding: '8px 10px' }}>Status</th>
                                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Income / Loss</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {visibleHistory.map((h) => (
                                      <tr key={h.order_id} style={{ borderBottom: '1px solid #f1f5f9', verticalAlign: 'top' }}>
                                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                                          <div style={{ fontWeight: 600 }}>{h.order_date}</div>
                                          <div style={{ fontSize: 11.5, color: '#64748b' }}>
                                            {h.day_name} · {h.order_time}
                                          </div>
                                        </td>
                                        <td style={{ padding: '8px 10px', fontFamily: 'ui-monospace, monospace', fontWeight: 600, whiteSpace: 'nowrap' }}>
                                          {h.order_id}
                                        </td>
                                        <td style={{ padding: '8px 10px', minWidth: 180 }}>
                                          <div style={{ fontWeight: 600 }}>{h.customer_name}</div>
                                          {h.customer_phone && (
                                            <div style={{ fontSize: 11.5, color: '#475569' }}>{h.customer_phone}</div>
                                          )}
                                          {h.customer_email && (
                                            <div style={{ fontSize: 11, color: '#64748b' }}>{h.customer_email}</div>
                                          )}
                                          <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>
                                            {h.delivery_address}
                                          </div>
                                        </td>
                                        <td style={{ padding: '8px 10px', minWidth: 170 }}>
                                          {h.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                                        </td>
                                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                                          <div>{h.payment_method}</div>
                                          <div style={{ fontSize: 11, color: '#64748b' }}>{h.payment_status}</div>
                                        </td>
                                        <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                                          <span className={`status-badge ${h.status}`}>{h.status}</span>
                                        </td>
                                        <td style={{ padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700 }}>
                                          {h.loss_amount > 0 ? (
                                            <span style={{ color: '#b91c1c' }}>-₹{h.loss_amount.toLocaleString('en-IN')}</span>
                                          ) : (
                                            <span style={{ color: '#15803d' }}>+₹{h.income_amount.toLocaleString('en-IN')}</span>
                                          )}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  ) : scopedRestaurantOrders.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                      No customer orders received yet for {user.restaurant_id}.
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                          gap: 8,
                          marginBottom: 4,
                        }}
                      >
                        {[
                          { label: 'New Orders', count: scopedRestaurantOrders.filter((o) => o.status === 'PLACED').length, color: '#2563eb', bg: '#eff6ff' },
                          { label: 'Accepted', count: scopedRestaurantOrders.filter((o) => o.status === 'ACCEPTED').length, color: '#7c3aed', bg: '#f5f3ff' },
                          { label: 'Preparing', count: scopedRestaurantOrders.filter((o) => o.status === 'PREPARING').length, color: '#ea580c', bg: '#fff7ed' },
                          { label: 'Out for Delivery', count: scopedRestaurantOrders.filter((o) => o.status === 'OUT_FOR_DELIVERY').length, color: '#0284c7', bg: '#f0f9ff' },
                          { label: 'Completed', count: scopedRestaurantOrders.filter((o) => o.status === 'DELIVERED').length, color: '#15803d', bg: '#f0fdf4' },
                          { label: 'Cancelled / Rejected', count: scopedRestaurantOrders.filter((o) => o.status === 'CANCELLED' || o.status === 'REJECTED').length, color: '#b91c1c', bg: '#fef2f2' },
                        ].map((s) => (
                          <div
                            key={s.label}
                            style={{
                              padding: '8px 10px',
                              borderRadius: 10,
                              background: s.bg,
                              border: '1px solid #e2e8f0',
                            }}
                          >
                            <div style={{ fontSize: 11, color: '#475569', fontWeight: 600 }}>{s.label}</div>
                            <div style={{ fontSize: 18, fontWeight: 800, color: s.color }}>{s.count}</div>
                          </div>
                        ))}
                      </div>
                      {scopedRestaurantOrders.map((o) => {
                      const nextStageMap: Record<string, { status: string; label: string }> = {
                        ACCEPTED: { status: 'PREPARING', label: 'Start Preparing' },
                        PREPARING: { status: 'OUT_FOR_DELIVERY', label: 'Mark Out for Delivery' },
                        OUT_FOR_DELIVERY: { status: 'DELIVERED', label: 'Mark Delivered' },
                      };
                      const nextStep = nextStageMap[o.status];
                      return (
                        <div
                          key={o.id}
                          className="order-card"
                          style={{
                            gap: 10,
                            padding: '16px 18px',
                            background: '#ffffff',
                            border: '1px solid #e9e2fb',
                            borderRadius: 14,
                            boxShadow: '0 3px 12px rgba(91, 33, 182, 0.05)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                            <div>
                              <strong>{o.id}</strong> · {o.restaurant_name} ·{' '}
                              <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                                {new Date(o.created_at).toLocaleString()}
                              </span>
                            </div>
                            <span className={`status-badge ${o.status}`}>
                              {o.status === 'PLACED' ? 'Waiting for Restaurant Acceptance' : o.status}
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                            Customer Address: {o.delivery_address} · Payment: {o.payment_method} ({o.payment_status}) · Total: <strong>₹{o.total}</strong>
                          </div>
                          <div style={{ fontSize: 13 }}>
                            Items: {o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                          </div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {o.status === 'PLACED' && (
                              <>
                                <button className="btn btn-sm btn-primary" onClick={() => acceptRestaurantOrder(o.id)}>
                                  Accept Order
                                </button>
                                <button className="btn btn-sm btn-danger" onClick={() => rejectRestaurantOrder(o.id)}>
                                  Reject Order
                                </button>
                              </>
                            )}
                            {nextStep && (
                              <button
                                className="btn btn-sm btn-primary"
                                onClick={() => updateRestaurantStage(o.id, nextStep.status)}
                              >
                                {nextStep.label}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    </>
                  )}
                </div>
              </>
            );
          })()}
        </section>

        {/* Right Sidebar: Live Cart & Orders (customers only) */}
        {user.role !== 'restaurant' && (
          <aside className="panel">
          <div className="panel-header">
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className={`btn btn-sm ${sidebarTab === 'cart' ? 'btn-primary' : ''}`}
                onClick={() => setSidebarTab('cart')}
              >
                <ShoppingBag size={14} /> Cart ({cart?.item_count ?? 0})
              </button>
              <button
                className={`btn btn-sm ${sidebarTab === 'orders' ? 'btn-primary' : ''}`}
                onClick={() => setSidebarTab('orders')}
              >
                <Package size={14} /> Orders ({orders.length})
              </button>
            </div>
          </div>

          <div className="sidebar-body">
            {sidebarTab === 'cart' ? (
              !cart || cart.items.length === 0 ? (
                <div style={{ textAlign: 'center', color: 'var(--muted)', marginTop: 40, fontSize: 13 }}>
                  Your cart is empty. Add dishes from Explore or ask Genie!
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 14 }}>{cart.restaurant?.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                        {cart.restaurant?.city} · ETA ~{cart.estimated_eta_minutes} mins
                      </div>
                    </div>
                    <button className="btn btn-sm btn-danger" onClick={clearUserCart}>
                      <Trash2 size={13} /> Clear
                    </button>
                  </div>

                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="cart-item">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{item.name}</div>
                        <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                          ₹{item.unit_price} × {item.quantity} = ₹{item.line_total}
                        </div>
                      </div>
                      <div className="qty-box">
                        <button className="qty-btn" onClick={() => updateQty(item.dish_id, item.quantity - 1)}>
                          -
                        </button>
                        <span>{item.quantity}</span>
                        <button className="qty-btn" onClick={() => updateQty(item.dish_id, item.quantity + 1)}>
                          +
                        </button>
                      </div>
                    </div>
                  ))}

                  <div style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Subtotal</span>
                      <span>₹{cart.subtotal}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>GST (5%)</span>
                      <span>₹{cart.tax_amount}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Delivery Fee</span>
                      <span>{cart.delivery_fee === 0 ? 'FREE' : `₹${cart.delivery_fee}`}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: 15, marginTop: 4 }}>
                      <span>Total</span>
                      <span>₹{cart.total}</span>
                    </div>
                  </div>

                  <button
                    className="btn btn-primary"
                    style={{ justifyContent: 'center' }}
                    onClick={openCheckout}
                  >
                    Proceed to Checkout (₹{cart.total})
                  </button>
                </>
              )
            ) : orders.length === 0 ? (
              <div style={{ textAlign: 'center', color: 'var(--muted)', marginTop: 40, fontSize: 13 }}>
                No orders placed yet.
              </div>
            ) : (
              orders.map((o) => (
                <div key={o.id} className="order-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>{o.id}</strong>
                    <span className={`status-badge ${o.status}`}>{o.status}</span>
                  </div>
                  <div style={{ color: 'var(--muted)', fontSize: 12 }}>{o.restaurant_name}</div>
                  <div>
                    {o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')} — <strong>₹{o.total}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        localStorage.setItem('twiggy_tracked_order_id', o.id);
                        setTrackedOrder(o);
                        setActiveTab('track');
                      }}
                    >
                      Track
                    </button>
                    {['PLACED', 'ACCEPTED', 'PREPARING'].includes(o.status) && (
                      <button className="btn btn-sm btn-danger" onClick={() => setCancelTargetOrder(o)}>
                        Cancel
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>
        )}
      </main>

      {/* Cancel Order Confirmation Modal */}
      {cancelTargetOrder && (
        <div className="modal-backdrop" onClick={() => setCancelTargetOrder(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Cancel Order {cancelTargetOrder.id}?</h3>
            <p style={{ fontSize: 13, margin: 0 }}>
              {cancelTargetOrder.payment_status === 'PAID'
                ? `Your online payment of ₹${cancelTargetOrder.total} will be automatically refunded.`
                : 'No refund is needed for Cash on Delivery.'}
            </p>
            <div className="field">
              <label>Cancellation Reason</label>
              <input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setCancelTargetOrder(null)}>Keep Order</button>
              <button className="btn btn-danger" onClick={() => cancelUserOrder(cancelTargetOrder.id, cancelReason)}>
                Confirm Cancellation
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}

      <footer className="trust-footer">
        <span className="trust-item">
          <ShieldCheck size={14} color="var(--green)" /> Food Safety
        </span>
        <span className="trust-item">
          <Zap size={14} color="var(--accent)" /> Fast Delivery
        </span>
        <span className="trust-item">
          <Lock size={14} color="var(--purple)" /> Secure &amp; Private
        </span>
        <span className="trust-item">
          <Sparkles size={14} color="var(--purple)" /> Fresh &amp; Hygienic
        </span>
      </footer>
    </div>
  );
}
