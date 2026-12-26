import { z } from 'zod';
import { type UserProfile } from '../domain/auth.js';
import { decideRoute } from './handoff.js';
import { type LlmClient } from './llm.js';
import { type GenieMcpClient, type McpToolOutcome } from './mcp-client.js';
import { routeFastPath } from './router.js';
import {
  appendTurn,
  clearPendingConfirmation,
  type GenieSession,
  type GenieState,
} from './state.js';
import { buildTimeWeatherSuggestion, isOpenPrompt } from './suggestions.js';
import { tagHints, type Hint } from './tagger/hinglish.js';

export type GenieEvent =
  | { type: 'status'; phase: string }
  | { type: 'tool_start'; tool: string; args: Record<string, unknown> }
  | { type: 'tool_end'; tool: string; ok: boolean; duration_ms: number; summary: string }
  | { type: 'card'; cardType: 'restaurants' | 'menu' | 'cart' | 'preview' | 'order'; data: unknown }
  | { type: 'question'; text: string; options: string[] }
  | { type: 'delta'; text: string }
  | { type: 'state'; state: GenieState }
  | { type: 'done'; route: 'router' | 'planner' | 'loop' | 'fallback'; tool_calls: number };

export interface GenieTurnDeps {
  user: UserProfile;
  session: GenieSession;
  mcp: GenieMcpClient;
  llm: LlmClient;
  setCartQuantity?: (dishId: string, quantity: number) => Promise<Record<string, unknown>>;
  removeCartItem?: (dishId: string) => Promise<Record<string, unknown>>;
  emit: (event: GenieEvent) => void;
}

const MAX_LOOP_STEPS = 4;

// place_order is intentionally NEVER in the planner or bounded loop (R2 / Figure 3).
export const LOOP_ALLOWED_TOOLS = new Set([
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'track_order',
  'cancel_order',
]);

const ParseOutputSchema = z.object({
  intent: z.string().min(1),
  confidence: z.number().min(0).max(1),
  actions: z.array(z.record(z.unknown())).default([]),
  question: z.string().optional(),
  options: z.array(z.string()).max(3).optional(),
});

const LoopStepSchema = z.object({
  done: z.boolean().optional(),
  tool: z.string().optional(),
  args: z.record(z.unknown()).optional(),
  reply: z.string().optional(),
  question: z.string().optional(),
  options: z.array(z.string()).max(3).optional(),
});

const GENERIC_SEARCH_TOKENS = new Set([
  'top',
  'best',
  'good',
  'popular',
  'safe',
  'open',
  'nearby',
  'all',
  'show',
  'find',
  'order',
  'get',
  'me',
  'some',
  'something',
  'anything',
  'restaurants',
  'restaurant',
  'places',
  'place',
  'spots',
  'spot',
  'food',
  'foods',
  'options',
  'dishes',
  'dish',
  'meals',
  'meal',
  'veg',
  'vegetarian',
  'nonveg',
  'non-veg',
  'jain',
  'egg',
  'eggetarian',
  'spicy',
  'teekha',
  'mild',
  'cheap',
  'fast',
  'quick',
  'under',
]);

export function sanitizeSearchQuery(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const kept = raw
    .trim()
    .split(/\s+/)
    .filter((tok) => {
      const clean = tok.toLowerCase().replace(/[^a-z0-9-]/g, '');
      return clean.length > 0 && !GENERIC_SEARCH_TOKENS.has(clean) && !/^\d+$/.test(clean);
    });
  return kept.length > 0 ? kept.join(' ') : undefined;
}

function extractExclusionsFromHints(hints: Hint[]): string[] {
  return hints.filter((h) => h.kind === 'exclude').map((h) => h.value);
}

function summarizeOutcome(tool: string, outcome: McpToolOutcome): string {
  if (outcome.isError) {
    const err = outcome.data.error as { code?: string; message?: string } | undefined;
    return `${err?.code ?? 'ERROR'}: ${err?.message ?? 'failed'}`;
  }
  if (tool === 'search_restaurants') {
    const list = (outcome.data.restaurants as Array<{ name?: string }>) ?? [];
    const names = list
      .slice(0, 3)
      .map((r) => r.name)
      .filter(Boolean)
      .join(', ');
    return names ? `${list.length} restaurant(s) found (${names})` : `${list.length} restaurant(s) found`;
  }
  if (tool === 'get_menu') {
    const list = (outcome.data.dishes as Array<{ name?: string }>) ?? [];
    const hidden = Number(outcome.data.hidden_by_profile ?? 0);
    return `${list.length} safe dish(es) (${hidden} hidden)`;
  }
  if (tool === 'add_to_cart' || tool === 'view_cart') {
    const cart = outcome.data.cart as { item_count?: number; subtotal?: number } | undefined;
    return `cart: ${cart?.item_count ?? 0} item(s), ₹${cart?.subtotal ?? 0}`;
  }
  if (tool === 'preview_order') {
    return `preview ₹${String(outcome.data.total_payable ?? 0)}`;
  }
  if (tool === 'place_order' || tool === 'track_order' || tool === 'cancel_order') {
    const order = outcome.data.order as { state?: string; id?: string } | undefined;
    return `order ${order?.state ?? 'ok'}`;
  }
  return 'ok';
}

