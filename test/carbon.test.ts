import { describe, expect, it } from 'vitest';
import {
  getCurrentIntensity,
  getGenerationMix,
  getIntensityByPostcode,
  getIntensityForecast48h,
  getRegionalIntensity,
  InputError,
  normalizeIsoFrom,
  normalizePostcode,
} from '../src/core.js';
import worker, { normalizeProtocolVersion } from '../src/worker.js';
import { USER_AGENT } from '../src/fetch-node.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import type { FetchText } from '../src/types.js';

const mockFetch: FetchText = async (url) => {
  if (url.endsWith('/intensity')) {
    return JSON.stringify({
      data: [{ from: '2026-12-03T09:30Z', to: '2026-12-03T10:00Z', intensity: { forecast: 242, actual: 243, index: 'very high' } }],
    });
  }
  if (url.includes('/fw48h')) {
    return JSON.stringify({
      data: [
        { from: '2026-12-03T10:00Z', to: '2026-12-03T10:30Z', intensity: { forecast: 240, actual: null, index: 'high' } },
        { from: '2026-12-03T10:30Z', to: '2026-12-03T11:00Z', intensity: { forecast: 120, actual: null, index: 'moderate' } },
      ],
    });
  }
  if (url.includes('/regional/postcode/')) {
    return JSON.stringify({
      data: [
        {
          regionid: 13,
          dnoregion: 'UKPN London',
          shortname: 'London',
          postcode: 'SW1A',
          data: [
            {
              from: '2026-12-03T09:30Z',
              to: '2026-12-03T10:00Z',
              intensity: { forecast: 267, index: 'very high' },
              generationmix: [{ fuel: 'gas', perc: 65.1 }, { fuel: 'wind', perc: 20.0 }],
            },
          ],
        },
      ],
    });
  }
  if (url.endsWith('/regional')) {
    return JSON.stringify({
      data: [
        {
          from: '2026-12-03T09:30Z',
          to: '2026-12-03T10:00Z',
          regions: [
            { regionid: 13, dnoregion: 'UKPN London', shortname: 'London', intensity: { forecast: 267, index: 'very high' }, generationmix: [] },
            { regionid: 1, dnoregion: 'Scottish Hydro', shortname: 'North Scotland', intensity: { forecast: 12, index: 'very low' }, generationmix: [] },
          ],
        },
      ],
    });
  }
  if (url.endsWith('/generation')) {
    return JSON.stringify({
      data: {
        from: '2026-12-03T09:30Z',
        to: '2026-12-03T10:00Z',
        generationmix: [
          { fuel: 'gas', perc: 58.8 },
          { fuel: 'wind', perc: 13.9 },
          { fuel: 'nuclear', perc: 11.0 },
          { fuel: 'biomass', perc: 8.0 },
          { fuel: 'solar', perc: 1.5 },
          { fuel: 'imports', perc: 6.8 },
        ],
      },
    });
  }
  throw new Error(`Unexpected URL: ${url}`);
};

describe('uk-carbon-intensity-grid-mcp', () => {
  it('uses polite User-Agent header', () => {
    expect(USER_AGENT).toBe('mcpstamp-ukcarbon/1.0 (hello@mcpstamp.com)');
  });

  it('validates UK postcodes and ISO timestamps', () => {
    expect(normalizePostcode('sw1a 1aa')).toBe('SW1A');
    expect(normalizePostcode('EC2N')).toBe('EC2N');
    expect(() => normalizePostcode('99999')).toThrow(InputError);
    expect(normalizeIsoFrom('2026-12-03T10:00Z')).toBe('2026-12-03T10:00Z');
    expect(() => normalizeIsoFrom('not-a-date')).toThrow(InputError);
  });

  it('fetches current national intensity', async () => {
    const res = await getCurrentIntensity(mockFetch);
    expect(res.actual_gco2_kwh).toBe(243);
    expect(res.index).toBe('very high');
  });

  it('computes 48h forecast average and cleanest window', async () => {
    const res = await getIntensityForecast48h(mockFetch, { from: '2026-12-03T10:00Z', limit: 2 });
    expect(res.average_gco2_kwh).toBe(180);
    expect(res.cleanest_window.forecast_gco2_kwh).toBe(120);
    expect(res.highest_window.forecast_gco2_kwh).toBe(240);
  });

  it('sorts regional intensity cleanly and filters by query', async () => {
    const all = await getRegionalIntensity(mockFetch);
    expect(all.regions[0].shortname).toBe('North Scotland');
    const london = await getRegionalIntensity(mockFetch, { region_query: 'london' });
    expect(london.count).toBe(1);
  });

  it('calculates low-carbon share in generation mix', async () => {
    const res = await getGenerationMix(mockFetch);
    expect(res.low_carbon_percent).toBe(34.4);
    expect(res.generation_mix[0].fuel).toBe('gas');
  });

  it('looks up intensity by postcode', async () => {
    const res = await getIntensityByPostcode(mockFetch, { postcode: 'SW1A' });
    expect(res.shortname).toBe('London');
    expect(res.forecast_gco2_kwh).toBe(267);
  });

  it('normalizes future MCP protocol versions', () => {
    const req = new Request('https://example.com/mcp', {
      method: 'POST',
      headers: { 'MCP-Protocol-Version': '2026-07-28' },
    });
    expect(normalizeProtocolVersion(req).headers.get('mcp-protocol-version')).toBe(LATEST_PROTOCOL_VERSION);
  });

  it('serves /health and rejects GET /mcp with 405', async () => {
    const h = await worker.fetch(new Request('https://example.com/health'));
    expect(h.status).toBe(200);
    const m = await worker.fetch(new Request('https://example.com/mcp'));
    expect(m.status).toBe(405);
  });

  it('handles MCP tools/list with Grade A readOnlyHint annotations', async () => {
    const listRes = await worker.fetch(
      new Request('https://example.com/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': '2026-07-28',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
    );
    expect(listRes.status).toBe(200);
    const json = (await listRes.json()) as {
      result: { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };
    };
    expect(json.result.tools.map((t) => t.name)).toEqual([
      'get_current_intensity',
      'get_intensity_forecast_48h',
      'get_regional_intensity',
      'get_generation_mix',
      'get_intensity_by_postcode',
    ]);
    for (const t of json.result.tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
    }
  });
});
