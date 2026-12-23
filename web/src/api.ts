export interface UserProfile {
  id: string;
  email: string | null;
  name: string;
  diet: 'veg' | 'eggetarian' | 'nonveg' | 'jain';
  allergens: string[];
  city: string;
  budget: number | null;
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
}

export interface ToolTraceItem {
  tool: string;
  ok?: boolean;
  duration_ms?: number;
  summary?: string;
}

export interface ChatEvent {
  type: string;
  phase?: string;
  tool?: string;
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

const API_BASE =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE ?? '')
    .replace(/\/$/, '');

function authHeaders(token: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  };
}

export async function mintDemoToken(profile: {
  diet: string;
  allergens: string[];
  city: string;
  budget?: number;
}): Promise<{ token: string; user: UserProfile }> {
  const res = await fetch(`${API_BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error('Failed to start session');
  return res.json();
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
): Promise<{ ok: true; cart: CartView } | { ok: false; message: string }> {
  const res = await fetch(`${API_BASE}/api/cart/items`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ dish_id, quantity }),
  });
  const data = await res.json();
  if (!res.ok) return { ok: false, message: data?.error?.message ?? 'Could not add item' };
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

export async function streamChat(
  token: string,
  message: string,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/chat`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ message }),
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
