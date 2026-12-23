import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/api/app.js';

const DEV_TOKEN = 'test-secret-token';
const MCP_ACCEPT = 'application/json, text/event-stream';

describe('HTTP server + stateless /mcp', () => {
  const app = createApp({ devToken: DEV_TOKEN });

  it('GET /healthz returns ok, uptime, and rss', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.uptime).toBe('number');
    expect(typeof res.body.rss).toBe('number');
  });

  it('POST /mcp rejects missing or invalid Bearer tokens with 401 + WWW-Authenticate', async () => {
    const noAuth = await request(app)
      .post('/mcp')
      .set('content-type', 'application/json')
      .send({});
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers['www-authenticate']).toBe('Bearer');
    expect(noAuth.body.error.code).toBe('UNAUTHENTICATED');

    const badAuth = await request(app)
      .post('/mcp')
      .set('authorization', 'Bearer abc')
      .set('content-type', 'application/json')
      .send({});
    expect(badAuth.status).toBe(401);
    expect(badAuth.headers['www-authenticate']).toBe('Bearer');
  });

  it('POST /mcp rejects all tokens when devToken is unset', async () => {
    const lockedApp = createApp({ devToken: '' });
    const res = await request(lockedApp)
      .post('/mcp')
      .set('authorization', 'Bearer anything')
      .set('content-type', 'application/json')
      .send({});
    expect(res.status).toBe(401);
  });

  it('GET and DELETE /mcp return 405', async () => {
    const getRes = await request(app).get('/mcp');
    expect(getRes.status).toBe(405);
    expect(getRes.body.error.code).toBe('METHOD_NOT_ALLOWED');

    const delRes = await request(app).delete('/mcp');
    expect(delRes.status).toBe(405);
  });

  it('POST /mcp rejects non-JSON content-type with 415 and JSON-RPC -32600', async () => {
    const res = await request(app)
      .post('/mcp')
      .set('authorization', `Bearer ${DEV_TOKEN}`)
      .set('content-type', 'text/plain')
      .send('hello');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe(-32600);
    expect(res.body.error.data.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('POST /mcp rejects malformed JSON with 400 and JSON-RPC -32700', async () => {
    const res = await request(app)
      .post('/mcp')
      .set('authorization', `Bearer ${DEV_TOKEN}`)
      .set('content-type', 'application/json')
      .send('{not-json');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(-32700);
    expect(res.body.error.data.code).toBe('PARSE_ERROR');
  });

  it('POST /mcp rejects payloads over 100 KB with 413 and JSON-RPC -32600', async () => {
    const bigPayload = JSON.stringify({ pad: 'a'.repeat(150 * 1024) });
    const res = await request(app)
      .post('/mcp')
      .set('authorization', `Bearer ${DEV_TOKEN}`)
      .set('content-type', 'application/json')
      .send(bigPayload);
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe(-32600);
    expect(res.body.error.data.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('POST /mcp handles stateless initialize and returns empty tools/list', async () => {
    const initRes = await request(app)
      .post('/mcp')
      .set('authorization', `Bearer ${DEV_TOKEN}`)
      .set('content-type', 'application/json')
      .set('accept', MCP_ACCEPT)
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'vitest', version: '1.0.0' },
        },
      });
    expect(initRes.status).toBe(200);
    expect(initRes.body.result.serverInfo.name).toBe('twiggy-genie');

    const listRes = await request(app)
      .post('/mcp')
      .set('authorization', `Bearer ${DEV_TOKEN}`)
      .set('content-type', 'application/json')
      .set('accept', MCP_ACCEPT)
      .send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      });
    expect(listRes.status).toBe(200);
    expect(listRes.body.result.tools).toEqual([]);
  });

  it('enforces X-Origin-Secret when configured except on /healthz', async () => {
    const guarded = createApp({ devToken: DEV_TOKEN, originSecret: 'cf-secret' });
    expect((await request(guarded).get('/healthz')).status).toBe(200);
    expect((await request(guarded).post('/mcp').send({})).status).toBe(403);
    expect(
      (
        await request(guarded)
          .post('/mcp')
          .set('x-origin-secret', 'cf-secret')
          .set('content-type', 'application/json')
          .send({})
      ).status,
    ).toBe(401);
  });

  it('returns 404 structured envelope for unknown routes', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('allows CORS preflight for Vercel and local Vite origins', async () => {
    const res = await request(app)
      .options('/api/chat')
      .set('origin', 'https://twiggy-genie.vercel.app')
      .set('access-control-request-method', 'POST');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('https://twiggy-genie.vercel.app');
    expect(res.headers['access-control-allow-headers']).toContain('Authorization');
  });
});
