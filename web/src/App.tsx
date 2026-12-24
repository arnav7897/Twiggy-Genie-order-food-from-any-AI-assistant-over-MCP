import { useEffect, useRef, useState } from 'react';
import {
  API_BASE,
  addCartItem,
  clearCartApi,
  fetchCart,
  fetchOrders,
  fetchProfile,
  getMcpEndpoint,
  mintDemoToken,
  resetChatSession,
  setCartQty,
  streamChat,
  updateProfileApi,
  type CartView,
  type ChatEvent,
  type Diet,
  type OrderRecord,
  type ToolTraceItem,
  type UserProfile,
} from './api';
import { AuthModal, McpDrawer, ProfileDrawer } from './components/Drawers';
import { Landing } from './components/Landing';
import { DietMark, OrderStepper } from './components/Marks';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  text?: string;
  traces?: ToolTraceItem[];
  cards?: Array<{ cardType: string; data: Record<string, unknown> }>;
  options?: string[];
  route?: string;
  errorCode?: string;
}

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];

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
  const [activeConfirmationId, setActiveConfirmationId] = useState<string | null>(null);
  const [activeOrder, setActiveOrder] = useState<OrderRecord | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [allTraces, setAllTraces] = useState<ToolTraceItem[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);

  // Preference state for landing top bar before session exists
  const [prefCity, setPrefCity] = useState('Bengaluru');
  const [prefDiet, setPrefDiet] = useState<Diet>('veg');

  // Drawers & UI toggles
  const [mcpOpen, setMcpOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(true);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);

  // Restore saved session silently on reload
  useEffect(() => {
    if (!token || user) return;
    void (async () => {
      try {
        const u = await fetchProfile(token);
        setUser(u);
        setPrefCity(u.city);
        setPrefDiet(u.diet);
        const [c, orders] = await Promise.all([fetchCart(token), fetchOrders(token)]);
        setCart(c);
        if (orders[0] && orders[0].state !== 'DELIVERED' && orders[0].state !== 'CANCELLED') {
          setActiveOrder(orders[0]);
        }
      } catch {
        localStorage.removeItem('twiggy_token');
        setToken('');
      }
    })();
  }, [token, user]);

  // Live SSE order tracking stream for active order
  useEffect(() => {
    if (!token || !activeOrder) return;
    if (activeOrder.state === 'DELIVERED' || activeOrder.state === 'CANCELLED') return;

    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/orders/${activeOrder.id}/stream`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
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
            const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const updated = JSON.parse(dataLine.slice(6)) as OrderRecord;
              if (updated.id) setActiveOrder(updated);
            } catch {
              // ignore chunk
            }
          }
        }
      } catch {
        // aborted on unmount
      }
    })();

    return () => controller.abort();
  }, [token, activeOrder?.id, activeOrder?.state]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function initSession(tok: string, u: UserProfile, initialPrompt?: string) {
    localStorage.setItem('twiggy_token', tok);
    setToken(tok);
    setUser(u);
    setPrefCity(u.city);
    setPrefDiet(u.diet);
    setAllTraces([]);
    setActiveConfirmationId(null);
    setGenieState('IDLE');
    setCart(await fetchCart(tok));
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: `Terminal ready. Policy locked to ${u.diet.toUpperCase()} in ${u.city}${u.allergens.length ? ` · avoiding ${u.allergens.join(', ')}` : ''}.`,
        options: [
          'Spicy veg under 300, no peanuts',
          'Show top restaurants',
          'kuch bhi',
        ],
      },
    ]);
    if (initialPrompt) {
      setTimeout(() => void sendMessageWithToken(tok, initialPrompt), 60);
    }
  }

  async function launchSandbox(presetPrompt?: string) {
    setLaunching(true);
    try {
      const { token: tok, user: u } = await mintDemoToken({
        diet: prefDiet,
        city: prefCity,
        allergens: prefDiet === 'veg' ? ['peanut'] : [],
        budget: 500,
      });
      await initSession(tok, u, presetPrompt);
    } finally {
      setLaunching(false);
    }
  }

  async function copyMcpQuick() {
    const endpoint = getMcpEndpoint();
    const snippet = JSON.stringify(
      {
        mcpServers: {
          'twiggy-genie': {
            url: endpoint,
            headers: { Authorization: `Bearer ${token || '<TOKEN>'}` },
          },
        },
      },
      null,
      2,
    );
    await navigator.clipboard.writeText(snippet);
    setCopiedMcp(true);
    setTimeout(() => setCopiedMcp(false), 1800);
  }

  async function handleTopbarCity(nextCity: string) {
    setPrefCity(nextCity);
    if (token && user) {
      const updated = await updateProfileApi(token, { city: nextCity });
      setUser(updated);
    }
  }

  async function handleTopbarDiet(nextDiet: Diet) {
    setPrefDiet(nextDiet);
    if (token && user) {
      const updated = await updateProfileApi(token, { diet: nextDiet });
      setUser(updated);
    }
  }

  async function handleSaveProfile(patch: {
    diet: Diet;
    city: string;
    allergens: string[];
    budget: number | null;
  }) {
    if (!token) return;
    const updated = await updateProfileApi(token, patch);
    setUser(updated);
    setPrefCity(updated.city);
    setPrefDiet(updated.diet);
    setMessages((prev) => [
      ...prev,
      {
        id: `sys-${Date.now()}`,
        role: 'assistant',
        text: `Policy updated → ${updated.diet.toUpperCase()} · ${updated.city}${updated.allergens.length ? ` · no ${updated.allergens.join(', ')}` : ''}${updated.budget ? ` · budget ₹${updated.budget}` : ''}. Re-checked automatically on preview & place.`,
      },
    ]);
  }

  async function logout() {
    if (token) void resetChatSession(token).catch(() => {});
    localStorage.removeItem('twiggy_token');
    setToken('');
    setUser(null);
    setCart(EMPTY_CART);
    setActiveOrder(null);
    setActiveConfirmationId(null);
    setMessages([]);
    setAllTraces([]);
    setGenieState('IDLE');
  }

  async function sendMessageWithToken(activeToken: string, text: string) {
    const trimmed = text.trim();
    if (!trimmed || !activeToken || sending) return;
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
      await streamChat(activeToken, trimmed, (ev: ChatEvent) => {
        if (ev.type === 'tool_start' && ev.tool) {
          const item: ToolTraceItem = { tool: ev.tool, args: ev.args };
          updateAssistant((m) => ({ ...m, traces: [...(m.traces ?? []), item] }));
          setAllTraces((prev) => [...prev, item]);
        } else if (ev.type === 'tool_end' && ev.tool) {
          const finished: ToolTraceItem = {
            tool: ev.tool,
            ok: ev.ok,
            duration_ms: ev.duration_ms,
            summary: ev.summary,
          };
          updateAssistant((m) => {
            const traces = [...(m.traces ?? [])];
            const idx = traces.length - 1;
            if (idx >= 0 && traces[idx]?.tool === ev.tool) traces[idx] = finished;
            return { ...m, traces };
          });
          setAllTraces((prev) => {
            const next = [...prev];
            const idx = next.length - 1;
            if (idx >= 0 && next[idx]?.tool === ev.tool) next[idx] = finished;
            return next;
          });
        } else if (ev.type === 'card' && ev.cardType && ev.data) {
          updateAssistant((m) => ({
            ...m,
            cards: [...(m.cards ?? []), { cardType: ev.cardType!, data: ev.data! }],
          }));
          if (ev.cardType === 'cart' && ev.data.cart) {
            setCart(ev.data.cart as CartView);
          } else if (ev.cardType === 'preview' && ev.data.confirmation_id) {
            setActiveConfirmationId(String(ev.data.confirmation_id));
          } else if (ev.cardType === 'order' && ev.data.order) {
            setActiveOrder(ev.data.order as OrderRecord);
            setActiveConfirmationId(null);
            void fetchCart(activeToken).then(setCart);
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
            errorCode: ev.error?.code,
            text: ev.error?.message ?? 'Request failed.',
          }));
        }
      });
    } finally {
      setSending(false);
    }
  }

  async function sendMessage(text: string) {
    await sendMessageWithToken(token, text);
  }

  async function handleQuickAdd(dishId: string, replaceCart = false) {
    if (!token) return;
    const res = await addCartItem(token, dishId, 1, replaceCart);
    if (!res.ok) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          errorCode: res.code,
          text: res.message,
          options:
            res.code === 'CART_RESTAURANT_CONFLICT'
              ? ['Clear cart']
              : (res.alternatives ?? []).slice(0, 3).map((a) => `add ${a.name}`),
        },
      ]);
      setAllTraces((prev) => [
        ...prev,
        { tool: 'add_to_cart', ok: false, summary: `${res.code}: ${res.message}` },
      ]);
      return;
    }
    setCart(res.cart);
    setActiveConfirmationId(null);
    setGenieState('CART');
    setAllTraces((prev) => [
      ...prev,
      { tool: 'add_to_cart', ok: true, summary: `cart: ${res.cart.item_count} item(s), ₹${res.cart.subtotal}` },
    ]);
  }

  async function handleQty(dishId: string, qty: number) {
    if (!token) return;
    const updated = await setCartQty(token, dishId, qty);
    setCart(updated);
    setActiveConfirmationId(null);
  }

  async function handleClear() {
    if (!token) return;
    setCart(await clearCartApi(token));
    setActiveConfirmationId(null);
  }

  const deliveryFee = cart.items.length === 0 ? 0 : cart.subtotal >= 500 ? 0 : 40;
  const taxes = Math.round(cart.subtotal * 0.05);
  const estTotal = cart.subtotal + deliveryFee + taxes;
  const budgetCap = user?.budget ?? 500;
  const budgetPct = Math.min(100, Math.round((estTotal / Math.max(budgetCap, 1)) * 100));
  const overBudget = estTotal > budgetCap && cart.items.length > 0;
  const highValue = estTotal > 2000;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="wordmark"
            onClick={() => {
              if (user) return;
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            TWIGGY <span className="wordmark-sep">//</span> GENIE
          </button>

          <select
            className="tb-select"
            aria-label="City"
            value={prefCity}
            onChange={(e) => void handleTopbarCity(e.target.value)}
          >
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <div className="tb-diet-strip" role="group" aria-label="Diet mode">
            {DIETS.map((d) => (
              <button
                key={d}
                type="button"
                className={`tb-diet-btn ${prefDiet === d ? 'active' : ''}`}
                onClick={() => void handleTopbarDiet(d)}
              >
                {d === 'eggetarian' ? 'EGG' : d.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div className="topbar-right">
          <button type="button" className="tb-btn" onClick={() => setMcpOpen(true)}>
            MCP Setup
          </button>
          {user ? (
            <>
              <button type="button" className="tb-btn" onClick={() => setProfileOpen(true)}>
                {user.is_eval ? 'SANDBOX' : user.name || 'PROFILE'}
              </button>
              <button type="button" className="tb-btn subtle" onClick={() => void logout()}>
                Exit
              </button>
            </>
          ) : (
            <button type="button" className="tb-btn dark" onClick={() => setAuthOpen(true)}>
              Sign In
            </button>
          )}
        </div>
      </header>

      {!user ? (
        <Landing
          onLaunchSandbox={(preset) => void launchSandbox(preset)}
          onCopyMcpConfig={() => void copyMcpQuick()}
          launching={launching}
          copiedMcp={copiedMcp}
        />
      ) : (
        <div className={`workspace ${traceOpen ? 'with-trace' : 'no-trace'}`}>
          {/* Collapsible Dark Tool Trace Rail */}
          <aside className={`trace-rail ${traceOpen ? 'open' : 'collapsed'}`}>
            <div className="trace-rail-head">
              {traceOpen && <span>MCP TRACE LOG ({allTraces.length})</span>}
              <button
                type="button"
                className="trace-toggle"
                onClick={() => setTraceOpen((v) => !v)}
                aria-label="Toggle MCP trace rail"
              >
                {traceOpen ? '◂' : '▸'}
              </button>
            </div>
            {traceOpen && (
              <div className="trace-rail-body">
                {allTraces.length === 0 ? (
                  <div className="trace-empty">
                    Waiting for first tool call…
                    <br />
                    Every Genie action executes via in-memory <code>/mcp</code>.
                  </div>
                ) : (
                  allTraces.map((t, i) => (
                    <div
                      key={i}
                      className={`trace-entry ${t.ok === false ? 'err' : t.ok ? 'ok' : 'run'}`}
                    >
                      <div className="trace-entry-top">
                        <span className="trace-entry-tool">{t.tool}</span>
                        {t.duration_ms !== undefined && (
                          <span className="trace-entry-ms num">{t.duration_ms}ms</span>
                        )}
                      </div>
                      {t.summary && <div className="trace-entry-sum">{t.summary}</div>}
                    </div>
                  ))
                )}
              </div>
            )}
          </aside>

          {/* Main Streaming Chat & Cards */}
          <main className="chat-main">
            <div className="chat-status-bar">
              <div className="status-left">
                <span className="state-badge">{genieState}</span>
                <span className="profile-chip">
                  <DietMark type={user.diet} label />
                  <span className="sep">·</span>
                  <span>{user.city}</span>
                  {user.allergens.length > 0 && (
                    <>
                      <span className="sep">·</span>
                      <span className="danger-txt">NO {user.allergens.join(', ').toUpperCase()}</span>
                    </>
                  )}
                </span>
              </div>
              <button type="button" className="link-btn" onClick={() => setProfileOpen(true)}>
                Edit Profile
              </button>
            </div>

            {activeOrder && (
              <div className="live-order-bar">
                <div className="live-order-head">
                  <span>
                    LIVE ORDER <code>{activeOrder.id.slice(0, 8)}</code> ·{' '}
                    <strong className="num">₹{activeOrder.total_payable}</strong>
                  </span>
                  <span className={`order-pill ${activeOrder.state.toLowerCase()}`}>
                    {activeOrder.state}
                  </span>
                </div>
                <OrderStepper state={activeOrder.state} />
              </div>
            )}

            <section className="chat-feed">
              {messages.map((m) => (
                <article key={m.id} className={`chat-msg ${m.role}`}>
                  {m.role === 'assistant' && m.traces && m.traces.length > 0 && (
                    <div className="inline-traces">
                      {m.traces.map((t, i) => (
                        <span
                          key={i}
                          className={`inline-trace ${t.ok === false ? 'err' : t.ok ? 'ok' : 'run'}`}
                        >
                          {t.tool}
                          {t.duration_ms !== undefined ? ` ${t.duration_ms}ms` : ''}
                        </span>
                      ))}
                    </div>
                  )}

                  {m.text && (
                    <div className={`msg-bubble ${m.errorCode ? 'danger-box' : ''}`}>
                      {m.errorCode && <code className="err-code">{m.errorCode}</code>}
                      <p>{m.text}</p>
                    </div>
                  )}

                  {m.cards?.map((c, idx) => (
                    <div key={idx} className="structured-card-wrap">
                      {c.cardType === 'restaurants' && (
                        <div className="structured-card">
                          <div className="sc-head">
                            <span>RESTAURANT RESULTS</span>
                            <span className="num">
                              {((c.data.restaurants as unknown[]) ?? []).length} FOUND
                            </span>
                          </div>
                          {((c.data.restaurants as Array<Record<string, unknown>>) ?? []).length ===
                          0 ? (
                            <div className="sc-empty">
                              No open safe restaurants matched. Try relaxing price or ETA.
                            </div>
                          ) : (
                            ((c.data.restaurants as Array<Record<string, unknown>>) ?? []).map(
                              (r) => (
                                <div key={String(r.id)} className="sc-row">
                                  <div>
                                    <div className="sc-title">
                                      <strong>{String(r.name)}</strong>
                                      <code className="id-tag">{String(r.id)}</code>
                                    </div>
                                    <div className="sc-meta num">
                                      {String(r.cuisine)} · ★ {String(r.rating)} ·{' '}
                                      {String(r.eta_minutes)} min · from ₹{String(r.min_price)}
                                    </div>
                                    {Number(r.hidden_by_profile ?? 0) > 0 && (
                                      <div className="hidden-note">
                                        {String(r.hidden_by_profile)} dishes hidden by policy
                                      </div>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    className="btn-outline sm"
                                    onClick={() => void sendMessage(`show menu for ${String(r.id)}`)}
                                  >
                                    MENU →
                                  </button>
                                </div>
                              ),
                            )
                          )}
                        </div>
                      )}

                      {c.cardType === 'menu' && (
                        <div className="structured-card">
                          <div className="sc-head">
                            <span>
                              MENU ·{' '}
                              {String((c.data.restaurant as { name?: string })?.name ?? 'RESTAURANT')}
                            </span>
                            <span className="num">
                              {Number(c.data.hidden_by_profile ?? 0)} HIDDEN BY POLICY
                            </span>
                          </div>
                          {((c.data.dishes as Array<Record<string, unknown>>) ?? []).map((d) => (
                            <div key={String(d.id)} className="sc-row">
                              <div className="sc-dish-left">
                                <DietMark
                                  type={String(d.veg_type)}
                                  jain={Boolean(d.jain_friendly)}
                                />
                                <div>
                                  <div className="sc-title">
                                    <strong>{String(d.name)}</strong>
                                    <code className="id-tag">{String(d.id)}</code>
                                  </div>
                                  <div className="sc-meta num">
                                    spice {String(d.spice_level)}/5 · {String(d.prep_minutes)} min ·
                                    ₹{String(d.price)}
                                  </div>
                                </div>
                              </div>
                              <button
                                type="button"
                                className="btn-yellow sm"
                                onClick={() => void handleQuickAdd(String(d.id))}
                              >
                                + ADD
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {c.cardType === 'preview' && (
                        <div
                          className={`preview-gate-card ${Boolean(c.data.requires_high_value_ack) ? 'amber' : 'yellow'}`}
                        >
                          <div className="pg-head">
                            <span>
                              {Boolean(c.data.requires_high_value_ack)
                                ? 'HIGH-VALUE GATE (> ₹2,000)'
                                : 'PREVIEW CONFIRMATION GATE'}
                            </span>
                            <code>{String(c.data.confirmation_id ?? '').slice(0, 14)}…</code>
                          </div>
                          <div className="pg-breakdown num">
                            <div>
                              <span>Subtotal</span>
                              <span>₹{String(c.data.subtotal)}</span>
                            </div>
                            <div>
                              <span>Delivery Fee</span>
                              <span>₹{String(c.data.delivery_fee)}</span>
                            </div>
                            <div>
                              <span>Taxes</span>
                              <span>₹{String(c.data.taxes)}</span>
                            </div>
                            <div className="pg-total">
                              <span>TOTAL PAYABLE</span>
                              <span>₹{String(c.data.total_payable)}</span>
                            </div>
                          </div>
                          {Array.isArray(c.data.warnings) &&
                            (c.data.warnings as Array<{ message?: string }>).map((w, wi) => (
                              <div key={wi} className="pg-warn">
                                {w.message}
                              </div>
                            ))}
                          <div className="pg-actions">
                            <button
                              type="button"
                              className="btn-primary-offset sm"
                              onClick={() => void sendMessage('yes')}
                            >
                              {genieState === 'HIGH_VALUE_ACK'
                                ? 'YES, SECOND ACK & PLACE ORDER'
                                : 'YES, PLACE ORDER'}
                            </button>
                            <button
                              type="button"
                              className="btn-outline sm"
                              onClick={() => void sendMessage('cancel')}
                            >
                              CANCEL
                            </button>
                          </div>
                        </div>
                      )}

                      {c.cardType === 'order' && Boolean(c.data.order) && (
                        <div className="structured-card">
                          <div className="sc-head">
                            <span>ORDER RECEIPT</span>
                            <code>
                              {String((c.data.order as Record<string, unknown>).id).slice(0, 12)}…
                            </code>
                          </div>
                          <div className="sc-order-body">
                            <div className="sc-meta num">
                              Total ₹
                              {String((c.data.order as Record<string, unknown>).total_payable)} ·{' '}
                              {String((c.data.order as Record<string, unknown>).state)}
                            </div>
                            <OrderStepper
                              state={
                                (c.data.order as OrderRecord).state ?? 'PLACED'
                              }
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ))}

                  {m.options && m.options.length > 0 && (
                    <div className="quick-chips">
                      {m.options.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className="quick-chip"
                          onClick={() => {
                            if (opt === 'Clear cart') {
                              void handleClear();
                            } else {
                              void sendMessage(opt);
                            }
                          }}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}

                  {m.route && <span className="route-micro">route:{m.route}</span>}
                </article>
              ))}
              <div ref={bottomRef} />
            </section>

            <form
              className="composer-bar"
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage(input);
              }}
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Order in English or Hinglish… (e.g. teekha veg bina moongphali)"
                disabled={sending}
                aria-label="Message Twiggy Genie"
              />
              <button
                type="submit"
                className="btn-primary-offset sm"
                disabled={sending || !input.trim()}
              >
                {sending ? 'RUNNING…' : 'SEND →'}
              </button>
            </form>
          </main>

          {/* Right Pane: Thermal Receipt Live Cart */}
          <aside className={`cart-rail ${mobileCartOpen ? 'mobile-open' : ''}`}>
            <div className="cart-receipt">
              <div className="ticket-head">
                <span className="ticket-brand">LIVE CART TICKET</span>
                {cart.items.length > 0 && (
                  <button type="button" className="cart-clear-btn" onClick={() => void handleClear()}>
                    CLEAR
                  </button>
                )}
              </div>

              <div className="cart-meta-row">
                <strong>{cart.restaurant_name ?? 'No restaurant selected'}</strong>
                {activeConfirmationId && (
                  <span className="cnf-badge">{activeConfirmationId.slice(0, 11)}…</span>
                )}
              </div>

              {cart.exclusions.length > 0 && (
                <div className="cart-excl-bar">
                  {cart.exclusions.map((ex) => (
                    <span key={ex} className="excl-tag">
                      NO {ex.toUpperCase()}
                    </span>
                  ))}
                </div>
              )}

              {cart.items.length === 0 ? (
                <div className="cart-empty">
                  Add dishes from a menu card or ask Genie to build your order.
                </div>
              ) : (
                <>
                  <div className="cart-lines">
                    {cart.items.map((item) => (
                      <div key={item.dish_id} className="cart-line-row">
                        <div className="cart-line-info">
                          <strong>{item.name}</strong>
                          <span className="num">₹{item.unit_price}</span>
                        </div>
                        <div className="qty-stepper">
                          <button
                            type="button"
                            onClick={() => void handleQty(item.dish_id, item.quantity - 1)}
                            aria-label={`Decrease quantity of ${item.name}`}
                          >
                            −
                          </button>
                          <span className="num">{item.quantity}</span>
                          <button
                            type="button"
                            disabled={item.quantity >= 10}
                            onClick={() => void handleQty(item.dish_id, item.quantity + 1)}
                            aria-label={`Increase quantity of ${item.name}`}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="cart-totals num">
                    <div>
                      <span>Subtotal</span>
                      <span>₹{cart.subtotal}</span>
                    </div>
                    <div>
                      <span>Delivery {cart.subtotal >= 500 ? '(free ≥ ₹500)' : ''}</span>
                      <span>₹{deliveryFee}</span>
                    </div>
                    <div>
                      <span>Taxes (5%)</span>
                      <span>₹{taxes}</span>
                    </div>
                    <div className="grand">
                      <span>EST. PAYABLE</span>
                      <span>₹{estTotal}</span>
                    </div>
                  </div>

                  <div className="budget-meter">
                    <div className="budget-meter-labels num">
                      <span>BUDGET ₹{budgetCap}</span>
                      <span className={overBudget ? 'danger-txt' : 'veg-txt'}>
                        {overBudget ? `+₹${estTotal - budgetCap} OVER` : `${budgetPct}% USED`}
                      </span>
                    </div>
                    <div className="budget-track">
                      <div
                        className={`budget-fill ${overBudget ? 'over' : highValue ? 'amber' : 'ok'}`}
                        style={{ width: `${budgetPct}%` }}
                      />
                    </div>
                  </div>

                  {highValue && (
                    <div className="pg-warn">
                      Total exceeds ₹2,000 — two explicit confirmations required.
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn-primary-offset full"
                    disabled={sending}
                    onClick={() => {
                      setMobileCartOpen(false);
                      void sendMessage('preview my order');
                    }}
                  >
                    Preview Order &amp; Issue cnf_* →
                  </button>
                </>
              )}
            </div>
          </aside>

          {/* Mobile Persistent Bottom Cart Bar */}
          <div className="mobile-cart-bar">
            <button
              type="button"
              className="mobile-cart-trigger"
              onClick={() => setMobileCartOpen((v) => !v)}
            >
              <span>
                {cart.item_count} ITEM{cart.item_count === 1 ? '' : 'S'}
                {activeOrder ? ` · ${activeOrder.state}` : ''}
              </span>
              <span className="num">
                ₹{estTotal} {mobileCartOpen ? '▾' : '▴'}
              </span>
            </button>
          </div>
        </div>
      )}

      <McpDrawer open={mcpOpen} token={token} onClose={() => setMcpOpen(false)} />
      <ProfileDrawer
        open={profileOpen}
        user={user}
        onSave={handleSaveProfile}
        onClose={() => setProfileOpen(false)}
      />
      <AuthModal
        open={authOpen}
        onSuccess={(tok, u) => void initSession(tok, u)}
        onClose={() => setAuthOpen(false)}
      />
    </div>
  );
}
