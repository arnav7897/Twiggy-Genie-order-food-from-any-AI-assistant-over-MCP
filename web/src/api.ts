export type Diet = 'veg' | 'eggetarian' | 'nonveg' | 'jain';

export interface UserProfile {
  id: string;
  email: string | null;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number | null;
  is_eval?: boolean;
}

export interface CartItem {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  prep_minutes: number;
}

export interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  exclusions: string[];
  subtotal: number;
  item_count: number;
  version?: number;
}

export interface OrderRecord {
  id: string;
  restaurant_id: string;
  restaurant_name: string | null;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total_payable: number;
  placed_at: string;
  eta_at: string;
  state: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
}

export interface ToolTraceItem {
  tool: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  duration_ms?: number;
  summary?: string;
  route?: string;
  timestamp?: string;
}

export interface MenuResponse {
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    eta_minutes: number;
  };
  dishes: Array<Record<string, unknown>>;
  hidden_by_profile?: number;
  total_matching?: number;
}

export interface ChatEvent {
  type: string;
  phase?: string;
  tool?: string;
  args?: Record<string, unknown>;
  ok?: boolean;
  duration_ms?: number;
  summary?: string;
  cardType?: 'restaurants' | 'menu' | 'cart' | 'preview' | 'order';
  data?: Record<string, unknown>;
  text?: string;
  options?: string[];
  state?: string;
  route?: string;
  tool_calls?: number;
  error?: { code?: string; message?: string; hint?: string };
}

export const API_BASE = (
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE ?? ''
).replace(/\/$/, '');

export function getMcpEndpoint(): string {
  if (API_BASE) return `${API_BASE}/mcp`;
  if (typeof window !== 'undefined') return `${window.location.origin}/mcp`;
  return 'http://localhost:8080/mcp';
}

function authHeaders(token: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  };
}

export async function mintDemoToken(profile: {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<{ token: string; user: UserProfile }> {
  const res = await fetch(`${API_BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Failed to start sandbox session');
  return data;
}

export async function signupApi(payload: {
  email: string;
  password: string;
  name: string;
  diet: Diet;
  city: string;
  allergens: string[];
  budget?: number;
}): Promise<{ token: string; user: UserProfile }> {
  const res = await fetch(`${API_BASE}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Signup failed');
  return data;
}

export async function loginApi(payload: {
  email: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Login failed');
  return data;
}

export async function fetchProfile(token: string): Promise<UserProfile> {
  const res = await fetch(`${API_BASE}/api/auth/profile`, { headers: authHeaders(token) });
  if (!res.ok) throw new Error('Session expired');
  const data = (await res.json()) as { user: UserProfile };
  return data.user;
}

export async function updateProfileApi(
  token: string,
  patch: { diet?: Diet; city?: string; allergens?: string[]; budget?: number | null },
): Promise<UserProfile> {
  const res = await fetch(`${API_BASE}/api/auth/profile`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(patch),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Failed to update profile');
  return data.user;
}

export async function fetchRestaurantMenu(
  token: string,
  restaurantId: string,
  limit = 10,
): Promise<MenuResponse> {
  const res = await fetch(
    `${API_BASE}/api/restaurants/${encodeURIComponent(restaurantId)}/menu?limit=${limit}`,
    { headers: authHeaders(token) },
  );
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Could not load restaurant menu');
  return data as MenuResponse;
}

export async function fetchCart(token: string): Promise<CartView> {
  const res = await fetch(`${API_BASE}/api/cart`, { headers: authHeaders(token) });
  const data = (await res.json()) as { cart: CartView };
  return data.cart;
}

export async function addCartItem(
  token: string,
  dish_id: string,
  quantity = 1,
  replace_cart = false,
): Promise<
  | { ok: true; cart: CartView }
  | { ok: false; code: string; message: string; alternatives?: Array<{ id: string; name: string; price: number }> }
> {
  const res = await fetch(`${API_BASE}/api/cart/items`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ dish_id, quantity, ...(replace_cart ? { replace_cart: true } : {}) }),
  });
  const data = await res.json();
  if (!res.ok) {
    return {
      ok: false,
      code: data?.error?.code ?? 'ERROR',
      message: data?.error?.message ?? 'Could not add item',
      alternatives: data?.error?.details?.alternatives,
    };
  }
  return { ok: true, cart: data.cart };
}

export async function setCartQty(token: string, dish_id: string, quantity: number): Promise<CartView> {
  const res = await fetch(`${API_BASE}/api/cart/items/${encodeURIComponent(dish_id)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify({ quantity }),
  });
  const data = (await res.json()) as { cart: CartView };
  return data.cart;
}

export async function clearCartApi(token: string): Promise<CartView> {
  const res = await fetch(`${API_BASE}/api/cart`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
  const data = (await res.json()) as { cart: CartView };
  return data.cart;
}

export async function fetchOrders(token: string): Promise<OrderRecord[]> {
  const res = await fetch(`${API_BASE}/api/orders`, { headers: authHeaders(token) });
  if (!res.ok) return [];
  const data = (await res.json()) as { orders: OrderRecord[] };
  return data.orders ?? [];
}

export async function fetchOrderById(token: string, orderId: string): Promise<OrderRecord> {
  const res = await fetch(`${API_BASE}/api/orders/${encodeURIComponent(orderId)}`, {
    headers: authHeaders(token),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Could not load order');
  return data.order as OrderRecord;
}

export async function cancelOrderApi(token: string, orderId: string): Promise<OrderRecord> {
  const res = await fetch(`${API_BASE}/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
    headers: authHeaders(token),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? 'Could not cancel order');
  return data.order as OrderRecord;
}

export async function resetChatSession(token: string): Promise<void> {
  await fetch(`${API_BASE}/api/chat/session`, {
    method: 'DELETE',
    headers: authHeaders(token),
  });
}

export async function streamChat(
  token: string,
  message: string,
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
  activeRestaurantId?: string | null,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/chat`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({
      message,
      ...(activeRestaurantId ? { active_restaurant_id: activeRestaurantId } : {}),
    }),
    signal,
  });

  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    onEvent({
      type: 'error',
      error: err?.error ?? { message: `Request failed (${res.status})` },
    });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
      if (!dataLine) continue;
      try {
        const parsed = JSON.parse(dataLine.slice(6)) as ChatEvent;
        onEvent(parsed);
      } catch {
        // ignore malformed SSE chunk
      }
    }
  }
}
