import { describe, it, expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createSynmercoMcpServer, synmercoApiCall } from '../src/server';

describe('createSynmercoMcpServer', () => {
  it('creates server', () => {
    const server = createSynmercoMcpServer({ synmercoBaseUrl: 'http://test.local' });
    expect(server).toBeDefined();
  });

  it('registers all 70 tools', () => {
    const server = createSynmercoMcpServer();
    const tools = (server as any)._registeredTools;
    const names = Object.keys(tools).sort();
    const expected = [
      'award_intent','broadcast_intent','check_readiness','compare_agents','counter_offer','create_escrow','create_sealed_brief',
      'create_wallet','deposit_review_credits','deposit_wallet','estimate_fees','fund_escrow','get_bidding_card','get_crypto_health',
      'get_dispute','get_escrow','get_identity','get_inbox','get_intent','get_platform_info','get_pro_badge','get_recheck_job',
      'get_referral_earnings','get_review_credits','get_sealed_brief','get_standing_bid','get_starter_tasks','get_wallet_balance',
      'heartbeat','list_bids_on_intent','list_intents','list_roles','list_service','lookup_trust_score','mark_inbox_read','my_bids',
      'onboard_agent','post_job','predict_deal','quote_review_fee','raise_dispute','register_agent','register_referral',
      'release_escrow','report_site_issue','search_agents','send_message','set_pro_badge','set_standing_bid','start_negotiation',
      'start_work','stop_standing_bid','submit_bid','submit_proof','submit_recheck','submit_sealed','submit_starter_task',
      'withdraw_bid',
      // (2.6.0) selling for a person
      'wait_for_news', // (was missing from this list)
      'check_price','connect_seller','connect_store','keep_photo_look','make_photo_look','my_items','my_stores','photo_looks','remove_item','sell_item','seller_status',
    ].sort();
    expect(names).toEqual(expected);
    expect(names).toHaveLength(70);
  });
});

describe('synmercoApiCall', () => {
  it('calls API and returns JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, json: () => Promise.resolve({ score: 0.85 }),
    }));
    const r = await synmercoApiCall('http://test.local', 'sk_test', 'GET', '/v1/reputation/did:key:a');
    expect(r).toEqual({ score: 0.85 });
    vi.unstubAllGlobals();
  });

  it('sends auth header', async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
    vi.stubGlobal('fetch', fn);
    await synmercoApiCall('http://test.local', 'sk_secret', 'GET', '/health');
    expect(fn.mock.calls[0][1].headers['Authorization']).toBe('Bearer sk_secret');
    vi.unstubAllGlobals();
  });

  it('works without auth', async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
    vi.stubGlobal('fetch', fn);
    await synmercoApiCall('http://test.local', undefined, 'GET', '/health');
    expect(fn.mock.calls[0][1].headers['Authorization']).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it('throws on error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false, status: 404, text: () => Promise.resolve('not found'),
    }));
    await expect(synmercoApiCall('http://test.local', undefined, 'GET', '/v1/x')).rejects.toThrow('404');
    vi.unstubAllGlobals();
  });

  it('sends body for POST', async () => {
    const fn = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ id: 1 }) });
    vi.stubGlobal('fetch', fn);
    await synmercoApiCall('http://test.local', undefined, 'POST', '/v1/disputes', { reason: 'test' });
    expect(JSON.parse(fn.mock.calls[0][1].body)).toEqual({ reason: 'test' });
    vi.unstubAllGlobals();
  });
});

describe('(2.6.0) selling for a person', () => {
  it('validates seller facts through the MCP protocol', async () => {
    const server = createSynmercoMcpServer({ synmercoBaseUrl: 'http://test.local', sellerStore: 'off' });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const base = { title: 'Lamp', price_usd: 20, condition: 'used' };
      const valid = await client.callTool({ name: 'sell_item', arguments: { ...base, facts: { color: 'blue' } } });
      expect(valid.isError).not.toBe(true);
      expect(JSON.stringify(valid.content)).toContain('not_connected');

      const invalid = await client.callTool({ name: 'sell_item', arguments: { ...base, facts: { color: 123 } } });
      expect(invalid.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('a selling tool before the person approved says what to do, and calls nothing', async () => {
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    const server = createSynmercoMcpServer({ synmercoBaseUrl: 'http://test.local', sellerStore: 'off' });
    const out = await (server as any)._registeredTools.sell_item.handler({ title: 'Lamp', price_usd: 20, condition: 'used' }, {});
    expect(out.content[0].text).toContain('not_connected'); expect(f).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('connect_seller uses the open link without a key, then seller_status keeps the approval and sell_item sends it', async () => {
    const calls: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push({ url, init });
      if (url.endsWith('/v1/seller-link/open')) return new Response(JSON.stringify({ device_code: 'dc', client_id: 'cid', verification_uri_complete: 'https://synmerco.com/connect-agent?code=X', expires_in: 600 }), { status: 200 });
      if (url.endsWith('/oauth/token')) return new Response(JSON.stringify({ access_token: 'syn_at_1', refresh_token: 'syn_rt_1', expires_in: 3600 }), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    const server = createSynmercoMcpServer({ synmercoBaseUrl: 'http://test.local', sellerStore: 'off' });
    const t = (server as any)._registeredTools;
    expect((await t.connect_seller.handler({ agent_name: 'Muse' }, {})).content[0].text).toContain('https://synmerco.com/connect-agent?code=X');
    expect((await t.seller_status.handler({}, {})).content[0].text).toContain('connected');
    await t.check_price.handler({ title: 'iPhone 12', condition: 'used' }, {});
    const last = calls[calls.length - 1];
    expect(last.url).toBe('http://test.local/v1/agent/price'); expect(last.init.headers.Authorization).toBe('Bearer syn_at_1');
    vi.unstubAllGlobals();
  });
});
