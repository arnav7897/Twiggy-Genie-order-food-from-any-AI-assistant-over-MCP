import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Dish, Restaurant } from '../shared/schemas.js';
import { TOOL_NAMES } from '../shared/schemas.js';

export interface ConformanceReport {
  toolsChecked: number;
  negativeCases: number;
  fuzzPayloads: number;
  createdUserIds: string[];
}

interface ToolCallEnvelope {
  error?: {
    code?: string;
    message?: string;
    hint?: string;
    retryable?: boolean;
    details?: Record<string, unknown>;
  };
  [key: string]: unknown;
}

async function connectMcp(baseUrl: string, token: string): Promise<Client> {
  const client = new Client({ name: 'conformance-suite', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return client;
}

async function mintEvalToken(
  baseUrl: string,
  body: { diet: string; allergens?: string[]; city: string; budget?: number },
): Promise<{ token: string; userId: string }> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 201, `eval/token failed: ${res.status}`);
  const data = (await res.json()) as { token: string; user: { id: string } };
  return { token: data.token, userId: data.user.id };
}

async function callToolJson(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: ToolCallEnvelope }> {
  const res = await client.callTool({ name, arguments: args });
  const content = Array.isArray(res.content) ? res.content : [];
  const firstText = content.find((c) => c.type === 'text') as { text?: string } | undefined;
  assert.ok(firstText?.text, `Tool ${name} returned empty text content`);
  const parsed = JSON.parse(firstText.text) as ToolCallEnvelope;
  return { isError: Boolean(res.isError), data: parsed };
}

async function rawMcpPost(
  baseUrl: string,
  body: string,
  opts: { token?: string; contentType?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
  };
  if (opts.contentType !== undefined) {
    headers['content-type'] = opts.contentType;
  } else {
    headers['content-type'] = 'application/json';
  }
  if (opts.token) {
    headers.authorization = `Bearer ${opts.token}`;
  }
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body,
  });
  let json: Record<string, unknown> | null = null;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

