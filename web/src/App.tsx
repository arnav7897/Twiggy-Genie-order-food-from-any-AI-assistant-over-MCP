import { useCallback, useEffect, useRef, useState } from 'react';
import {
  API_BASE,
  addCartItem,
  cancelOrderApi,
  clearCartApi,
  fetchCart,
  fetchOrders,
  fetchProfile,
  fetchRestaurantMenu,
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
import { OrdersPage } from './components/OrdersPage';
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

type AppView = 'landing' | 'genie' | 'orders';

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

function parseRoute(pathname: string): {
  view: AppView;
  orderId: string | null;
  modal: 'none' | 'login' | 'signup' | 'profile' | 'mcp-setup';
} {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/orders') return { view: 'orders', orderId: null, modal: 'none' };
  const orderMatch = /^\/orders\/([^/]+)$/.exec(clean);
  if (orderMatch?.[1]) {
    return { view: 'orders', orderId: decodeURIComponent(orderMatch[1]), modal: 'none' };
  }
  if (clean === '/genie' || clean === '/chat') return { view: 'genie', orderId: null, modal: 'none' };
  if (clean === '/login') return { view: 'landing', orderId: null, modal: 'login' };
  if (clean === '/signup') return { view: 'landing', orderId: null, modal: 'signup' };
  if (clean === '/profile') return { view: 'genie', orderId: null, modal: 'profile' };
  if (clean === '/mcp-setup') return { view: 'landing', orderId: null, modal: 'mcp-setup' };
  return { view: 'landing', orderId: null, modal: 'none' };
}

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

function formatOrderState(state: string): string {
  return state
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

function sanitizeDisplayBubble(raw?: string): string | undefined {
  if (!raw) return raw;
  return raw
    .replace(/\s*\([RD]\d{3,4}\)/g, '')
    .replace(/\b[RD]\d{3,4}\b[:,]?\s*/g, '')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function describeToolThinking(tool: string, city: string, diet: Diet, allergens: string[]): string {
  const guardLabel = [formatDietLabel(diet), ...allergens.map((a) => `no ${a}`)].join(', ');
  switch (tool) {
    case 'search_restaurants':
      return `Searching ${city} restaurants (${guardLabel})...`;
    case 'get_menu':
      return `Loading menu (${guardLabel})...`;
    case 'add_to_cart':
      return 'Checking ingredients and updating cart...';
    case 'preview_order':
      return 'Re-checking guardrails and building preview...';
    case 'place_order':
      return 'Placing order...';
    case 'track_order':
      return 'Checking order status...';
    case 'cancel_order':
      return 'Cancelling order...';
    default:
      return `Running ${tool}...`;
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
    if (rests.length === 0) {
      return ['Show top restaurants', 'Spicy under ₹500'];
    }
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
  const [activeMenuRestId, setActiveMenuRestId] = useState<string | null>(null);
  const [loadingMenuRestId, setLoadingMenuRestId] = useState<string | null>(null);
  const [expandedTraceMsgIds, setExpandedTraceMsgIds] = useState<Record<string, boolean>>({});
  const [openPolicyTooltipId, setOpenPolicyTooltipId] = useState<string | null>(null);
  const [cancellingInline, setCancellingInline] = useState(false);

  // URL-synced view state
  const [view, setView] = useState<AppView>(() => parseRoute(window.location.pathname).view);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(
    () => parseRoute(window.location.pathname).orderId,
  );

  // Preference state for landing top bar before session exists
  const [prefCity, setPrefCity] = useState('Bengaluru');
  const [prefDiet, setPrefDiet] = useState<Diet>('veg');

  // Drawers, modals & walkthrough toggles (MCP Trace collapsed by default)
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(
    () => parseRoute(window.location.pathname).modal === 'mcp-setup',
  );
  const [mcpDrawerTab, setMcpDrawerTab] = useState<'trace' | 'setup'>('setup');
  const [profileOpen, setProfileOpen] = useState(
    () => parseRoute(window.location.pathname).modal === 'profile',
  );
  const [authOpen, setAuthOpen] = useState(() => {
    const m = parseRoute(window.location.pathname).modal;
    return m === 'login' || m === 'signup';
  });
  const [authMode, setAuthMode] = useState<'login' | 'signup'>(() =>
    parseRoute(window.location.pathname).modal === 'signup' ? 'signup' : 'login',
  );
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);
  const [walkthroughStep, setWalkthroughStep] = useState(0);

  const bottomRef = useRef<HTMLDivElement>(null);
  const streamAbortRef = useRef<AbortController | null>(null);

  const navigate = useCallback((path: string, replace = false) => {
    if (typeof window === 'undefined') return;
    if (replace) {
      window.history.replaceState(null, '', path);
    } else if (window.location.pathname !== path) {
      window.history.pushState(null, '', path);
    }
    const parsed = parseRoute(path);
    setView(parsed.view);
    setSelectedOrderId(parsed.orderId);
    if (parsed.modal === 'login' || parsed.modal === 'signup') {
      setAuthMode(parsed.modal);
      setAuthOpen(true);
    } else if (parsed.modal === 'profile') {
      setProfileOpen(true);
    } else if (parsed.modal === 'mcp-setup') {
      setMcpDrawerTab('setup');
      setMcpDrawerOpen(true);
    }
  }, []);

  useEffect(() => {
    function onPopState() {
      const parsed = parseRoute(window.location.pathname);
      setView(parsed.view);
      setSelectedOrderId(parsed.orderId);
      setAuthOpen(parsed.modal === 'login' || parsed.modal === 'signup');
      if (parsed.modal === 'login' || parsed.modal === 'signup') setAuthMode(parsed.modal);
      setProfileOpen(parsed.modal === 'profile');
      if (parsed.modal === 'mcp-setup') {
        setMcpDrawerTab('setup');
        setMcpDrawerOpen(true);
      }
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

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
                  text: `Active guardrails: ${formatDietLabel(u.diet)}${u.allergens.length ? `, no ${u.allergens.join(', ')}` : ''} in ${u.city}. Ask for restaurants or dishes in English or Hinglish.`,
                  options: [
                    'Show top restaurants',
                    'Spicy veg under ₹300, no peanuts',
                    'Kuch bhi',
                  ],
                },
              ],
        );
        setUser(u);
        if (window.location.pathname === '/') {
          navigate('/genie', true);
        }
      } catch {
        if (!cancelled) {
          localStorage.removeItem('twiggy_token');
          setToken('');
          navigate('/', true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, user, navigate]);

  // Trigger 4-step walkthrough once on first workspace entry
  useEffect(() => {
    if (!user || view !== 'genie') return;
    if (!localStorage.getItem(WALKTHROUGH_STORAGE_KEY)) {
      setWalkthroughStep(0);
      setWalkthroughOpen(true);
    }
  }, [user, view]);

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
    if (view === 'genie') {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, thinkingText, view]);

  function finishWalkthrough() {
    localStorage.setItem(WALKTHROUGH_STORAGE_KEY, '1');
    setWalkthroughOpen(false);
  }

  function replayWalkthrough() {
    if (view !== 'genie') navigate('/genie');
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
    const [c, orders] = await Promise.all([fetchCart(tok), fetchOrders(tok)]);
    setCart(c);
    if (orders[0] && orders[0].state !== 'DELIVERED' && orders[0].state !== 'CANCELLED') {
      setActiveOrder(orders[0]);
    } else {
      setActiveOrder(null);
    }
    setMessages([
      {
        id: 'welcome',
        role: 'assistant',
        text: `Active guardrails: ${formatDietLabel(u.diet)}${u.allergens.length ? `, no ${u.allergens.join(', ')}` : ''} in ${u.city}. Ask for restaurants or dishes in English or Hinglish.`,
        options: [
          'Show top restaurants',
          'Spicy veg under ₹300, no peanuts',
          'Teekha bina moongphali',
        ],
      },
    ]);
    navigate('/genie');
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

  async function handleInlineBudget(raw: string) {
    if (!token || !user) return;
    const nextBudget = raw === '' ? null : Number(raw);
    const updated = await updateProfileApi(token, { budget: nextBudget });
    setUser(updated);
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
        text: `Guardrails updated: ${formatDietLabel(updated.diet)}, ${updated.city}${updated.allergens.length ? `, no ${updated.allergens.join(', ')}` : ''}${updated.budget ? `, budget ₹${updated.budget}` : ''}.`,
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
    setAuthOpen(false);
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
    navigate('/', true);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (prevToken) {
      void resetChatSession(prevToken).catch(() => {});
    }
  }

  function requestExit() {
    if (!user) {
      navigate('/', true);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (cart.items.length > 0) {
      setExitConfirmOpen(true);
      return;
    }
    performImmediateExit();
  }

  async function handleCancelActiveOrder(orderId: string) {
    if (!token || cancellingInline) return;
    setCancellingInline(true);
    try {
      const updated = await cancelOrderApi(token, orderId);
      setActiveOrder(updated);
      setMessages((prev) => [
        ...prev,
        {
          id: `cancel-${Date.now()}`,
          role: 'assistant',
          text: 'Order cancelled.',
          cards: [{ cardType: 'order', data: { order: updated } }],
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `cancel-err-${Date.now()}`,
          role: 'assistant',
          errorCode: 'CANCEL_FAILED',
          text: err instanceof Error ? err.message : 'Order could not be cancelled.',
        },
      ]);
    } finally {
      setCancellingInline(false);
    }
  }

  async function handleViewRestaurantMenu(restaurantId: string, restaurantName: string) {
    if (!token || loadingMenuRestId) return;

    const userMsgId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now() + 1}`;
    setActiveMenuRestId(restaurantId);
    setLoadingMenuRestId(restaurantId);
    setThinkingText(`Loading ${restaurantName} menu...`);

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
        summary: `${menu.dishes.length} dish(es), ${hidden} hidden`,
      };
      setAllTraces((prev) => [...prev, traceEntry]);

      const hiddenPhrase = hidden > 0 ? ` (${hidden} filtered by policy)` : '';
      const summaryText =
        menu.dishes.length > 0
          ? `${menu.restaurant.name}: ${menu.dishes.length} dishes shown${hiddenPhrase}.`
          : `No dishes at ${menu.restaurant.name} match your active filters.`;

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
      const msg = err instanceof Error ? err.message : 'Menu could not be loaded. Try again.';
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, errorCode: 'MENU_ERROR', text: msg } : m,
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
    setThinkingText('Thinking...');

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
          setTimeout(tick, 20);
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
            setThinkingText('Parsing request...');
          } else if (ev.type === 'tool_start' && ev.tool) {
            setThinkingText(describeToolThinking(ev.tool, cityLabel, dietLabel, allergenList));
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
              text: ev.error?.message ?? 'Request failed. Try again.',
            }));
          }
        },
        controller.signal,
        activeMenuRestId,
      );
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        updateAssistant((m) => ({
          ...m,
          text: m.text || 'Connection interrupted. Try sending your message again.',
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
        ...user.allergens.map((a) => `${a.charAt(0).toUpperCase()}${a.slice(1)}-free`),
      ].join(', ')
    : formatDietLabel(prefDiet);

  const showWorkspace = Boolean(user) && view !== 'landing';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-left">
            <button
              type="button"
              className="wordmark"
              onClick={requestExit}
              title={user ? 'Return to landing page' : 'Twiggy // Genie'}
            >
              <span className="brand-tg" aria-hidden="true">
                T
              </span>
              <span>
                Twiggy <span className="wordmark-sep">//</span> Genie
              </span>
            </button>

            <div className="guardrail-controls" data-tour="guardrails">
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
                <nav className="top-nav" aria-label="Workspace navigation">
                  <button
                    type="button"
                    className={`tb-nav-link ${view === 'genie' ? 'active' : ''}`}
                    onClick={() => navigate('/genie')}
                  >
                    Genie
                  </button>
                  <button
                    type="button"
                    className={`tb-nav-link ${view === 'orders' ? 'active' : ''}`}
                    onClick={() => navigate('/orders')}
                  >
                    Orders
                  </button>
                </nav>

                <button
                  type="button"
                  className="tb-btn ghost hide-xs"
                  onClick={replayWalkthrough}
                >
                  ? Tour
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
                  <code className="num">
                    MCP Trace ({allTraces.length})
                    {lastTraceMs !== undefined ? ` · ${lastTraceMs}ms` : ''}
                  </code>
                </button>

                {user.is_eval ? (
                  <span className="session-meta hide-sm">
                    Guest sandbox
                    <button
                      type="button"
                      className="inline-link"
                      onClick={() => {
                        setAuthMode('login');
                        setAuthOpen(true);
                      }}
                    >
                      Sign in
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="tb-btn ghost hide-sm"
                    onClick={() => setProfileOpen(true)}
                  >
                    {user.email ?? user.name}
                  </button>
                )}

                <button type="button" className="tb-btn exit-btn" onClick={requestExit}>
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
                  className="tb-btn signin-link"
                  onClick={() => {
                    setAuthMode('login');
                    setAuthOpen(true);
                  }}
                >
                  Sign in
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {!showWorkspace ? (
        <Landing
          city={prefCity}
          onLaunchSandbox={(preset) => void launchSandbox(preset)}
          onOpenAuth={() => {
            setAuthMode('login');
            setAuthOpen(true);
          }}
          onOpenMcpSetup={() => {
            setMcpDrawerTab('setup');
            setMcpDrawerOpen(true);
          }}
          launching={launching}
        />
      ) : view === 'orders' ? (
        <OrdersPage
          token={token}
          selectedOrderId={selectedOrderId}
          onSelectOrder={(id) => navigate(id ? `/orders/${encodeURIComponent(id)}` : '/orders')}
          onOrderUpdated={(updated) => {
            if (activeOrder?.id === updated.id) setActiveOrder(updated);
          }}
          onBackToGenie={() => navigate('/genie')}
        />
      ) : (
        <div className="workspace">
          <main className="chat-main" data-tour="chat">
            <div className="guardrail-strip">
              <div className="guardrail-strip-left">
                <DietMark type={user!.diet} label />
                <span className="sep">·</span>
                <span>{user!.city}</span>
                {user!.allergens.length > 0 && (
                  <>
                    <span className="sep">·</span>
                    <span className="allergen-safe-txt">
                      No {user!.allergens.join(', ')}
                    </span>
                  </>
                )}
                <span className="sep">·</span>
                <label className="inline-budget-wrap">
                  <span>Budget</span>
                  <select
                    className="tb-select num"
                    aria-label="Order budget"
                    value={user!.budget ? String(user!.budget) : ''}
                    onChange={(e) => void handleInlineBudget(e.target.value)}
                  >
                    <option value="">Any</option>
                    <option value="300">₹300</option>
                    <option value="500">₹500</option>
                    <option value="1000">₹1,000</option>
                    <option value="2000">₹2,000</option>
                    <option value="5000">₹5,000</option>
                    <option value="10000">₹10,000</option>
                    {user!.budget &&
                      ![300, 500, 1000, 2000, 5000, 10000].includes(user!.budget) && (
                        <option value={String(user!.budget)}>₹{user!.budget}</option>
                      )}
                  </select>
                </label>
              </div>
              <button
                type="button"
                className="edit-guardrails-btn"
                onClick={() => setProfileOpen(true)}
              >
                Edit profile
              </button>
            </div>

            {activeOrder && (
              <div className="live-order-bar">
                <div className="live-order-head">
                  <span>
                    <strong>{activeOrder.restaurant_name ?? 'Order'}</strong>
                    {' · '}
                    <span className="num">₹{activeOrder.total_payable}</span>
                  </span>
                  <div className="live-order-actions">
                    <span className={`order-pill ${activeOrder.state.toLowerCase()}`}>
                      {formatOrderState(activeOrder.state)}
                    </span>
                    <button
                      type="button"
                      className="text-action-btn"
                      onClick={() => navigate(`/orders/${encodeURIComponent(activeOrder.id)}`)}
                    >
                      Track
                    </button>
                    {(activeOrder.state === 'PLACED' || activeOrder.state === 'ACCEPTED') && (
                      <button
                        type="button"
                        className="text-action-btn danger"
                        disabled={cancellingInline}
                        onClick={() => void handleCancelActiveOrder(activeOrder.id)}
                      >
                        {cancellingInline ? 'Cancelling...' : 'Cancel'}
                      </button>
                    )}
                  </div>
                </div>
                <OrderStepper state={activeOrder.state} />
              </div>
            )}

            <section className="chat-feed">
              {messages.map((m, mIdx) => {
                const isLastAssistant = m.role === 'assistant' && mIdx === messages.length - 1;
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
                          <span className="num">
                            {m.traces.every((t) => t.ok !== undefined)
                              ? `${m.traces.length} tool call${m.traces.length > 1 ? 's' : ''}`
                              : `Running ${m.traces[m.traces.length - 1]?.tool ?? 'tool'}`}
                            {totalTraceMs > 0 ? ` · ${totalTraceMs}ms` : ''}
                          </span>
                          <span className="tool-acc-chev">{traceExpanded ? 'Hide' : 'Details'}</span>
                        </button>

                        {traceExpanded && (
                          <div className="tool-accordion-panel">
                            {m.traces.map((t, ti) => (
                              <div key={ti} className="tool-acc-row">
                                <div>
                                  <code className="mono-id">{t.tool}</code>
                                  {t.summary && (
                                    <span className="tool-acc-sum"> · {t.summary}</span>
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

                    {isCurrentlyThinking && thinkingText && (
                      <div className="thinking-row" role="status" aria-live="polite">
                        {thinkingText}
                      </div>
                    )}

                    {m.text && (
                      <div className={`msg-bubble ${m.errorCode ? 'danger-box' : ''}`}>
                        {m.errorCode && (
                          <span className="exception-badge danger">
                            {m.errorCode.replaceAll('_', ' ')}
                          </span>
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
                                No open restaurants matched those filters. Try widening the price
                                or ETA.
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
                                            <span className="rating-text num">
                                              {String(r.rating)}
                                            </span>
                                          </div>
                                          <div className="rest-cuisine">{String(r.cuisine)}</div>
                                          <div className="rest-meta-row num">
                                            <span>{String(r.eta_minutes)} mins</span>
                                            <span>·</span>
                                            <span>From ₹{String(r.min_price)}</span>
                                          </div>

                                          {hiddenCount > 0 && (
                                            <div className="policy-filter-wrap">
                                              <button
                                                type="button"
                                                className="policy-filter-link"
                                                title={`${hiddenCount} dishes hidden for ${policyFilterLabel}`}
                                                onClick={() =>
                                                  setOpenPolicyTooltipId((prev) =>
                                                    prev === tooltipKey ? null : tooltipKey,
                                                  )
                                                }
                                              >
                                                {hiddenCount} dishes filtered ({policyFilterLabel})
                                              </button>
                                              {openPolicyTooltipId === tooltipKey && (
                                                <div className="policy-tooltip">
                                                  Filtered below the LLM to match your{' '}
                                                  {policyFilterLabel} profile.
                                                </div>
                                              )}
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
                                            ? 'Loading...'
                                            : isViewing
                                              ? 'Viewing menu'
                                              : 'View menu'}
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
                                <h3>
                                  {String(
                                    (c.data.restaurant as { name?: string })?.name ?? 'Menu',
                                  )}
                                </h3>
                                <div className="menu-sub num">
                                  {String(
                                    (c.data.restaurant as { cuisine?: string })?.cuisine ?? '',
                                  )}
                                  {(c.data.restaurant as { eta_minutes?: number })?.eta_minutes
                                    ? ` · ${String((c.data.restaurant as { eta_minutes?: number }).eta_minutes)} mins`
                                    : ''}
                                  {Number(c.data.hidden_by_profile ?? 0) > 0
                                    ? ` · ${Number(c.data.hidden_by_profile)} filtered`
                                    : ''}
                                </div>
                              </div>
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
                                          <span className={`spice-label ${spice.cls}`}>
                                            {spice.text}
                                          </span>
                                        </div>
                                        <div className="dish-meta num">
                                          <span className="dish-price">₹{String(d.price)}</span>
                                          <span>·</span>
                                          <span>{String(d.prep_minutes)} min prep</span>
                                        </div>
                                      </div>

                                      <div className="dish-action">
                                        {qty === 0 ? (
                                          <button
                                            type="button"
                                            className="blinkit-add-btn"
                                            onClick={() => void handleQuickAdd(dishId, dishName)}
                                          >
                                            Add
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
                                <h4>
                                  {Boolean(c.data.requires_high_value_ack)
                                    ? 'High-value order confirmation'
                                    : 'Order preview'}
                                </h4>
                                <span className="pg-meta">
                                  <code className="mono-id">
                                    {String(c.data.confirmation_id ?? '').slice(0, 12)}
                                  </code>
                                  {' · 5 min TTL'}
                                </span>
                              </div>
                              {Boolean(c.data.requires_high_value_ack) && (
                                <span className="exception-badge amber">Over ₹2,000</span>
                              )}
                            </div>
                            <div className="pg-breakdown num">
                              <div>
                                <span>Subtotal</span>
                                <span>₹{String(c.data.subtotal)}</span>
                              </div>
                              <div>
                                <span>Delivery fee</span>
                                <span>
                                  {Number(c.data.delivery_fee) === 0
                                    ? 'Free'
                                    : `₹${String(c.data.delivery_fee)}`}
                                </span>
                              </div>
                              <div>
                                <span>GST</span>
                                <span>₹{String(c.data.taxes)}</span>
                              </div>
                              <div className="pg-total">
                                <span>Total payable</span>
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
                                className="btn-primary sm"
                                onClick={() => void sendMessage('yes')}
                              >
                                {genieState === 'HIGH_VALUE_ACK'
                                  ? 'Confirm and place order'
                                  : 'Yes, place order'}
                              </button>
                              <button
                                type="button"
                                className="btn-secondary sm"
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
                                <h3>
                                  {String((c.data.order as Record<string, unknown>).state) ===
                                  'CANCELLED'
                                    ? 'Order cancelled'
                                    : 'Order placed'}
                                </h3>
                                <div className="menu-sub num">
                                  <code className="mono-id">
                                    {String((c.data.order as Record<string, unknown>).id).slice(
                                      0,
                                      12,
                                    )}
                                  </code>
                                  {' · '}₹
                                  {String((c.data.order as Record<string, unknown>).total_payable)}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="btn-secondary sm"
                                onClick={() =>
                                  navigate(
                                    `/orders/${encodeURIComponent(String((c.data.order as Record<string, unknown>).id))}`,
                                  )
                                }
                              >
                                Track order
                              </button>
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
                  placeholder="Order in English or Hinglish"
                  aria-label="Message Twiggy Genie"
                />
                {sending ? (
                  <button type="button" className="btn-stop" onClick={stopGenerating}>
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    className={cart.items.length > 0 ? 'btn-secondary sm' : 'btn-primary sm'}
                    disabled={!input.trim()}
                  >
                    Send
                  </button>
                )}
              </div>
            </form>
          </main>

          <aside
            className={`cart-rail ${mobileCartOpen ? 'mobile-open' : ''}`}
            data-tour="cart"
          >
            <div className="cart-receipt">
              <div className="cart-head">
                <div>
                  <h3 className="cart-rest-name">
                    {cart.restaurant_name ?? 'Cart'}
                  </h3>
                  {activeConfirmationId && (
                    <code className="mono-id">{activeConfirmationId.slice(0, 12)}</code>
                  )}
                </div>
                {cart.items.length > 0 && (
                  <button
                    type="button"
                    className="text-action-btn danger"
                    onClick={() => void handleClear()}
                  >
                    Clear
                  </button>
                )}
              </div>

              {cart.exclusions.length > 0 && (
                <div className="cart-excl-bar">
                  {cart.exclusions.map((ex) => (
                    <span key={ex} className="exception-badge veg">
                      No {ex}
                    </span>
                  ))}
                </div>
              )}

              {cart.items.length === 0 ? (
                <div className="cart-empty">
                  <p>Select View menu on a restaurant to add items.</p>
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
                      <span>Subtotal</span>
                      <span>₹{cart.subtotal}</span>
                    </div>
                    <div>
                      <span>Delivery {cart.subtotal >= 500 ? '(free at ₹500)' : ''}</span>
                      <span className={deliveryFee === 0 ? 'free-txt' : ''}>
                        {deliveryFee === 0 ? 'Free' : `₹${deliveryFee}`}
                      </span>
                    </div>
                    <div>
                      <span>GST (5%)</span>
                      <span>₹{taxes}</span>
                    </div>
                    <div className="grand">
                      <span>Total</span>
                      <span>₹{estTotal}</span>
                    </div>
                  </div>

                  <div className="budget-meter">
                    <div className="budget-meter-labels num">
                      <span>
                        ₹{estTotal} of ₹{budgetCap} budget
                      </span>
                      <span className={overBudget ? 'danger-txt' : 'meta-muted'}>
                        {overBudget ? `₹${estTotal - budgetCap} over` : `${budgetPct}%`}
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
                      Orders over ₹2,000 require a second confirmation.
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
                    Preview order
                  </button>
                </>
              )}
            </div>
          </aside>

          <div className="mobile-cart-bar">
            <button
              type="button"
              className="mobile-cart-trigger"
              onClick={() => setMobileCartOpen((v) => !v)}
            >
              <span>
                {cart.item_count} item{cart.item_count === 1 ? '' : 's'}
              </span>
              <span className="num">
                ₹{estTotal} · {mobileCartOpen ? 'Hide' : 'Cart'}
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
        onClose={() => {
          setMcpDrawerOpen(false);
          if (window.location.pathname === '/mcp-setup') navigate(user ? '/genie' : '/', true);
        }}
      />

      <ProfileDrawer
        open={profileOpen}
        user={user}
        onSave={handleSaveProfile}
        onClose={() => {
          setProfileOpen(false);
          if (window.location.pathname === '/profile') navigate('/genie', true);
        }}
      />

      <AuthModal
        open={authOpen}
        initialMode={authMode}
        onSuccess={(tok, u) => void initSession(tok, u)}
        onContinueGuest={() => void launchSandbox()}
        launchingGuest={launching}
        isAlreadyGuest={Boolean(user?.is_eval)}
        onClose={() => {
          setAuthOpen(false);
          if (window.location.pathname === '/login' || window.location.pathname === '/signup') {
            navigate(user ? '/genie' : '/', true);
          }
        }}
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
