import { useEffect, useRef, useState } from 'react';
import {
  addCartItem,
  clearCartApi,
  fetchCart,
  mintDemoToken,
  setCartQty,
  streamChat,
  type CartView,
  type ChatEvent,
  type ToolTraceItem,
  type UserProfile,
} from './api';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text?: string;
  traces?: ToolTraceItem[];
  cards?: Array<{ cardType: string; data: Record<string, unknown> }>;
  options?: string[];
  route?: string;
}

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS: Array<UserProfile['diet']> = ['veg', 'eggetarian', 'nonveg', 'jain'];

const EMPTY_CART: CartView = {
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  exclusions: [],
  subtotal: 0,
  item_count: 0,
};

export function App() {
  const [token, setToken] = useState<string>(() => localStorage.getItem('twiggy_token') ?? '');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartView>(EMPTY_CART);
  const [genieState, setGenieState] = useState<string>('IDLE');
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  // Quick-start profile form
  const [diet, setDiet] = useState<UserProfile['diet']>('veg');
  const [city, setCity] = useState('Bengaluru');
  const [allergensInput, setAllergensInput] = useState('peanut');
  const [budgetInput, setBudgetInput] = useState('500');

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function startSession() {
    const allergens = allergensInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const budget = Number(budgetInput) > 0 ? Number(budgetInput) : undefined;
    const { token: tok, user: u } = await mintDemoToken({ diet, city, allergens, budget });
    localStorage.setItem('twiggy_token', tok);
    setToken(tok);
    setUser(u);
    setCart(await fetchCart(tok));
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: `Hi! I'm Twiggy Genie. Profile: ${u.diet} in ${u.city}${u.allergens.length ? ` (avoiding ${u.allergens.join(', ')})` : ''}. What are you craving?`,
        options: ['Show spicy veg food under 350', 'Something light & Jain', 'Show top restaurants'],
      },
    ]);
  }

  function logout() {
    localStorage.removeItem('twiggy_token');
    setToken('');
    setUser(null);
    setCart(EMPTY_CART);
    setMessages([]);
    setGenieState('IDLE');
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !token || sending) return;
    setInput('');
    setSending(true);

    const userMsg: Message = { id: `u-${Date.now()}`, role: 'user', text: trimmed };
    const assistantId = `a-${Date.now()}`;
    const assistantMsg: Message = {
      id: assistantId,
      role: 'assistant',
      traces: [],
      cards: [],
    };
    setMessages((prev) => [...prev, userMsg, assistantMsg]);

    const updateAssistant = (fn: (m: Message) => Message) => {
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? fn(m) : m)));
    };

    try {
      await streamChat(token, trimmed, (ev: ChatEvent) => {
        if (ev.type === 'tool_start' && ev.tool) {
          updateAssistant((m) => ({
            ...m,
            traces: [...(m.traces ?? []), { tool: ev.tool! }],
          }));
        } else if (ev.type === 'tool_end' && ev.tool) {
          updateAssistant((m) => {
            const traces = [...(m.traces ?? [])];
            const last = traces.length - 1;
            if (last >= 0 && traces[last]?.tool === ev.tool) {
              traces[last] = {
                tool: ev.tool!,
                ok: ev.ok,
                duration_ms: ev.duration_ms,
                summary: ev.summary,
              };
            }
            return { ...m, traces };
          });
        } else if (ev.type === 'card' && ev.cardType && ev.data) {
          updateAssistant((m) => ({
            ...m,
            cards: [...(m.cards ?? []), { cardType: ev.cardType!, data: ev.data! }],
          }));
          if (ev.cardType === 'cart' && ev.data.cart) {
            setCart(ev.data.cart as CartView);
          } else if (ev.cardType === 'order') {
            void fetchCart(token).then(setCart);
          }
        } else if (ev.type === 'question' && ev.text) {
          updateAssistant((m) => ({
            ...m,
            text: ev.text,
            options: ev.options ?? [],
          }));
        } else if (ev.type === 'delta' && ev.text) {
          updateAssistant((m) => ({
            ...m,
            text: m.text ? `${m.text} ${ev.text}` : ev.text,
          }));
        } else if (ev.type === 'state' && ev.state) {
          setGenieState(ev.state);
        } else if (ev.type === 'done' && ev.route) {
          updateAssistant((m) => ({ ...m, route: ev.route }));
        } else if (ev.type === 'error') {
          updateAssistant((m) => ({
            ...m,
            text: ev.error?.message ?? 'Something went wrong.',
          }));
        }
      });
    } finally {
      setSending(false);
    }
  }

  async function handleQuickAdd(dishId: string) {
    if (!token) return;
    const res = await addCartItem(token, dishId, 1);
    if (!res.ok) {
      setMessages((prev) => [
        ...prev,
        { id: `err-${Date.now()}`, role: 'assistant', text: res.message },
      ]);
      return;
    }
    setCart(res.cart);
  }

  async function handleQty(dishId: string, qty: number) {
    if (!token) return;
    setCart(await setCartQty(token, dishId, qty));
  }

  async function handleClear() {
    if (!token) return;
    setCart(await clearCartApi(token));
  }

  if (!token || !user) {
    return (
      <div className="login-wrap">
        <div className="login-card">
          <h1>Twiggy Genie</h1>
          <p className="subtitle">
            Guardrail-first AI food ordering powered by MCP &amp; Policy Engine.
          </p>
          <div className="field">
            <label>Diet</label>
            <select value={diet} onChange={(e) => setDiet(e.target.value as UserProfile['diet'])}>
              {DIETS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>City</label>
            <select value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Allergens (comma-separated, Hinglish OK)</label>
            <input
              value={allergensInput}
              onChange={(e) => setAllergensInput(e.target.value)}
              placeholder="e.g. moongphali, dairy"
            />
          </div>
          <div className="field">
            <label>Budget (₹)</label>
            <input
              type="number"
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value)}
              placeholder="500"
            />
          </div>
          <button className="primary-btn" onClick={() => void startSession()}>
            Start Ordering
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="layout">
      <main className="chat-pane">
        <header className="topbar">
          <div>
            <strong>Twiggy Genie</strong>
            <span className="pill">{genieState}</span>
            <span className="pill muted">
              {user.diet} · {user.city}
              {user.allergens.length ? ` · no ${user.allergens.join('/')}` : ''}
            </span>
          </div>
          <button className="ghost-btn" onClick={logout}>
            Switch Profile
          </button>
        </header>

        <section className="messages">
          {messages.map((m) => (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.traces && m.traces.length > 0 && (
                <div className="traces">
                  {m.traces.map((t, i) => (
                    <span
                      key={i}
                      className={`trace ${t.ok === false ? 'err' : t.ok ? 'ok' : 'run'}`}
                    >
                      {t.tool}
                      {t.duration_ms !== undefined ? ` · ${t.duration_ms}ms` : ''}
                      {t.summary ? ` · ${t.summary}` : ''}
                    </span>
                  ))}
                </div>
              )}

              {m.text && <p className="bubble">{m.text}</p>}

              {m.cards?.map((c, idx) => (
                <div key={idx} className="card">
                  {c.cardType === 'restaurants' &&
                    ((c.data.restaurants as Array<Record<string, unknown>>) ?? []).map((r) => (
                      <div key={String(r.id)} className="card-row">
                        <div>
                          <strong>{String(r.name)}</strong> · {String(r.cuisine)}
                          <div className="meta">
                            ★ {String(r.rating)} · {String(r.eta_minutes)} min · from ₹
                            {String(r.min_price)}
                          </div>
                        </div>
                        <button
                          className="chip-btn"
                          onClick={() => void sendMessage(`show menu for ${String(r.id)}`)}
                        >
                          Menu
                        </button>
                      </div>
                    ))}

                  {c.cardType === 'menu' &&
                    ((c.data.dishes as Array<Record<string, unknown>>) ?? []).map((d) => (
                      <div key={String(d.id)} className="card-row">
                        <div>
                          <strong>{String(d.name)}</strong>
                          <div className="meta">
                            {String(d.veg_type)} · spice {String(d.spice_level)}/5 · ₹
                            {String(d.price)}
                          </div>
                        </div>
                        <button
                          className="chip-btn"
                          onClick={() => void handleQuickAdd(String(d.id))}
                        >
                          + Add
                        </button>
                      </div>
                    ))}

                  {c.cardType === 'preview' && (
                    <div>
                      <strong>Order Preview</strong>
                      <div className="meta">
                        Subtotal ₹{String(c.data.subtotal)} · Fee ₹{String(c.data.delivery_fee)} ·
                        Tax ₹{String(c.data.taxes)}
                      </div>
                      <div className="total">Total: ₹{String(c.data.total_payable)}</div>
                      {Boolean(c.data.requires_high_value_ack) && (
                        <div className="warn">Above ₹2,000 — requires two confirmations.</div>
                      )}
                      {Array.isArray(c.data.warnings) &&
                        (c.data.warnings as Array<{ message?: string }>).map((w, wi) => (
                          <div key={wi} className="warn">
                            {w.message}
                          </div>
                        ))}
                      <div className="options">
                        <button className="primary-btn sm" onClick={() => void sendMessage('yes')}>
                          Confirm Order
                        </button>
                        <button className="ghost-btn sm" onClick={() => void sendMessage('cancel')}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {c.cardType === 'order' && Boolean(c.data.order) && (
                    <div>
                      <strong>
                        Order {String((c.data.order as Record<string, unknown>).state)}
                      </strong>
                      <div className="meta">
                        ID: {String((c.data.order as Record<string, unknown>).id)} · ₹
                        {String((c.data.order as Record<string, unknown>).total_payable)}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {m.options && m.options.length > 0 && (
                <div className="options">
                  {m.options.map((opt) => (
                    <button key={opt} className="chip-btn" onClick={() => void sendMessage(opt)}>
                      {opt}
                    </button>
                  ))}
                </div>
              )}

              {m.route && <div className="route-tag">route: {m.route}</div>}
            </div>
          ))}
          <div ref={bottomRef} />
        </section>

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(input);
          }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask in English or Hinglish… (e.g. teekha veg bina moongphali)"
            disabled={sending}
          />
          <button className="primary-btn" type="submit" disabled={sending || !input.trim()}>
            {sending ? '…' : 'Send'}
          </button>
        </form>
      </main>

      <aside className="cart-pane">
        <div className="cart-header">
          <h2>Live Cart</h2>
          {cart.items.length > 0 && (
            <button className="ghost-btn sm" onClick={() => void handleClear()}>
              Clear
            </button>
          )}
        </div>
        {cart.restaurant_name && <div className="meta">{cart.restaurant_name}</div>}
        {cart.exclusions.length > 0 && (
          <div className="pill warn-pill">Excluding: {cart.exclusions.join(', ')}</div>
        )}
        {cart.items.length === 0 ? (
          <p className="meta">Your cart is empty.</p>
        ) : (
          <>
            <div className="cart-items">
              {cart.items.map((item) => (
                <div key={item.dish_id} className="cart-item">
                  <div>
                    <strong>{item.name}</strong>
                    <div className="meta">₹{item.unit_price} each</div>
                  </div>
                  <div className="qty-ctrl">
                    <button onClick={() => void handleQty(item.dish_id, item.quantity - 1)}>
                      -
                    </button>
                    <span>{item.quantity}</span>
                    <button
                      onClick={() => void handleQty(item.dish_id, item.quantity + 1)}
                      disabled={item.quantity >= 10}
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="cart-footer">
              <div className="total">Subtotal: ₹{cart.subtotal}</div>
              <button
                className="primary-btn"
                onClick={() => void sendMessage('preview my order')}
                disabled={sending}
              >
                Preview Order
              </button>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