function buildCompactContext(user: UserProfile, session: GenieSession, hints: Hint[]): string {
  const recent = session.history.slice(-6).map((t) => `${t.role}: ${t.text}`);
  return JSON.stringify({
    profile: { diet: user.diet, allergens: user.allergens, city: user.city, budget: user.budget },
    state: session.state,
    lastRestaurants: session.lastRestaurants.slice(0, 5),
    lastDishes: session.lastDishes.slice(0, 8),
    lastRestaurantIds: session.lastRestaurantIds.slice(0, 5),
    lastDishIds: session.lastDishIds.slice(0, 8),
    lastRestaurantId: session.lastRestaurantId,
    lastDishId: session.lastDishId,
    hasPendingConfirmation: Boolean(session.pendingConfirmationId),
    lastOrderId: session.lastOrderId,
    hints,
    recent,
  });
}

const RESET_SEARCH_REGEX =
  /^(?:show\s+)?(?:me\s+)?(?:the\s+)?(?:top|all|open|best|other|more)?\s*(?:open\s+)?(?:restaurants?|restraunts?|places?|spots?|options?)(?:\s+in\s+[a-z]+)?$|^what(?:'s|s|\s+is)\s+open(?:\s+now)?$|^show\s+everything$|^clear\s+filters?$/i;

const PARSE_SYSTEM_PROMPT = `You parse food-ordering messages for Twiggy Genie.
Respond with JSON ONLY:
{"intent":"search|add_item|set_quantity|remove_item|track|preview|swap|clarify","confidence":0.0-1.0,"actions":[{...}],"question":"optional single warm natural question if confidence<0.8","options":["opt1","opt2"]}
Rules:
- Never rewrite user text. Use "hints" alongside the raw message.
- Do NOT carry over an old "query" or "cuisine" from recent history when the user asks a general question like "show top restaurants", "what's open", or changes topic.
- ONLY reference dishes from context.lastDishes when suggesting options. NEVER invent dish names from a restaurant's name (e.g. a restaurant called "Biryani Hub" might serve salads/bowls, "Sweet Point" might serve seafood).
- If context.lastDishes is empty and the user asks for dish suggestions from a restaurant, route to loop (intent="clarify", confidence=0.85, actions=[{},{}]) so the loop calls get_menu first.
- Resolve Hinglish numerals ("do"=2, "char"=4, "teen"=3, "ek"=1) strictly from context. If ambiguous, set confidence < 0.8 and ask one short question with 2-3 options.
- Action keys:
  - search: {city?, cuisine?, query?, max_price?, max_eta_minutes?, exclude?: string[]} (set query ONLY to a specific dish/cuisine noun mentioned in the CURRENT message like "biryani" or "dosa"; omit query for generic requests)
  - add_item: {dish_id?, quantity?, replace_cart?, exclude?: string[]}
  - set_quantity: {dish_id?, quantity}
  - remove_item: {dish_id?}
  - track: {order_id?}
  - preview: {budget?}
- Never output place_order.`;

const LOOP_SYSTEM_PROMPT = `You are Twiggy Genie, a warm, helpful food-ordering assistant (bounded tool loop, max 4 steps).
Allowed tools:
- search_restaurants: {city?, cuisine?, query?, max_price?, max_eta_minutes?, exclude?}
- get_menu: {restaurant_id, query?, max_price?, max_spice?, veg?}
- add_to_cart: {dish_id, quantity?, replace_cart?, exclude?}
- view_cart: {}
- preview_order: {}
- track_order: {order_id}
- cancel_order: {order_id}
NEVER call place_order. NEVER invent dish names—ONLY suggest dishes that appear in lastDishes or get_menu output. If the user asks which dish is best/protein-rich/spicy and lastDishes is empty, call get_menu (WITHOUT query filter) first so you can see the real menu!
Respond with JSON ONLY:
- To call a tool: {"tool":"<name>","args":{...}}
- To ask one clarifying question: {"done":true,"question":"warm natural question","options":["real dish 1","real dish 2"]}
- To finish: {"done":true,"reply":"warm, friendly reply like a real person <= 45 words using restaurant/dish NAMES only (never raw IDs like R031 or D0001)"}`;

const NARRATOR_SYSTEM_PROMPT =
  'Summarize the result in 1 short friendly sentence (<= 45 words). Mirror the user language/script (English or Hinglish roman). Use restaurant and dish NAMES only—NEVER mention internal IDs like R001, R031, or D0001. Do not list every item—cards are shown separately.';

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function runGenieTurn(userText: string, deps: GenieTurnDeps): Promise<void> {
  const { user, session, mcp, llm, emit } = deps;
  const emittedRestaurantCardKeys = new Set<string>();
  const emittedMenuCardKeys = new Set<string>();
  let toolCalls = 0;

  emit({ type: 'status', phase: 'routing' });
  appendTurn(session, { role: 'user', text: userText });

  const normalizeExcludeArg = (args: Record<string, unknown>) => {
    if (args.exclude === undefined || args.exclude === null) {
      delete args.exclude;
      return;
    }
    if (typeof args.exclude === 'string') {
      const cleaned = args.exclude.trim();
      if (cleaned) {
        args.exclude = cleaned.split(',').map((s) => s.trim()).filter(Boolean);
      } else {
        delete args.exclude;
      }
      return;
    }
    if (Array.isArray(args.exclude)) {
      const filtered = args.exclude
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((s) => s.trim());
      if (filtered.length > 0) {
        args.exclude = filtered;
      } else {
        delete args.exclude;
      }
    } else {
      delete args.exclude;
    }
  };

  const explainEmptySearch = async (city: string, query?: string): Promise<string> => {
    // First check if ANY restaurant in the city is actually open right now
    const openCheck = await mcp.callTool('search_restaurants', { city, limit: 1 });
    const hasOpenInCity =
      !openCheck.isError && ((openCheck.data.restaurants as unknown[]) ?? []).length > 0;

    if (hasOpenInCity) {
      if (query) {
        return `I couldn't find ${query} at open places in ${city} right now. Want to see other open spots nearby or try a higher budget?`;
      }
      return `Nothing matched all those filters in ${city} right now. Try bumping your budget or loosening the filters.`;
    }

    const closedCheck = await mcp.callTool('search_restaurants', {
      city,
      include_closed: true,
      limit: 1,
    });
    if (closedCheck.isError) {
      return `I couldn't find open restaurants in ${city} right now.`;
    }
    const closedList = (closedCheck.data.restaurants as Array<{ open_hours?: string }>) ?? [];
    if (closedList.length === 0) {
      return `We don't have open restaurants listed in ${city} right now.`;
    }
    const rawHours = closedList[0]?.open_hours ?? '10:00-23:00';
    const [openAt = '10:00', closeAt = '23:00'] = rawHours.split('-');
    return `All kitchens in ${city} are closed right now (usually open ${openAt} to ${closeAt} IST).`;
  };

  const buildNaturalSearchReply = async (
    rests: Array<{ name?: string; cuisine?: string }>,
    city: string,
  ): Promise<string> => {
    const names = rests
      .slice(0, 4)
      .map((r) => r.name)
      .filter(Boolean);
    const listText =
      names.length <= 1
        ? names[0] ?? 'a spot'
        : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const fallback = `Found ${rests.length} open spot${rests.length === 1 ? '' : 's'} in ${city}: ${listText}. Want me to pull up any menu?`;
    try {
      return await llm.narrate(
        NARRATOR_SYSTEM_PROMPT,
        JSON.stringify({
          userText,
          tool: 'search_restaurants',
          summary: `${rests.length} open restaurants in ${city}: ${names.join(', ')}`,
        }),
        { maxTokens: 60, temperature: 0.4 },
      );
    } catch {
      return fallback;
    }
  };

  const callTool = async (tool: string, args: Record<string, unknown> = {}): Promise<McpToolOutcome> => {
    const t0 = Date.now();
    toolCalls++;
    emit({ type: 'tool_start', tool, args });
    const outcome = await mcp.callTool(tool, args);
    const summary = summarizeOutcome(tool, outcome);
    emit({ type: 'tool_end', tool, ok: !outcome.isError, duration_ms: Date.now() - t0, summary });
    return outcome;
  };

  const setState = (next: GenieState) => {
    session.state = next;
    emit({ type: 'state', state: next });
  };

  const finishText = (text: string, route: 'router' | 'planner' | 'loop' | 'fallback') => {
    emit({ type: 'delta', text });
    appendTurn(session, { role: 'assistant', text });
    emit({ type: 'done', route, tool_calls: toolCalls });
  };

  const askOneQuestion = (
    text: string,
    options: string[],
    route: 'router' | 'planner' | 'loop' | 'fallback',
  ) => {
    emit({ type: 'question', text, options: options.slice(0, 3) });
    appendTurn(session, { role: 'assistant', text });
    emit({ type: 'done', route, tool_calls: toolCalls });
  };

  const renderToolCard = (tool: string, outcome: McpToolOutcome) => {
    if (outcome.isError) return;
    if (tool === 'search_restaurants') {
      const rests = (outcome.data.restaurants as Array<{ id: string; name?: string }>) ?? [];
      session.lastRestaurantIds = rests.map((r) => r.id);
      session.lastRestaurants = rests.map((r) => ({ id: r.id, name: String(r.name ?? r.id) }));
      if (rests[0]) session.lastRestaurantId = rests[0].id;
      const cardKey = rests.length === 0 ? 'empty' : rests.map((r) => r.id).join(',');
      if (emittedRestaurantCardKeys.has(cardKey)) return;
      emittedRestaurantCardKeys.add(cardKey);
      emit({ type: 'card', cardType: 'restaurants', data: outcome.data });
      if (session.state === 'IDLE') setState('SEARCHING');
    } else if (tool === 'get_menu') {
      const dishes = (outcome.data.dishes as Array<{ id: string; name?: string; price?: number; veg_type?: string }>) ?? [];
      const rest = outcome.data.restaurant as { id?: string } | undefined;
      if (rest?.id) session.lastRestaurantId = rest.id;
      if (dishes.length > 0) {
        session.lastDishIds = dishes.map((d) => d.id);
        session.lastDishes = dishes.slice(0, 8).map((d) => ({
          id: d.id,
          name: String(d.name ?? d.id),
          price: d.price,
          veg_type: d.veg_type,
        }));
        if (dishes[0]) session.lastDishId = dishes[0].id;
      }
      // Never emit empty or duplicate menu cards inside a single turn
      if (dishes.length === 0) return;
      const menuKey = `${rest?.id ?? 'unknown'}:${dishes.map((d) => d.id).join(',')}`;
      if (emittedMenuCardKeys.has(menuKey)) return;
      emittedMenuCardKeys.add(menuKey);
      emit({ type: 'card', cardType: 'menu', data: outcome.data });
      if (session.state === 'IDLE') setState('SEARCHING');
    } else if (tool === 'add_to_cart' || tool === 'view_cart') {
      const cart = outcome.data.cart as { restaurant_id?: string | null; items?: Array<{ dish_id: string }> } | undefined;
      if (cart?.restaurant_id) session.lastRestaurantId = cart.restaurant_id;
      const lastItem = cart?.items?.[cart.items.length - 1];
      if (lastItem) session.lastDishId = lastItem.dish_id;
      emit({ type: 'card', cardType: 'cart', data: outcome.data });
      if ((cart?.items?.length ?? 0) > 0) setState('CART');
    } else if (tool === 'preview_order') {
      session.pendingConfirmationId = String(outcome.data.confirmation_id ?? '');
      session.pendingTotalPayable = Number(outcome.data.total_payable ?? 0);
      session.requiresHighValueAck = Boolean(outcome.data.requires_high_value_ack);
      emit({ type: 'card', cardType: 'preview', data: outcome.data });
      setState('PREVIEW');
    } else if (tool === 'place_order' || tool === 'track_order' || tool === 'cancel_order') {
      const order = outcome.data.order as { id?: string; state?: string } | undefined;
      if (order?.id) session.lastOrderId = order.id;
      emit({ type: 'card', cardType: 'order', data: outcome.data });
      if (tool === 'place_order') {
        clearPendingConfirmation(session);
        setState('PLACED');
      } else if (tool === 'track_order') {
        setState('TRACKING');
      }
    }
  };

  // 1. Router fast path (exact whole-message matches, 0 LLM calls)
  const fast = routeFastPath(userText);
  if (fast) {
    if (fast.kind === 'affirm' && (session.state === 'PREVIEW' || session.state === 'HIGH_VALUE_ACK')) {
      const cnfId = session.pendingConfirmationId;
      if (!cnfId) {
        finishText('No active preview to confirm. Let me preview your cart first.', 'router');
        return;
      }

      if (session.state === 'PREVIEW' && session.requiresHighValueAck) {
        setState('HIGH_VALUE_ACK');
        askOneQuestion(
          `Your order total is ₹${session.pendingTotalPayable} (above ₹2,000). Please confirm a second time to place this order.`,
          ['Yes, place order', 'Cancel'],
          'router',
        );
        return;
      }

      const placed = await callTool('place_order', {
        confirmation_id: cnfId,
        acknowledge_high_value: session.state === 'HIGH_VALUE_ACK',
      });
      if (placed.isError) {
        const err = placed.data.error as { message?: string; hint?: string } | undefined;
        finishText(`${err?.message ?? 'Could not place order.'} ${err?.hint ?? ''}`.trim(), 'router');
        return;
      }
      renderToolCard('place_order', placed);
      finishText('Order placed! Tracking updates are live.', 'router');
      return;
    }

    if ((fast.kind === 'deny' || fast.kind === 'cancel') && (session.state === 'PREVIEW' || session.state === 'HIGH_VALUE_ACK')) {
      clearPendingConfirmation(session);
      setState('CART');
      finishText('Order not placed. Your cart is still saved—edit anytime.', 'router');
      return;
    }

    if (fast.kind === 'cancel' && session.lastOrderId) {
      const cancelled = await callTool('cancel_order', { order_id: session.lastOrderId });
      if (cancelled.isError) {
        const err = cancelled.data.error as { message?: string } | undefined;
        finishText(err?.message ?? 'Order could not be cancelled.', 'router');
        return;
      }
      renderToolCard('cancel_order', cancelled);
      finishText('Your order has been cancelled.', 'router');
      return;
    }

    if (fast.kind === 'track' && session.lastOrderId) {
      const tracked = await callTool('track_order', { order_id: session.lastOrderId });
      if (!tracked.isError) {
        renderToolCard('track_order', tracked);
        const order = tracked.data.order as { state?: string } | undefined;
        finishText(`Order status: ${order?.state ?? 'updated'}.`, 'router');
        return;
      }
    }

    if (fast.kind === 'set_qty' && session.lastDishId && deps.setCartQuantity) {
      try {
        const updatedCart = await deps.setCartQuantity(session.lastDishId, fast.quantity);
        emit({ type: 'card', cardType: 'cart', data: { cart: updatedCart } });
        clearPendingConfirmation(session);
        setState('CART');
        finishText(`Updated quantity to ${fast.quantity}.`, 'router');
        return;
      } catch (err) {
        finishText(err instanceof Error ? err.message : 'Could not update quantity.', 'router');
        return;
      }
    }
  }

  // 1a. Direct preview-order fast path (issues cnf_* immediately without LLM calling view_cart)
  if (/^(?:preview(?:\s+my)?\s+order|preview|checkout)$/i.test(userText.trim())) {
    const outcome = await callTool('preview_order', {});
    renderToolCard('preview_order', outcome);
    if (outcome.isError) {
      const err = outcome.data.error as { message?: string; hint?: string } | undefined;
      finishText(`${err?.message ?? 'Could not preview your order.'} ${err?.hint ?? ''}`.trim(), 'router');
      return;
    }
    const total = Number(outcome.data.total_payable ?? 0);
    if (outcome.data.requires_high_value_ack) {
      finishText(
        `Your order total is ₹${total} (above ₹2,000). Review the preview and confirm twice to place it.`,
        'router',
      );
      return;
    }
    finishText(`Order preview ready (₹${total} total). Confirm whenever you'd like to place it.`, 'router');
    return;
  }

  // 1a. Generic browse / reset-search fast path (never carries over old dish/cuisine filters from history)
  if (RESET_SEARCH_REGEX.test(userText.trim())) {
    const outcome = await callTool('search_restaurants', { city: user.city, limit: 5 });
    renderToolCard('search_restaurants', outcome);
    const rests =
      (outcome.data.restaurants as Array<{ name?: string; cuisine?: string }>) ?? [];
    if (outcome.isError) {
      const err = outcome.data.error as { message?: string } | undefined;
      finishText(err?.message ?? 'Could not load restaurants right now.', 'planner');
      return;
    }
    if (rests.length === 0) {
      finishText(await explainEmptySearch(user.city), 'planner');
      return;
    }
    finishText(await buildNaturalSearchReply(rests, user.city), 'planner');
    return;
  }

  // 1a. Direct menu request fast path (handles R031 IDs as well as recently shown restaurant names)
  const menuIdMatch = /\bmenu\b.*\b(R\d{3})\b|\b(R\d{3})\b.*\bmenu\b/i.exec(userText);
  let directRestId = (menuIdMatch?.[1] ?? menuIdMatch?.[2])?.toUpperCase();
  if (!directRestId && /\bmenu\b/i.test(userText) && session.lastRestaurants.length > 0) {
    const lower = userText.toLowerCase();
    const matched = session.lastRestaurants.find((r) => lower.includes(r.name.toLowerCase()));
    if (matched) directRestId = matched.id;
  }
  if (directRestId) {
    const outcome = await callTool('get_menu', { restaurant_id: directRestId, limit: 8 });
    renderToolCard('get_menu', outcome);
    if (outcome.isError) {
      const err = outcome.data.error as { message?: string } | undefined;
      finishText(err?.message ?? 'Could not load that menu right now.', 'planner');
      return;
    }
    const rest = outcome.data.restaurant as { name?: string } | undefined;
    const dishes = (outcome.data.dishes as unknown[]) ?? [];
    const hidden = Number(outcome.data.hidden_by_profile ?? 0);
    const hiddenMsg = hidden > 0 ? ` (${hidden} filtered for your profile)` : '';
    finishText(
      `Here's the safe menu for ${rest?.name ?? 'that restaurant'} — ${dishes.length} dishes ready to add${hiddenMsg}.`,
      'planner',
    );
    return;
  }

  // 1b. Open-prompt time-of-day + weather suggestion fast path (Bonus 2, Policy Engine enforced)
  if (isOpenPrompt(userText) && session.state === 'IDLE') {
    const suggestion = await buildTimeWeatherSuggestion(user.city);
    const outcome = await callTool('search_restaurants', {
      city: user.city,
      query: suggestion.query,
      limit: 3,
    });
    renderToolCard('search_restaurants', outcome);
    const list = (outcome.data.restaurants as unknown[]) ?? [];
    if (list.length > 0) {
      finishText(
        `Since it's ${suggestion.reason}, here are top safe "${suggestion.query}" picks in ${user.city}.`,
        'planner',
      );
      return;
    }
    const fallbackOutcome = await callTool('search_restaurants', { city: user.city, limit: 3 });
    renderToolCard('search_restaurants', fallbackOutcome);
    finishText(
      `It's ${suggestion.reason}—here are the top safe spots open right now in ${user.city}.`,
      'planner',
    );
    return;
  }

  // 2. Non-destructive Hinglish hint tagger (R1: original userText untouched)
  const tagged = tagHints(userText);
  const hintExcludes = extractExclusionsFromHints(tagged.hints);
  const compactCtx = buildCompactContext(user, session, tagged.hints);

  // 3. LLM #1 Parse (intent + confidence + actions)
  let rawParse: string;
  try {
    rawParse = await llm.generateJson(
      PARSE_SYSTEM_PROMPT,
      JSON.stringify({ message: tagged.text, hints: tagged.hints, context: JSON.parse(compactCtx) }),
      { maxTokens: 150, temperature: 0 },
    );
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[genie] hint-only fallback reason="${reason}"`);
    // Fallback without LLM: filter from hints and show top 3 cards
    const searchArgs: Record<string, unknown> = { city: user.city, limit: 3 };
    if (hintExcludes.length > 0) searchArgs.exclude = hintExcludes;
    const outcome = await callTool('search_restaurants', searchArgs);
    renderToolCard('search_restaurants', outcome);
    finishText(
      'Our AI parser is temporarily busy—here are the top 3 safe restaurants matching your profile.',
      'fallback',
    );
    return;
  }

  const parsedJson = safeJsonParse(rawParse);
  const parsedCheck = ParseOutputSchema.safeParse(parsedJson);

  // Explicit clarify intent or low confidence -> ask exactly ONE question
  if (parsedCheck.success && parsedCheck.data.confidence < 0.8 && parsedCheck.data.question) {
    askOneQuestion(
      parsedCheck.data.question,
      parsedCheck.data.options ?? ['Option 1', 'Option 2'],
      'loop',
    );
    return;
  }

  // 4. Binary handoff rule (R2): planner iff valid simple + conf >= 0.8 + 1 action; else bounded loop
  const route = decideRoute(parsedJson);

  if (route === 'planner' && parsedCheck.success) {
    const { intent, actions } = parsedCheck.data;
    const action = actions[0] ?? {};
    let outcome: McpToolOutcome | null = null;
    let executedTool = '';

    if (intent === 'search') {
      executedTool = 'search_restaurants';
      const args: Record<string, unknown> = { city: user.city, limit: 5, ...action };
      const cleanedQuery = sanitizeSearchQuery(args.query);
      if (cleanedQuery) {
        args.query = cleanedQuery;
      } else {
        delete args.query;
      }
      normalizeExcludeArg(args);
      if (hintExcludes.length > 0) {
        const existing = Array.isArray(args.exclude) ? (args.exclude as string[]) : [];
        args.exclude = [...new Set([...existing, ...hintExcludes])];
      }
      outcome = await callTool(executedTool, args);
    } else if (intent === 'add_item') {
      executedTool = 'add_to_cart';
      const dishId = typeof action.dish_id === 'string' ? action.dish_id : session.lastDishId;
      if (!dishId) {
        askOneQuestion('Which dish should I add?', ['Show top restaurants', 'Show menu'], 'planner');
        return;
      }
      const args: Record<string, unknown> = {
        dish_id: dishId,
        quantity: action.quantity ?? 1,
        ...(action.replace_cart ? { replace_cart: true } : {}),
      };
      if (hintExcludes.length > 0) args.exclude = hintExcludes;
      outcome = await callTool(executedTool, args);
    } else if (intent === 'set_quantity') {
      const dishId = typeof action.dish_id === 'string' ? action.dish_id : session.lastDishId;
      const qty = Number(action.quantity ?? 1);
      if (dishId && deps.setCartQuantity) {
        const updatedCart = await deps.setCartQuantity(dishId, qty);
        emit({ type: 'card', cardType: 'cart', data: { cart: updatedCart } });
        clearPendingConfirmation(session);
        setState('CART');
        finishText(`Updated quantity to ${qty}.`, 'planner');
        return;
      }
      askOneQuestion('Which item quantity should I change?', ['View cart'], 'planner');
      return;
    } else if (intent === 'remove_item') {
      const dishId = typeof action.dish_id === 'string' ? action.dish_id : session.lastDishId;
      if (dishId && deps.removeCartItem) {
        const updatedCart = await deps.removeCartItem(dishId);
        emit({ type: 'card', cardType: 'cart', data: { cart: updatedCart } });
        clearPendingConfirmation(session);
        finishText('Item removed from your cart.', 'planner');
        return;
      }
      askOneQuestion('Which item should I remove?', ['View cart'], 'planner');
      return;
    } else if (intent === 'track') {
      const orderId = typeof action.order_id === 'string' ? action.order_id : session.lastOrderId;
      if (!orderId) {
        askOneQuestion('Which order ID would you like to track?', ['Search restaurants'], 'planner');
        return;
      }
      executedTool = 'track_order';
      outcome = await callTool(executedTool, { order_id: orderId });
    }

    if (outcome) {
      renderToolCard(executedTool, outcome);
      let narration = summarizeOutcome(executedTool, outcome);
      if (outcome.isError) {
        const err = outcome.data.error as { message?: string; hint?: string } | undefined;
        narration = `${err?.message ?? narration} ${err?.hint ?? ''}`.trim();
      } else if (
        executedTool === 'search_restaurants' &&
        ((outcome.data.restaurants as unknown[]) ?? []).length === 0
      ) {
        const q = typeof action.query === 'string' ? sanitizeSearchQuery(action.query) : undefined;
        finishText(await explainEmptySearch(String(action.city ?? user.city), q), 'planner');
        return;
      } else {
        try {
          narration = await llm.narrate(
            NARRATOR_SYSTEM_PROMPT,
            JSON.stringify({ userText, tool: executedTool, summary: narration }),
            { maxTokens: 60, temperature: 0.3 },
          );
        } catch {
          // keep code-generated summary
        }
      }
      finishText(narration, 'planner');
      return;
    }
  }

  // 5. Bounded tool loop (max 4 steps, place_order strictly excluded)
  const stepLog: Array<{ tool: string; summary: string }> = [];
  let lastSuccessfulRests: Array<{ name?: string; cuisine?: string }> = [];
  let lastSearchCity = user.city;
  let lastSearchQuery: string | undefined;
  let finalReply = '';

  for (let step = 0; step < MAX_LOOP_STEPS; step++) {
    let rawStep: string;
    try {
      rawStep = await llm.generateJson(
        LOOP_SYSTEM_PROMPT,
        JSON.stringify({
          message: tagged.text,
          hints: tagged.hints,
          context: JSON.parse(buildCompactContext(user, session, tagged.hints)),
          stepsTaken: stepLog,
        }),
        { maxTokens: 150, temperature: 0 },
      );
    } catch {
      break;
    }

    const parsedStep = LoopStepSchema.safeParse(safeJsonParse(rawStep));
    if (!parsedStep.success) break;

    const s = parsedStep.data;
    if (s.question) {
      askOneQuestion(s.question, s.options ?? ['Yes', 'No'], 'loop');
      return;
    }
    if (s.done || !s.tool) {
      finalReply = s.reply ?? '';
      break;
    }

    // Hard safety block: place_order is NEVER allowed inside the loop
    if (!LOOP_ALLOWED_TOOLS.has(s.tool)) {
      stepLog.push({
        tool: s.tool,
        summary: `BLOCKED: "${s.tool}" is not allowed in loop. Use preview_order and ask user to confirm.`,
      });
      continue;
    }

    const args = { ...(s.args ?? {}) };
    if (s.tool === 'search_restaurants') {
      if (args.city === undefined) args.city = user.city;
      lastSearchCity = String(args.city);
      const cleanedQuery = sanitizeSearchQuery(args.query);
      if (cleanedQuery) {
        args.query = cleanedQuery;
        lastSearchQuery = cleanedQuery;
      } else {
        delete args.query;
        lastSearchQuery = undefined;
      }
      normalizeExcludeArg(args);
      if (hintExcludes.length > 0) {
        const existing = Array.isArray(args.exclude) ? (args.exclude as string[]) : [];
        args.exclude = [...new Set([...existing, ...hintExcludes])];
      }
    } else if (s.tool === 'get_menu' || s.tool === 'add_to_cart') {
      normalizeExcludeArg(args);
    }
    const outcome = await callTool(s.tool, args);
    renderToolCard(s.tool, outcome);
    stepLog.push({ tool: s.tool, summary: summarizeOutcome(s.tool, outcome) });
    if (s.tool === 'get_menu' && !outcome.isError) {
      const dishes = (outcome.data.dishes as Array<{ id: string; name?: string; price?: number }>) ?? [];
      const rest = outcome.data.restaurant as { id?: string; name?: string } | undefined;
      const restId = String(args.restaurant_id ?? rest?.id ?? session.lastRestaurantId ?? '');
      const restName = rest?.name ?? 'that restaurant';
      if (dishes.length === 0 && restId && args.query) {
        const fullMenu = await callTool('get_menu', { restaurant_id: restId, limit: 8 });
        const fullDishes =
          (fullMenu.data.dishes as Array<{ id: string; name?: string; price?: number }>) ?? [];
        if (!fullMenu.isError && fullDishes.length > 0) {
          renderToolCard('get_menu', fullMenu);
          const sampleNames = fullDishes
            .slice(0, 3)
            .map((d) => d.name)
            .filter(Boolean)
            .join(', ');
          finalReply = `I didn't find ${String(args.query)} at ${restName}, but they have ${sampleNames}. Want one of these, or should I suggest another restaurant that serves ${String(args.query)}?`;
          break;
        }
      }
      if (dishes.length > 0 && !s.reply) {
        const sampleNames = dishes
          .slice(0, 3)
          .map((d) => d.name)
          .filter(Boolean)
          .join(', ');
        stepLog.push({ tool: 'get_menu', summary: `${restName} dishes: ${sampleNames}` });
      }
    }
    if (s.tool === 'search_restaurants' && !outcome.isError) {
      const rests = (outcome.data.restaurants as Array<{ name?: string; cuisine?: string }>) ?? [];
      if (rests.length > 0) {
        lastSuccessfulRests = rests;
        finalReply = await buildNaturalSearchReply(rests, lastSearchCity);
        break;
      }
      const emptyMsg = await explainEmptySearch(lastSearchCity, lastSearchQuery);
      finalReply = emptyMsg;
      if (emptyMsg.includes('closed right now')) break;
      // If city IS open, show open options once instead of leaving user at a dead end
      const openFallback = await callTool('search_restaurants', { city: lastSearchCity, limit: 4 });
      const fallbackRests =
        (openFallback.data.restaurants as Array<{ name?: string; cuisine?: string }>) ?? [];
      if (!openFallback.isError && fallbackRests.length > 0) {
        renderToolCard('search_restaurants', openFallback);
        const label = lastSearchQuery ? ` for ${lastSearchQuery}` : '';
        finalReply = `I didn't find an exact match${label} open in ${lastSearchCity} right now, so here are the ${fallbackRests.length} open spots you can order from.`;
        break;
      }
    }
  }

  if (!finalReply) {
    if (lastSuccessfulRests.length > 0) {
      finalReply = await buildNaturalSearchReply(lastSuccessfulRests, lastSearchCity);
    } else if (stepLog.length > 0) {
      finalReply = await explainEmptySearch(lastSearchCity, lastSearchQuery);
    } else {
      finalReply = 'Could you tell me what dish or cuisine you are in the mood for?';
    }
  }
  finishText(finalReply, 'loop');
}