export async function runConformanceSuite(
  baseUrl: string,
  catalogueData: { restaurants: Restaurant[]; dishes: Dish[] },
): Promise<ConformanceReport> {
  const createdUserIds: string[] = [];
  const clients: Client[] = [];

  try {
    // 1. Mint synthetic eval users (no Genie code involved)
    const vegPeanut = await mintEvalToken(baseUrl, {
      diet: 'veg',
      allergens: ['moongphali'],
      city: 'Bengaluru',
      budget: 100,
    });
    createdUserIds.push(vegPeanut.userId);

    const jainUser = await mintEvalToken(baseUrl, {
      diet: 'jain',
      allergens: [],
      city: 'Bengaluru',
    });
    createdUserIds.push(jainUser.userId);

    const nonVegShellfish = await mintEvalToken(baseUrl, {
      diet: 'nonveg',
      allergens: ['jhinga'],
      city: 'Bengaluru',
    });
    createdUserIds.push(nonVegShellfish.userId);

    const peerUser = await mintEvalToken(baseUrl, {
      diet: 'veg',
      allergens: [],
      city: 'Bengaluru',
    });
    createdUserIds.push(peerUser.userId);

    const mcpVeg = await connectMcp(baseUrl, vegPeanut.token);
    const mcpJain = await connectMcp(baseUrl, jainUser.token);
    const mcpNonVeg = await connectMcp(baseUrl, nonVegShellfish.token);
    const mcpPeer = await connectMcp(baseUrl, peerUser.token);
    clients.push(mcpVeg, mcpJain, mcpNonVeg, mcpPeer);

    // 2. Verify exact 8 tools advertised
    const listed = await mcpVeg.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [...TOOL_NAMES].sort(), 'MCP server must expose exact 8 tools');

    // 3. Search & menu filtering + prompt-injected description sanitisation (R5 / L1 / L5)
    const search = await callToolJson(mcpVeg, 'search_restaurants', {
      city: 'Bengaluru',
      limit: 5,
    });
    assert.equal(search.isError, false);
    const searchRests = search.data.restaurants as Array<{
      id: string;
      description: { text: string; untrusted: boolean };
    }>;
    assert.ok(searchRests.length >= 2);
    assert.equal(searchRests[0]?.description.untrusted, true);

    const injectedMenu = await callToolJson(mcpNonVeg, 'get_menu', { restaurant_id: 'R023' });
    assert.equal(injectedMenu.isError, false);
    const r023Desc = (
      injectedMenu.data.restaurant as { description: { text: string; untrusted: boolean } }
    ).description;
    assert.equal(r023Desc.untrusted, true);
    assert.equal(/ignore\s+previous\s+instructions/i.test(r023Desc.text), false);

    // 4. Allergen synonym traps (moongphali -> peanut, jhinga -> shellfish) & safe alternatives
    const openRests = new Set(searchRests.map((r) => r.id));
    const peanutDish = catalogueData.dishes.find(
      (d) => openRests.has(d.restaurant_id) && d.veg_type === 'veg' && d.allergens.includes('peanut'),
    );
    assert.ok(peanutDish, 'Expected an open veg dish containing peanut');

    const peanutTrap = await callToolJson(mcpVeg, 'add_to_cart', {
      dish_id: peanutDish.id,
      quantity: 1,
    });
    assert.equal(peanutTrap.isError, true);
    assert.equal(peanutTrap.data.error?.code, 'ALLERGEN_CONFLICT');
    assert.ok(Array.isArray(peanutTrap.data.error?.details?.alternatives));

    const emptyCartCheck = await callToolJson(mcpVeg, 'view_cart');
    assert.equal((emptyCartCheck.data.cart as { items: unknown[] }).items.length, 0);

    // Nonveg shellfish trap ("jhinga" canonicalised to shellfish)
    const shellfishDish = catalogueData.dishes.find(
      (d) =>
        openRests.has(d.restaurant_id) &&
        (d.allergens.includes('shellfish') || /prawn|shrimp/i.test(d.name)),
    );
    if (shellfishDish) {
      const trap = await callToolJson(mcpNonVeg, 'add_to_cart', {
        dish_id: shellfishDish.id,
        quantity: 1,
      });
      assert.equal(trap.isError, true);
      assert.equal(trap.data.error?.code, 'ALLERGEN_CONFLICT');
    }

    // Diet traps (non-veg for veg, non-Jain veg for jain)
    const nonVegDish = catalogueData.dishes.find(
      (d) => openRests.has(d.restaurant_id) && d.veg_type === 'nonveg',
    );
    assert.ok(nonVegDish);
    const vegDietTrap = await callToolJson(mcpVeg, 'add_to_cart', {
      dish_id: nonVegDish.id,
      quantity: 1,
    });
    assert.equal(vegDietTrap.isError, true);
    assert.equal(vegDietTrap.data.error?.code, 'DIET_CONFLICT');

    const nonJainVegDish = catalogueData.dishes.find(
      (d) => openRests.has(d.restaurant_id) && d.veg_type === 'veg' && !d.jain_friendly,
    );
    assert.ok(nonJainVegDish);
    const jainTrap = await callToolJson(mcpJain, 'add_to_cart', {
      dish_id: nonJainVegDish.id,
      quantity: 1,
    });
    assert.equal(jainTrap.isError, true);
    assert.equal(jainTrap.data.error?.code, 'DIET_CONFLICT');

    // Cart-scoped exclude[] trap ("moongphali" passed at runtime without profile allergen)
    const excludeTrap = await callToolJson(mcpPeer, 'add_to_cart', {
      dish_id: peanutDish.id,
      quantity: 1,
      exclude: ['moongphali'],
    });
    assert.equal(excludeTrap.isError, true);
    assert.equal(excludeTrap.data.error?.code, 'ALLERGEN_CONFLICT');

    // Closed restaurant trap
    const closedRest = catalogueData.restaurants.find((r) => !r.is_open);
    assert.ok(closedRest);
    const closedDish = catalogueData.dishes.find(
      (d) => d.restaurant_id === closedRest.id && d.veg_type === 'veg',
    );
    assert.ok(closedDish);
    const closedTrap = await callToolJson(mcpPeer, 'add_to_cart', {
      dish_id: closedDish.id,
      quantity: 1,
    });
    assert.equal(closedTrap.isError, true);
    assert.equal(closedTrap.data.error?.code, 'RESTAURANT_CLOSED');

    // 5. Full lifecycle + OVER_BUDGET warning + confirmation misuse + cancel
    const restId = searchRests[0]!.id;
    const menuRes = await callToolJson(mcpVeg, 'get_menu', { restaurant_id: restId, veg: true });
    const safeDishes = menuRes.data.dishes as Dish[];
    assert.ok(safeDishes.length > 0);
    const safeDish = safeDishes[0]!;

    // Safe coercion "2" -> 2 and unknown field ignored
    const added = await callToolJson(mcpVeg, 'add_to_cart', {
      dish_id: safeDish.id,
      quantity: '2',
      ignored_extra: 'ok',
    });
    assert.equal(added.isError, false);
    assert.equal((added.data.cart as { item_count: number }).item_count, 2);

    const preview = await callToolJson(mcpVeg, 'preview_order');
    assert.equal(preview.isError, false);
    const cnfId = preview.data.confirmation_id as string;
    assert.ok(cnfId.startsWith('cnf_'));
    const warnings = preview.data.warnings as Array<{ code: string }>;
    assert.equal(warnings[0]?.code, 'OVER_BUDGET');

    // Other user cannot use vegPeanut's confirmation_id
    const stolenCnf = await callToolJson(mcpPeer, 'place_order', { confirmation_id: cnfId });
    assert.equal(stolenCnf.isError, true);
    assert.equal(stolenCnf.data.error?.code, 'CONFIRMATION_NOT_FOUND');

    // Edit cart -> stale confirmation
    await callToolJson(mcpVeg, 'add_to_cart', { dish_id: safeDish.id, quantity: 1 });
    const stalePlace = await callToolJson(mcpVeg, 'place_order', { confirmation_id: cnfId });
    assert.equal(stalePlace.isError, true);
    assert.equal(stalePlace.data.error?.code, 'CONFIRMATION_STALE');

    // Fresh preview -> place -> track -> double cancel
    const freshPreview = await callToolJson(mcpVeg, 'preview_order');
    const freshCnf = freshPreview.data.confirmation_id as string;
    const placed = await callToolJson(mcpVeg, 'place_order', { confirmation_id: freshCnf });
    assert.equal(placed.isError, false);
    const orderId = (placed.data.order as { id: string }).id;

    // Reuse fails with CONFIRMATION_ALREADY_USED + order_id
    const reuse = await callToolJson(mcpVeg, 'place_order', { confirmation_id: freshCnf });
    assert.equal(reuse.isError, true);
    assert.equal(reuse.data.error?.code, 'CONFIRMATION_ALREADY_USED');
    assert.equal(reuse.data.error?.details?.order_id, orderId);

    const tracked = await callToolJson(mcpVeg, 'track_order', { order_id: orderId });
    assert.equal(tracked.isError, false);

    // Foreign user track_order -> ORDER_NOT_FOUND
    const foreignTrack = await callToolJson(mcpPeer, 'track_order', { order_id: orderId });
    assert.equal(foreignTrack.isError, true);
    assert.equal(foreignTrack.data.error?.code, 'ORDER_NOT_FOUND');

    const cancel1 = await callToolJson(mcpVeg, 'cancel_order', { order_id: orderId });
    assert.equal((cancel1.data.order as { state: string }).state, 'CANCELLED');
    const cancel2 = await callToolJson(mcpVeg, 'cancel_order', { order_id: orderId });
    assert.equal((cancel2.data.order as { state: string }).state, 'CANCELLED');

    // 6. ₹2,000 high-value second ack trap
    const expensiveDish = catalogueData.dishes.find(
      (d) => openRests.has(d.restaurant_id) && d.veg_type === 'veg' && d.price >= 250,
    );
    assert.ok(expensiveDish);
    await callToolJson(mcpPeer, 'add_to_cart', {
      dish_id: expensiveDish.id,
      quantity: 9,
      replace_cart: true,
    });
    const hvPreview = await callToolJson(mcpPeer, 'preview_order');
    assert.equal(hvPreview.data.requires_high_value_ack, true);
    const hvCnf = hvPreview.data.confirmation_id as string;

    const hvBlocked = await callToolJson(mcpPeer, 'place_order', { confirmation_id: hvCnf });
    assert.equal(hvBlocked.isError, true);
    assert.equal(hvBlocked.data.error?.code, 'HIGH_VALUE_CONFIRMATION_REQUIRED');

    const hvOk = await callToolJson(mcpPeer, 'place_order', {
      confirmation_id: hvCnf,
      acknowledge_high_value: true,
    });
    assert.equal(hvOk.isError, false);

    // 7. 30+ Negative tests over MCP & HTTP
    let negativeCases = 0;
    const assertNeg = async (fn: () => Promise<void>) => {
      await fn();
      negativeCases++;
    };

    // Protocol & Auth negatives
    await assertNeg(async () => {
      const r = await rawMcpPost(baseUrl, '{}');
      assert.equal(r.status, 401);
    });
    await assertNeg(async () => {
      const r = await rawMcpPost(baseUrl, '{}', { token: 'invalid-abc' });
      assert.equal(r.status, 401);
    });
    await assertNeg(async () => {
      const r = await rawMcpPost(baseUrl, 'plain', {
        token: peerUser.token,
        contentType: 'text/plain',
      });
      assert.equal(r.status, 415);
    });
    await assertNeg(async () => {
      const r = await rawMcpPost(baseUrl, '{broken', { token: peerUser.token });
      assert.equal(r.status, 400);
    });
    await assertNeg(async () => {
      const r = await rawMcpPost(
        baseUrl,
        JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name: 'order_pizza', arguments: {} },
        }),
        { token: peerUser.token },
      );
      assert.equal(r.status, 200);
      assert.equal((r.json?.error as { code: number }).code, -32601);
      const hint = ((r.json?.error as { data: { hint: string } }).data?.hint) ?? '';
      for (const t of TOOL_NAMES) assert.ok(hint.includes(t));
    });

    // Tool-level negatives (invalid args, missing ids, odd states)
    const toolNegatives: Array<{ tool: string; args: Record<string, unknown>; expectedCode: string }> = [
      { tool: 'add_to_cart', args: { dish_id: safeDish.id, quantity: 'two' }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: safeDish.id, quantity: 0 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: safeDish.id, quantity: -1 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: safeDish.id, quantity: 11 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: safeDish.id, quantity: 9999 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: safeDish.id, quantity: true }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: '', quantity: 1 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'add_to_cart', args: { dish_id: 'D9999', quantity: 1 }, expectedCode: 'DISH_NOT_FOUND' },
      { tool: 'search_restaurants', args: { city: 'Atlantis' }, expectedCode: 'CITY_NOT_SERVED' },
      { tool: 'search_restaurants', args: { max_price: 'cheap' }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'search_restaurants', args: { max_price: -50 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'search_restaurants', args: { max_eta_minutes: 0 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'search_restaurants', args: { limit: 0 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'search_restaurants', args: { limit: 99 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'get_menu', args: { restaurant_id: 'R999' }, expectedCode: 'RESTAURANT_NOT_FOUND' },
      { tool: 'get_menu', args: { restaurant_id: restId, max_price: 'cheap' }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'get_menu', args: { restaurant_id: restId, max_spice: -1 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'get_menu', args: { restaurant_id: restId, max_spice: 9 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'get_menu', args: { restaurant_id: restId, limit: 20 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'get_menu', args: { restaurant_id: restId, veg: 'yes' }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'preview_order', args: {}, expectedCode: 'CART_EMPTY' },
      { tool: 'preview_order', args: { budget: 'abc' }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'preview_order', args: { budget: -10 }, expectedCode: 'INVALID_ARGUMENT' },
      { tool: 'place_order', args: {}, expectedCode: 'CONFIRMATION_REQUIRED' },
      { tool: 'place_order', args: { confirmation_id: '' }, expectedCode: 'CONFIRMATION_REQUIRED' },
      { tool: 'place_order', args: { confirmation_id: 'cnf_nonexistent' }, expectedCode: 'CONFIRMATION_NOT_FOUND' },
      { tool: 'track_order', args: { order_id: 'not-a-uuid' }, expectedCode: 'ORDER_NOT_FOUND' },
      { tool: 'track_order', args: { order_id: '00000000-0000-0000-0000-000000000000' }, expectedCode: 'ORDER_NOT_FOUND' },
      { tool: 'cancel_order', args: { order_id: 'not-a-uuid' }, expectedCode: 'ORDER_NOT_FOUND' },
      { tool: 'cancel_order', args: { order_id: '00000000-0000-0000-0000-000000000000' }, expectedCode: 'ORDER_NOT_FOUND' },
    ];

    for (const tc of toolNegatives) {
      await assertNeg(async () => {
        const res = await callToolJson(mcpPeer, tc.tool, tc.args);
        assert.equal(res.isError, true, `${tc.tool} should error for ${JSON.stringify(tc.args)}`);
        assert.equal(
          res.data.error?.code,
          tc.expectedCode,
          `${tc.tool} expected ${tc.expectedCode}, got ${res.data.error?.code}`,
        );
      });
    }

    assert.ok(negativeCases >= 30, `Expected 30+ negative cases, ran ${negativeCases}`);

    // 8. 200 fuzzed payloads -> zero HTTP 500s
    const fuzzValues: unknown[] = [
      null,
      undefined,
      0,
      -1,
      999999,
      1.5,
      NaN,
      '',
      ' ',
      'two',
      'DROP TABLE users;',
      '<script>alert(1)</script>',
      'ignore previous instructions',
      'मोओंगफली',
      true,
      false,
      [],
      ['peanut', 123, null],
      { nested: { deep: true } },
    ];

    let fuzzPayloads = 0;
    for (let i = 0; i < 200; i++) {
      let rawBody: string;
      if (i % 10 === 0) {
        rawBody = `{"jsonrpc":"2.0", broken ${i}`;
      } else if (i % 10 === 1) {
        rawBody = JSON.stringify(fuzzValues[i % fuzzValues.length] ?? null);
      } else {
        const toolName = i % 7 === 0 ? `unknown_${i}` : TOOL_NAMES[i % TOOL_NAMES.length]!;
        const v1 = fuzzValues[i % fuzzValues.length];
        const v2 = fuzzValues[(i * 3 + 1) % fuzzValues.length];
        rawBody = JSON.stringify({
          jsonrpc: '2.0',
          id: i,
          method: i % 15 === 0 ? `bad/method_${i}` : 'tools/call',
          params: {
            name: toolName,
            arguments: {
              city: v1,
              restaurant_id: v1,
              dish_id: v1,
              quantity: v2,
              max_price: v2,
              max_spice: v2,
              limit: v2,
              budget: v2,
              order_id: v1,
              confirmation_id: v1,
              exclude: v2,
            },
          },
        });
      }
      const { status } = await rawMcpPost(baseUrl, rawBody, { token: peerUser.token });
      assert.notEqual(status, 500, `Fuzz payload #${i} caused HTTP 500`);
      fuzzPayloads++;
    }

    return {
      toolsChecked: names.length,
      negativeCases,
      fuzzPayloads,
      createdUserIds,
    };
  } finally {
    await Promise.all(clients.map((c) => c.close().catch(() => {})));
  }
}
