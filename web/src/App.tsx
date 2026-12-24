import { useEffect, useRef, useState } from 'react';
import {
  API_BASE,
  addCartItem,
  clearCartApi,
  fetchCart,
  fetchOrders,
  fetchProfile,
  fetchRestaurantMenu,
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
import { AuthModal, ExitConfirmModal, McpDrawer, ProfileDrawer } from './components/Drawers';
import { Landing } from './components/Landing';
import { DietMark, OrderStepper } from './components/Marks';
import { WalkthroughOverlay } from './components/Walkthrough';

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
const WALKTHROUGH_STORAGE_KEY = 'twiggy_walkthrough_done_v1';

const EMPTY_CART: CartView = {
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  exclusions: [],
  subtotal: 0,
  item_count: 0,
};

function formatDietLabel(d: Diet): string {
  if (d === 'veg') return 'Veg';
  if (d === 'jain') return 'Jain';
  if (d === 'eggetarian') return 'Egg';
  return 'Non-Veg';
}

function formatSpiceLabel(level: number): { text: string; cls: string } {
  if (level >= 4) return { text: 'Spicy', cls: 'hot' };
  if (level >= 2) return { text: 'Medium', cls: 'med' };
  return { text: 'Mild', cls: 'mild' };
}

function sanitizeDisplayBubble(raw?: string): string | undefined {
  if (!raw) return raw;
  // Clean stray internal database IDs if an external LLM ever echoes them
  return raw
    .replace(/\s*\([RD]\d{3,4}\)/g, '')
    .replace(/\b[RD]\d{3,4}\b[:,]?\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function describeToolThinking(tool: string, city: string, diet: Diet, allergens: string[]): string {
  const guardLabel = [
    formatDietLabel(diet),
    ...allergens.map((a) => `No ${a}`),
  ].join(' + ');
  switch (tool) {
    case 'search_restaurants':
      return `Searching ${city} restaurants · applying ${guardLabel} guardrails…`;
    case 'get_menu':
      return `Loading safe menu · filtering unsafe dishes (${guardLabel})…`;
    case 'add_to_cart':
      return `Verifying ingredient safety & adding to cart…`;
    case 'preview_order':
      return `Re-checking live guardrails & generating confirmation ticket…`;
    case 'place_order':
      return `Placing atomic order & opening live tracker…`;
    case 'track_order':
      return `Checking live delivery timeline…`;
    case 'cancel_order':
      return `Cancelling order cleanly…`;
    default:
      return `Running ${tool}…`;
  }
}

function defaultSuggestionsForCards(
  cards?: Array<{ cardType: string; data: Record<string, unknown> }>,
  hasCartItems = false,
): string[] {
  if (!cards || cards.length === 0) return [];
  const last = cards[cards.length - 1];
  if (!last) return [];
  if (last.cardType === 'restaurants') {
    const rests = (last.data.restaurants as Array<{ name?: string }>) ?? [];
    const chips: string[] = [];
    if (rests[0]?.name) chips.push(`Show menu for ${rests[0].name}`);
    chips.push('Spicy under ₹300');
    if (hasCartItems) chips.push('Preview my order');
    return chips;
  }
  if (last.cardType === 'menu') {
    return hasCartItems
      ? ['Preview my order', 'Show top restaurants']
      : ['Spicy under ₹250', 'Show top restaurants'];
  }
  if (last.cardType === 'cart') {
    return ['Preview my order', 'Show top restaurants'];
  }
  if (last.cardType === 'order') {
    return ['Track my order', 'Show top restaurants'];
  }
  return [];
}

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
  const [thinkingText, setThinkingText] = useState<string>('');
  const [launching, setLaunching] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);
  const [activeMenuRestId, setActiveMenuRestId] = useState<string | null>(null);
  const [loadingMenuRestId, setLoadingMenuRestId] = useState<string | null>(null);
  const [expandedTraceMsgIds, setExpandedTraceMsgIds] = useState<Record<string, boolean>>({});
  const [openPolicyTooltipId, setOpenPolicyTooltipId] = useState<string | null>(null);

  // Preference state for landing top bar before session exists
  const [prefCity, setPrefCity] = useState('Bengaluru');
  const [prefDiet, setPrefDiet] = useState<Diet>('veg');

  // Drawers, modals & walkthrough toggles (MCP Trace collapsed by default!)
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);
  const [mcpDrawerTab, setMcpDrawerTab] = useState<'trace' | 'setup'>('trace');
  const [profileOpen, setProfileOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);
  const [walkthroughStep, setWalkthroughStep] = useState(0);

  const bottomRef = useRef<HTMLDivElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);

  // Restore saved session silently on reload
  useEffect(() => {
    if (!token || user) return;
    let cancelled = false;
    void (async () => {
      try {
        const [u, c, orders] = await Promise.all([
          fetchProfile(token),
          fetchCart(token),
          fetchOrders(token),
        ]);
        if (cancelled) return;
        setPrefCity(u.city);
        setPrefDiet(u.diet);
        setCart(c);
        if (orders[0] && orders[0].state !== 'DELIVERED' && orders[0].state !== 'CANCELLED') {
          setActiveOrder(orders[0]);
        }
        setMessages((prev) =>
          prev.length > 0
            ? prev
            : [
                {
                  id: 'welcome',
                  role: 'assistant',
                  text: `Welcome back! Your ${formatDietLabel(u.diet)}${u.allergens.length ? ` · ${u.allergens.map((a) => `No ${a}`).join(', ')}` : ''} guardrails are active for ${u.city}. What are you craving today?`,
                  options: [
                    'Show top restaurants',
                    'Spicy veg under ₹300, no peanuts',
                    'Kuch bhi',
                  ],
                },
              ],
        );
        setUser(u);
      } catch {
        if (!cancelled) {
          localStorage.removeItem('twiggy_token');
          setToken('');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  // Trigger 4-step walkthrough once on first workspace entry
  useEffect(() => {
    if (!user) return;
    if (!localStorage.getItem(WALKTHROUGH_STORAGE_KEY)) {
      setWalkthroughStep(0);
      setWalkthroughOpen(true);
    }
  }, [user]);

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
  }, [messages, thinkingText]);

  function finishWalkthrough() {
    localStorage.setItem(WALKTHROUGH_STORAGE_KEY, '1');
    setWalkthroughOpen(false);
  }

  function replayWalkthrough() {
    setWalkthroughStep(0);
    setWalkthroughOpen(true);
  }

  async function initSession(tok: string, u: UserProfile, initialPrompt?: string) {
    streamAbortRef.current?.abort();
    localStorage.setItem('twiggy_token', tok);
    setToken(tok);
    setUser(u);
    setPrefCity(u.city);
    setPrefDiet(u.diet);
    setAllTraces([]);
    setActiveConfirmationId(null);
    setActiveMenuRestId(null);
    setGenieState('IDLE');
    setCart(await fetchCart(tok));
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: `Hi ${u.is_eval ? 'there' : u.name}! Your ${formatDietLabel(u.diet)}${u.allergens.length ? ` · ${u.allergens.map((a) => `No ${a}`).join(', ')}` : ''} guardrails are active in ${u.city}. Tell me what you'd like to eat in English or Hinglish!`,
        options: [
          'Show top restaurants',
          'Spicy veg under ₹300, no peanuts',
          'Teekha bina moongphali',
        ],
      },
    ]);
    if (initialPrompt) {
      setTimeout(() => void sendMessageWithToken(tok, initialPrompt, u), 60);
    }
  }

  async function launchSandbox(presetPrompt?: string) {
    setLaunching(true);
    try {
      const { token: tok, user: u } = await mintDemoToken({
        diet: prefDiet,
        city: prefCity,
        allergens: prefDiet === 'veg' || prefDiet === 'jain' ? ['peanut'] : [],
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
        text: `Updated your guardrails to ${formatDietLabel(updated.diet)} in ${updated.city}${updated.allergens.length ? ` · blocking ${updated.allergens.join(', ')}` : ''}${updated.budget ? ` · budget ₹${updated.budget}` : ''}. Every menu and checkout re-verifies automatically.`,
        options: ['Show top restaurants'],
      },
    ]);
  }

  function stopGenerating() {
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setSending(false);
    setThinkingText('');
  }

  function performImmediateExit() {
    const prevToken = token;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    setExitConfirmOpen(false);
    setWalkthroughOpen(false);
    setMcpDrawerOpen(false);
    setProfileOpen(false);
    setMobileCartOpen(false);
    setSending(false);
    setThinkingText('');
    localStorage.removeItem('twiggy_token');
    setToken('');
    setUser(null);
    setCart(EMPTY_CART);
    setActiveOrder(null);
    setActiveConfirmationId(null);
    setActiveMenuRestId(null);
    setMessages([]);
    setAllTraces([]);
    setGenieState('IDLE');
    if (typeof window !== 'undefined') {
      window.history.replaceState(null, '', '/');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (prevToken) {
      void resetChatSession(prevToken).catch(() => {});
    }
  }

  function requestExit() {
    if (!user) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (cart.items.length > 0) {
      setExitConfirmOpen(true);
      return;
    }
    performImmediateExit();
  }

  async function handleViewRestaurantMenu(restaurantId: string, restaurantName: string) {
    if (!token || loadingMenuRestId) return;

    const userMsgId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now() + 1}`;
    setActiveMenuRestId(restaurantId);
    setLoadingMenuRestId(restaurantId);
    setThinkingText(`Loading ${restaurantName} menu · applying dietary guardrails…`);

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: 'user', text: `Show menu for ${restaurantName}` },
      { id: assistantId, role: 'assistant', traces: [], cards: [] },
    ]);

    const t0 = performance.now();
    try {
      const menu = await fetchRestaurantMenu(token, restaurantId, 10);
      const elapsed = Math.max(1, Math.round(performance.now() - t0));
      const hidden = Number(menu.hidden_by_profile ?? 0);
      const traceEntry: ToolTraceItem = {
        tool: 'get_menu',
        args: { restaurant_id: restaurantId, limit: 10 },
        ok: true,
        duration_ms: elapsed,
        route: 'direct',
        summary: `${menu.dishes.length} safe dish(es) (${hidden} filtered by policy)`,
      };
      setAllTraces((prev) => [...prev, traceEntry]);

      const hiddenPhrase =
        hidden > 0 ? ` (${hidden} unsafe dishes filtered out for your profile)` : '';
      const summaryText =
        menu.dishes.length > 0
          ? `Here's the verified menu for ${menu.restaurant.name} — ${menu.dishes.length} safe dishes ready to add${hiddenPhrase}.`
          : `No dishes at ${menu.restaurant.name} matched your active dietary and allergen filters.`;

      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                text: summaryText,
                traces: [traceEntry],
                cards: [{ cardType: 'menu', data: menu as unknown as Record<string, unknown> }],
              }
            : m,
        ),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not load menu right now.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, errorCode: 'MENU_ERROR', text: msg }
            : m,
        ),
      );
    } finally {
      setLoadingMenuRestId(null);
      setThinkingText('');
    }
  }

  async function sendMessageWithToken(
    activeToken: string,
    text: string,
    profileOverride?: UserProfile | null,
  ) {
    const trimmed = text.trim();
    if (!trimmed || !activeToken || sending) return;

    const activeProfile = profileOverride ?? user;
    const cityLabel = activeProfile?.city ?? prefCity;
    const dietLabel = activeProfile?.diet ?? prefDiet;
    const allergenList = activeProfile?.allergens ?? [];

    setInput('');
    setSending(true);
    setThinkingText('Thinking…');

    const controller = new AbortController();
    streamAbortRef.current = controller;

    const userMsg: Message = { id: `u-${Date.now()}`, role: 'user', text: trimmed };
    const assistantId = `a-${Date.now() + 1}`;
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

    const streamWordsSmoothly = (fullChunk: string) => {
      const clean = sanitizeDisplayBubble(fullChunk) ?? '';
      if (!clean) return;
      const words = clean.split(' ');
      if (words.length <= 3) {
        updateAssistant((m) => ({
          ...m,
          text: m.text ? `${m.text} ${clean}` : clean,
        }));
        return;
      }
      let idx = 0;
      const stepSize = Math.max(2, Math.ceil(words.length / 8));
      const tick = () => {
        if (controller.signal.aborted) return;
        const slice = words.slice(idx, idx + stepSize).join(' ');
        idx += stepSize;
        updateAssistant((m) => ({
          ...m,
          text: m.text ? `${m.text} ${slice}` : slice,
        }));
        if (idx < words.length) {
          setTimeout(tick, 24);
        }
      };
      tick();
    };

    try {
      await streamChat(
        activeToken,
        trimmed,
        (ev: ChatEvent) => {
          if (ev.type === 'status') {
            setThinkingText('Understanding your request…');
          } else if (ev.type === 'tool_start' && ev.tool) {
            setThinkingText(
              describeToolThinking(ev.tool, cityLabel, dietLabel, allergenList),
            );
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
              if (idx >= 0 && traces[idx]?.tool === ev.tool) {
                traces[idx] = { ...traces[idx], ...finished };
              }
              return { ...m, traces };
            });
            setAllTraces((prev) => {
              const next = [...prev];
              const idx = next.length - 1;
              if (idx >= 0 && next[idx]?.tool === ev.tool) {
                next[idx] = { ...next[idx], ...finished };
              }
              return next;
            });
          } else if (ev.type === 'card' && ev.cardType && ev.data) {
            updateAssistant((m) => ({
              ...m,
              cards: [...(m.cards ?? []), { cardType: ev.cardType!, data: ev.data! }],
            }));
            if (ev.cardType === 'menu') {
              const restId = (ev.data.restaurant as { id?: string } | undefined)?.id;
              if (restId) setActiveMenuRestId(restId);
            } else if (ev.cardType === 'cart' && ev.data.cart) {
              setCart(ev.data.cart as CartView);
            } else if (ev.cardType === 'preview' && ev.data.confirmation_id) {
              setActiveConfirmationId(String(ev.data.confirmation_id));
            } else if (ev.cardType === 'order' && ev.data.order) {
              setActiveOrder(ev.data.order as OrderRecord);
              setActiveConfirmationId(null);
              void fetchCart(activeToken).then(setCart);
            }
          } else if (ev.type === 'question' && ev.text) {
            setThinkingText('');
            updateAssistant((m) => ({
              ...m,
              text: sanitizeDisplayBubble(ev.text),
              options: ev.options ?? [],
            }));
          } else if (ev.type === 'delta' && ev.text) {
            setThinkingText('');
            streamWordsSmoothly(ev.text);
          } else if (ev.type === 'state' && ev.state) {
            setGenieState(ev.state);
          } else if (ev.type === 'done' && ev.route) {
            updateAssistant((m) => ({ ...m, route: ev.route }));
            setAllTraces((prev) => {
              if (prev.length === 0) return prev;
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && !last.route) next[next.length - 1] = { ...last, route: ev.route };
              return next;
            });
          } else if (ev.type === 'error') {
            setThinkingText('');
            updateAssistant((m) => ({
              ...m,
              errorCode: ev.error?.code,
              text: ev.error?.message ?? 'Request failed.',
            }));
          }
        },
        controller.signal,
      );
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        updateAssistant((m) => ({
          ...m,
          text: m.text || 'Connection interrupted. Please try again.',
        }));
      }
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setSending(false);
      setThinkingText('');
    }
  }

  async function sendMessage(text: string) {
    await sendMessageWithToken(token, text);
  }

  async function handleQuickAdd(dishId: string, dishName?: string, replaceCart = false) {
    if (!token) return;
    const t0 = performance.now();
    const res = await addCartItem(token, dishId, 1, replaceCart);
    const elapsed = Math.max(1, Math.round(performance.now() - t0));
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
              : (res.alternatives ?? []).slice(0, 3).map((a) => `Add ${a.name}`),
        },
      ]);
      setAllTraces((prev) => [
        ...prev,
        {
          tool: 'add_to_cart',
          args: { dish_id: dishId, quantity: 1 },
          ok: false,
          duration_ms: elapsed,
          route: 'direct',
          summary: `${res.code}: ${res.message}`,
        },
      ]);
      return;
    }
    setCart(res.cart);
    setActiveConfirmationId(null);
    setGenieState('CART');
    setAllTraces((prev) => [
      ...prev,
      {
        tool: 'add_to_cart',
        args: { dish_id: dishId, dish_name: dishName, quantity: 1 },
        ok: true,
        duration_ms: elapsed,
        route: 'direct',
        summary: `cart: ${res.cart.item_count} item(s), ₹${res.cart.subtotal}`,
      },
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

  function getDishCartQty(dishId: string): number {
    return cart.items.find((item) => item.dish_id === dishId)?.quantity ?? 0;
  }

  const deliveryFee = cart.items.length === 0 ? 0 : cart.subtotal >= 500 ? 0 : 40;
  const taxes = Math.round(cart.subtotal * 0.05);
  const estTotal = cart.subtotal + deliveryFee + taxes;
  const budgetCap = user?.budget ?? 500;
  const budgetPct = Math.min(100, Math.round((estTotal / Math.max(budgetCap, 1)) * 100));
  const overBudget = estTotal > budgetCap && cart.items.length > 0;
  const highValue = estTotal > 2000;
  const lastTraceMs =
    allTraces.length > 0 ? allTraces[allTraces.length - 1]?.duration_ms : undefined;
  const policyFilterLabel = user
    ? [
        formatDietLabel(user.diet),
        ...user.allergens.map((a) => `${a.charAt(0).toUpperCase()}${a.slice(1)}-Free`),
      ].join(' · ')
    : formatDietLabel(prefDiet);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-left">
            <button
              type="button"
              className="wordmark"
              onClick={requestExit}
              title={user ? 'Return to Twiggy // Genie home' : 'Twiggy // Genie'}
            >
              <span className="brand-tg">TG</span>
              <span>
                Twiggy <span className="wordmark-sep">//</span> Genie
              </span>
            </button>

            <div className="guardrail-controls" data-tour="guardrails">
              <div className="city-pill-wrap">
                <span className="pin-dot" aria-hidden="true" />
                <select
                  className="tb-select"
                  aria-label="Delivery city"
                  value={prefCity}
                  onChange={(e) => void handleTopbarCity(e.target.value)}
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="tb-diet-strip" role="group" aria-label="Dietary preference">
                {DIETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`tb-diet-btn ${prefDiet === d ? 'active' : ''}`}
                    onClick={() => void handleTopbarDiet(d)}
                  >
                    {formatDietLabel(d)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="topbar-right">
            {user ? (
              <>
                <button
                  type="button"
                  className="tb-btn ghost hide-xs"
                  onClick={replayWalkthrough}
                >
                  ? Walkthrough
                </button>

                <button
                  type="button"
                  className="mcp-trace-pill"
                  data-tour="mcp-trace"
                  onClick={() => {
                    setMcpDrawerTab('trace');
                    setMcpDrawerOpen(true);
                  }}
                >
                  <span className="trace-live-dot" />
                  <span className="num">
                    MCP Trace ({allTraces.length})
                    {lastTraceMs !== undefined ? ` · ${lastTraceMs}ms` : ''}
                  </span>
                </button>

                {user.is_eval ? (
                  <div className="session-badge guest">
                    <span className="hide-sm">Guest Sandbox · 24h</span>
                    <button
                      type="button"
                      className="session-upgrade-btn"
                      onClick={() => setAuthOpen(true)}
                    >
                      Sign In
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="session-badge signed-in"
                    onClick={() => setProfileOpen(true)}
                  >
                    <span className="signed-dot" />
                    <span>Signed In · {user.name || 'Account'}</span>
                  </button>
                )}

                <button
                  type="button"
                  className="tb-btn exit-btn"
                  onClick={requestExit}
                >
                  Exit
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="tb-btn ghost"
                  onClick={() => {
                    setMcpDrawerTab('setup');
                    setMcpDrawerOpen(true);
                  }}
                >
                  MCP Setup
                </button>
                <button
                  type="button"
                  className="tb-btn signin-outline"
                  onClick={() => setAuthOpen(true)}
                >
                  Sign In
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {!user ? (
        <Landing
          city={prefCity}
          onLaunchSandbox={(preset) => void launchSandbox(preset)}
          onOpenAuth={() => setAuthOpen(true)}
          onCopyMcpConfig={() => void copyMcpQuick()}
          launching={launching}
          copiedMcp={copiedMcp}
        />
      ) : (
        <div className="workspace">
          {/* Main Consumer Streaming Chat & Scannable Quick-Commerce Cards */}
          <main className="chat-main" data-tour="chat">
            <div className="guardrail-strip">
              <div className="guardrail-strip-left">
                <span className="guardrail-active-pill">✓ Guardrails Active</span>
                <span className="guardrail-summary">
                  <DietMark type={user.diet} label />
                  <span className="sep">·</span>
                  <span>{user.city}</span>
                  {user.allergens.length > 0 && (
                    <>
                      <span className="sep">·</span>
                      <span className="allergen-safe-txt">
                        {user.allergens.map((a) => `No ${a}`).join(', ')}
                      </span>
                    </>
                  )}
                  {user.budget && (
                    <>
                      <span className="sep">·</span>
                      <span className="num">Budget ₹{user.budget}</span>
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                className="edit-guardrails-btn"
                onClick={() => setProfileOpen(true)}
              >
                Edit Guardrails
              </button>
            </div>

            {activeOrder && (
              <div className="live-order-bar">
                <div className="live-order-head">
                  <span>
                    Live Order · <strong>{activeOrder.restaurant_name ?? 'Kitchen'}</strong> ·{' '}
                    <strong className="num">₹{activeOrder.total_payable}</strong>
                  </span>
                  <span className={`order-pill ${activeOrder.state.toLowerCase()}`}>
                    {activeOrder.state.replaceAll('_', ' ')}
                  </span>
                </div>
                <OrderStepper state={activeOrder.state} />
              </div>
            )}

            <section className="chat-feed">
              {messages.map((m, mIdx) => {
                const isLastAssistant =
                  m.role === 'assistant' && mIdx === messages.length - 1;
                const isCurrentlyThinking =
                  isLastAssistant &&
                  (sending || Boolean(loadingMenuRestId)) &&
                  !m.text &&
                  (!m.cards || m.cards.length === 0);
                const traceExpanded = Boolean(expandedTraceMsgIds[m.id]);
                const totalTraceMs = (m.traces ?? []).reduce(
                  (acc, t) => acc + (t.duration_ms ?? 0),
                  0,
                );
                const chipList =
                  m.options && m.options.length > 0
                    ? m.options
                    : isLastAssistant && !sending && !loadingMenuRestId
                      ? defaultSuggestionsForCards(m.cards, cart.items.length > 0)
                      : [];

                return (
                  <article key={m.id} className={`chat-msg ${m.role}`}>
                    {/* ChatGPT-style Expandable Tool Execution Accordion */}
                    {m.role === 'assistant' && m.traces && m.traces.length > 0 && (
                      <div className="tool-accordion">
                        <button
                          type="button"
                          className="tool-accordion-trigger"
                          onClick={() =>
                            setExpandedTraceMsgIds((prev) => ({
                              ...prev,
                              [m.id]: !prev[m.id],
                            }))
                          }
                        >
                          <span
                            className={`tool-acc-dot ${m.traces.some((t) => t.ok === false) ? 'err' : m.traces.every((t) => t.ok !== undefined) ? 'ok' : 'run'}`}
                          />
                          <span className="num">
                            {m.traces.every((t) => t.ok !== undefined)
                              ? `Ran ${m.traces.length} MCP tool${m.traces.length > 1 ? 's' : ''}`
                              : `Running ${m.traces[m.traces.length - 1]?.tool ?? 'tool'}…`}{' '}
                            · {m.traces.map((t) => t.tool).join(', ')}
                            {totalTraceMs > 0 ? ` · ${totalTraceMs}ms` : ''}
                          </span>
                          <span className="tool-acc-chev">{traceExpanded ? '▴' : '▾'}</span>
                        </button>

                        {traceExpanded && (
                          <div className="tool-accordion-panel">
                            {m.traces.map((t, ti) => (
                              <div key={ti} className="tool-acc-row">
                                <div>
                                  <code>{t.tool}</code>
                                  {t.summary && (
                                    <span className="tool-acc-sum"> — {t.summary}</span>
                                  )}
                                </div>
                                {t.duration_ms !== undefined && (
                                  <span className="tool-acc-ms num">{t.duration_ms}ms</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Shimmering Live Thinking Indicator */}
                    {isCurrentlyThinking && thinkingText && (
                      <div className="thinking-pill" role="status" aria-live="polite">
                        <span className="thinking-pulse" />
                        <span className="thinking-shimmer">{thinkingText}</span>
                      </div>
                    )}

                    {m.text && (
                      <div className={`msg-bubble ${m.errorCode ? 'danger-box' : ''}`}>
                        {m.errorCode && (
                          <span className="err-badge">{m.errorCode.replaceAll('_', ' ')}</span>
                        )}
                        <p>{m.text}</p>
                      </div>
                    )}

                    {m.cards?.map((c, idx) => (
                      <div key={idx} className="structured-card-wrap">
                        {c.cardType === 'restaurants' && (
                          <div className="rest-section">
                            {((c.data.restaurants as Array<Record<string, unknown>>) ?? [])
                              .length === 0 ? (
                              <div className="empty-result-card">
                                No open restaurants matched those filters right now. Try relaxing
                                your price or delivery time.
                              </div>
                            ) : (
                              <div className="rest-cards-grid">
                                {((c.data.restaurants as Array<Record<string, unknown>>) ?? []).map(
                                  (r) => {
                                    const restId = String(r.id);
                                    const restName = String(r.name);
                                    const hiddenCount = Number(r.hidden_by_profile ?? 0);
                                    const isViewing = activeMenuRestId === restId;
                                    const isLoadingThis = loadingMenuRestId === restId;
                                    const tooltipKey = `${m.id}-${restId}`;

                                    return (
                                      <div
                                        key={restId}
                                        className={`rest-card ${isViewing ? 'active' : ''}`}
                                      >
                                        <div className="rest-card-top">
                                          <div className="rest-head-row">
                                            <h3 className="rest-name">{restName}</h3>
                                            <span className="rating-pill num">
                                              ★ {String(r.rating)}
                                            </span>
                                          </div>
                                          <div className="rest-cuisine">{String(r.cuisine)}</div>
                                          <div className="rest-meta-row num">
                                            <span>⚡ {String(r.eta_minutes)} mins</span>
                                            <span>•</span>
                                            <span>From ₹{String(r.min_price)}</span>
                                          </div>

                                          {hiddenCount > 0 ? (
                                            <div className="policy-filter-wrap">
                                              <button
                                                type="button"
                                                className="policy-filter-badge"
                                                title={`Twiggy's deterministic Policy Engine hid ${hiddenCount} dishes at ${restName} that conflicted with your ${policyFilterLabel} guardrails before showing results.`}
                                                onClick={() =>
                                                  setOpenPolicyTooltipId((prev) =>
                                                    prev === tooltipKey ? null : tooltipKey,
                                                  )
                                                }
                                              >
                                                <span>🛡</span>
                                                <span>
                                                  {hiddenCount} dishes filtered for{' '}
                                                  {policyFilterLabel}
                                                </span>
                                              </button>
                                              {openPolicyTooltipId === tooltipKey && (
                                                <div className="policy-tooltip">
                                                  {hiddenCount} unsafe dishes were excluded in code
                                                  below the LLM to enforce your{' '}
                                                  <strong>{policyFilterLabel}</strong> profile.
                                                </div>
                                              )}
                                            </div>
                                          ) : (
                                            <div className="policy-filter-badge clean">
                                              <span>✓</span>
                                              <span>100% {policyFilterLabel} menu</span>
                                            </div>
                                          )}
                                        </div>

                                        <button
                                          type="button"
                                          className={`view-menu-btn ${isViewing ? 'viewing' : ''}`}
                                          disabled={Boolean(loadingMenuRestId)}
                                          onClick={() =>
                                            void handleViewRestaurantMenu(restId, restName)
                                          }
                                        >
                                          {isLoadingThis
                                            ? 'Loading Menu…'
                                            : isViewing
                                              ? 'Viewing Menu ✓'
                                              : 'View Menu →'}
                                        </button>
                                      </div>
                                    );
                                  },
                                )}
                              </div>
                            )}
                          </div>
                        )}

                        {c.cardType === 'menu' && (
                          <div className="menu-card">
                            <div className="menu-card-head">
                              <div>
                                <div className="menu-title-row">
                                  <h3>
                                    {String(
                                      (c.data.restaurant as { name?: string })?.name ??
                                        'Restaurant Menu',
                                    )}
                                  </h3>
                                  <span className="safety-pill sm">
                                    ✓ {policyFilterLabel} Verified
                                  </span>
                                </div>
                                <div className="menu-sub num">
                                  {String(
                                    (c.data.restaurant as { cuisine?: string })?.cuisine ??
                                      'Freshly prepared',
                                  )}
                                  {(c.data.restaurant as { eta_minutes?: number })?.eta_minutes
                                    ? ` · ${String((c.data.restaurant as { eta_minutes?: number }).eta_minutes)} mins delivery`
                                    : ''}
                                </div>
                              </div>
                              {Number(c.data.hidden_by_profile ?? 0) > 0 && (
                                <span
                                  className="filtered-count-pill num"
                                  title="Unsafe dishes filtered server-side by Policy Engine"
                                >
                                  {Number(c.data.hidden_by_profile)} filtered by policy
                                </span>
                              )}
                            </div>

                            <div className="dish-list">
                              {((c.data.dishes as Array<Record<string, unknown>>) ?? []).map(
                                (d) => {
                                  const dishId = String(d.id);
                                  const dishName = String(d.name);
                                  const qty = getDishCartQty(dishId);
                                  const spice = formatSpiceLabel(Number(d.spice_level ?? 1));

                                  return (
                                    <div key={dishId} className="dish-row">
                                      <div className="dish-info">
                                        <div className="dish-title-line">
                                          <DietMark
                                            type={String(d.veg_type)}
                                            jain={Boolean(d.jain_friendly)}
                                          />
                                          <h4 className="dish-name">{dishName}</h4>
                                          <span className={`spice-pill ${spice.cls}`}>
                                            {spice.text}
                                          </span>
                                        </div>
                                        <div className="dish-meta num">
                                          <span className="dish-price">₹{String(d.price)}</span>
                                          <span>•</span>
                                          <span>{String(d.prep_minutes)} mins prep</span>
                                        </div>
                                      </div>

                                      <div className="dish-action">
                                        {qty === 0 ? (
                                          <button
                                            type="button"
                                            className="blinkit-add-btn"
                                            onClick={() => void handleQuickAdd(dishId, dishName)}
                                          >
                                            ADD <span className="plus-sign">+</span>
                                          </button>
                                        ) : (
                                          <div className="blinkit-stepper">
                                            <button
                                              type="button"
                                              aria-label={`Decrease ${dishName}`}
                                              onClick={() => void handleQty(dishId, qty - 1)}
                                            >
                                              −
                                            </button>
                                            <span className="num">{qty}</span>
                                            <button
                                              type="button"
                                              disabled={qty >= 10}
                                              aria-label={`Increase ${dishName}`}
                                              onClick={() => void handleQty(dishId, qty + 1)}
                                            >
                                              +
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                },
                              )}
                            </div>
                          </div>
                        )}

                        {c.cardType === 'preview' && (
                          <div
                            className={`preview-gate-card ${Boolean(c.data.requires_high_value_ack) ? 'amber' : ''}`}
                          >
                            <div className="pg-head">
                              <div>
                                <span className="pg-eyebrow">
                                  {Boolean(c.data.requires_high_value_ack)
                                    ? 'HIGH-VALUE ORDER (> ₹2,000) · DOUBLE CONFIRMATION'
                                    : 'ORDER PREVIEW · READY TO PLACE'}
                                </span>
                                <h4>Confirm Your Delivery Order</h4>
                              </div>
                              <code className="cnf-chip">
                                {String(c.data.confirmation_id ?? '').slice(0, 12)}…
                              </code>
                            </div>
                            <div className="pg-breakdown num">
                              <div>
                                <span>Item Subtotal</span>
                                <span>₹{String(c.data.subtotal)}</span>
                              </div>
                              <div>
                                <span>Delivery Partner Fee</span>
                                <span>
                                  {Number(c.data.delivery_fee) === 0
                                    ? 'FREE'
                                    : `₹${String(c.data.delivery_fee)}`}
                                </span>
                              </div>
                              <div>
                                <span>GST &amp; Taxes</span>
                                <span>₹{String(c.data.taxes)}</span>
                              </div>
                              <div className="pg-total">
                                <span>Total Payable</span>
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
                                className="btn-primary"
                                onClick={() => void sendMessage('yes')}
                              >
                                {genieState === 'HIGH_VALUE_ACK'
                                  ? 'Confirm High-Value Order & Place'
                                  : `Yes, Place Order · ₹${String(c.data.total_payable)}`}
                              </button>
                              <button
                                type="button"
                                className="btn-secondary"
                                onClick={() => void sendMessage('cancel')}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {c.cardType === 'order' && Boolean(c.data.order) && (
                          <div className="order-receipt-card">
                            <div className="menu-card-head">
                              <div>
                                <h3>Order Confirmed 🎉</h3>
                                <div className="menu-sub num">
                                  Total Paid ₹
                                  {String(
                                    (c.data.order as Record<string, unknown>).total_payable,
                                  )}{' '}
                                  · Live status:{' '}
                                  <strong>
                                    {String((c.data.order as Record<string, unknown>).state)}
                                  </strong>
                                </div>
                              </div>
                            </div>
                            <div className="order-stepper-pad">
                              <OrderStepper
                                state={(c.data.order as OrderRecord).state ?? 'PLACED'}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    ))}

                    {chipList.length > 0 && (
                      <div className="quick-chips">
                        {chipList.map((opt) => (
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
                  </article>
                );
              })}
              <div ref={bottomRef} />
            </section>

            <form
              className="composer-bar"
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage(input);
              }}
            >
              <div className="composer-input-wrap">
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask Genie in English or Hinglish… (e.g. teekha veg bina moongphali)"
                  aria-label="Message Twiggy Genie"
                />
                {sending ? (
                  <button
                    type="button"
                    className="btn-stop"
                    onClick={stopGenerating}
                  >
                    ■ Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="btn-primary sm"
                    disabled={!input.trim()}
                  >
                    Send →
                  </button>
                )}
              </div>
              <div className="composer-foot">
                <span>Deterministic diet &amp; allergen guardrails enforced below the LLM</span>
                <span className="hide-xs">
                  State: <strong>{genieState}</strong>
                </span>
              </div>
            </form>
          </main>

          {/* Right Docked Pane: Thermal Live Cart */}
          <aside
            className={`cart-rail ${mobileCartOpen ? 'mobile-open' : ''}`}
            data-tour="cart"
          >
            <div className="cart-receipt">
              <div className="cart-head">
                <div>
                  <span className="cart-eyebrow">LIVE THERMAL CART</span>
                  <h3 className="cart-rest-name">
                    {cart.restaurant_name ?? 'Your Cart is Empty'}
                  </h3>
                </div>
                {cart.items.length > 0 && (
                  <button
                    type="button"
                    className="cart-clear-btn"
                    onClick={() => void handleClear()}
                  >
                    Clear
                  </button>
                )}
              </div>

              {(user.allergens.length > 0 || cart.exclusions.length > 0) && (
                <div className="cart-excl-bar">
                  {[...new Set([...user.allergens, ...cart.exclusions])].map((ex) => (
                    <span key={ex} className="safety-pill sm">
                      ✓ {ex.charAt(0).toUpperCase() + ex.slice(1)}-Free
                    </span>
                  ))}
                  {activeConfirmationId && (
                    <span className="cnf-chip">{activeConfirmationId.slice(0, 10)}…</span>
                  )}
                </div>
              )}

              {cart.items.length === 0 ? (
                <div className="cart-empty">
                  <div className="cart-empty-icon">🛍</div>
                  <p>
                    Tap <strong>View Menu</strong> on any restaurant card or ask Genie to build a
                    safe meal for you.
                  </p>
                </div>
              ) : (
                <>
                  <div className="cart-lines">
                    {cart.items.map((item) => (
                      <div key={item.dish_id} className="cart-line-row">
                        <div className="cart-line-info">
                          <strong>{item.name}</strong>
                          <span className="num">₹{item.unit_price} each</span>
                        </div>
                        <div className="blinkit-stepper sm">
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
                      <span>Item Subtotal</span>
                      <span>₹{cart.subtotal}</span>
                    </div>
                    <div>
                      <span>Delivery {cart.subtotal >= 500 ? '(Free ≥ ₹500)' : ''}</span>
                      <span className={deliveryFee === 0 ? 'free-txt' : ''}>
                        {deliveryFee === 0 ? 'FREE' : `₹${deliveryFee}`}
                      </span>
                    </div>
                    <div>
                      <span>GST &amp; Charges (5%)</span>
                      <span>₹{taxes}</span>
                    </div>
                    <div className="grand">
                      <span>To Pay</span>
                      <span>₹{estTotal}</span>
                    </div>
                  </div>

                  <div className="budget-meter">
                    <div className="budget-meter-labels num">
                      <span>
                        ₹{estTotal} / ₹{budgetCap} budget
                      </span>
                      <span className={overBudget ? 'danger-txt' : 'veg-txt'}>
                        {overBudget ? `₹${estTotal - budgetCap} over` : `${budgetPct}% used`}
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
                      Order exceeds ₹2,000 — double confirmation will be requested.
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn-primary full"
                    disabled={sending}
                    onClick={() => {
                      setMobileCartOpen(false);
                      void sendMessage('preview my order');
                    }}
                  >
                    Preview Order &amp; Confirm · ₹{estTotal}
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
                {cart.item_count} item{cart.item_count === 1 ? '' : 's'}
                {activeOrder ? ` · ${activeOrder.state}` : ''}
              </span>
              <span className="num">
                ₹{estTotal} · {mobileCartOpen ? 'Hide Cart ▾' : 'View Cart ▴'}
              </span>
            </button>
          </div>
        </div>
      )}

      <McpDrawer
        open={mcpDrawerOpen}
        initialTab={mcpDrawerTab}
        traces={allTraces}
        token={token}
        sessionMode={!user ? 'none' : user.is_eval ? 'guest' : 'user'}
        onClearTraces={() => setAllTraces([])}
        onClose={() => setMcpDrawerOpen(false)}
      />

      <ProfileDrawer
        open={profileOpen}
        user={user}
        onSave={handleSaveProfile}
        onClose={() => setProfileOpen(false)}
      />

      <AuthModal
        open={authOpen}
        onSuccess={(tok, u) => void initSession(tok, u)}
        onContinueGuest={() => void launchSandbox()}
        launchingGuest={launching}
        isAlreadyGuest={Boolean(user?.is_eval)}
        onClose={() => setAuthOpen(false)}
      />

      <ExitConfirmModal
        open={exitConfirmOpen}
        itemCount={cart.item_count}
        subtotal={cart.subtotal}
        onCancel={() => setExitConfirmOpen(false)}
        onConfirmExit={performImmediateExit}
      />

      <WalkthroughOverlay
        open={walkthroughOpen}
        stepIndex={walkthroughStep}
        onStepChange={setWalkthroughStep}
        onClose={finishWalkthrough}
      />
    </div>
  );
}
