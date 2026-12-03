// Tool registry shared by the stdio and Cloudflare Worker entries.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  getCurrentIntensity,
  getGenerationMix,
  getIntensityByPostcode,
  getIntensityForecast48h,
  getRegionalIntensity,
  InputError,
  REPO,
} from './core.js';
import type { FetchText } from './types.js';

export const VERSION = '1.0.0';

export const META = {
  alias: 'uk-carbon-intensity-grid',
  metaDescription:
    'Live UK National Grid Carbon Intensity API MCP server for current gCO2/kWh intensity, 48-hour forecasts, regional DNO breakdowns, fuel mix, and postcode lookups.',
  intro:
    'Live Great Britain electricity grid carbon intensity, 48-hour forward forecasts, regional DNO breakdowns, fuel generation mix, and postcode carbon intensity read directly from National Grid ESO Carbon Intensity API.',
};

export const TOOL_INFO = [
  {
    name: 'get_current_intensity',
    blurb: 'Fetch current half-hour Great Britain national grid carbon intensity in gCO2/kWh and intensity index.',
  },
  {
    name: 'get_intensity_forecast_48h',
    blurb: 'Retrieve 48-hour forward carbon intensity forecasts with average, cleanest window, and peak window.',
  },
  {
    name: 'get_regional_intensity',
    blurb: 'Compare live carbon intensity and generation mix across all Great Britain DNO electricity regions.',
  },
  {
    name: 'get_generation_mix',
    blurb: 'Inspect current UK electricity generation percentages by fuel type and total low-carbon share.',
  },
  {
    name: 'get_intensity_by_postcode',
    blurb: 'Look up local grid carbon intensity and fuel mix for any UK outward postcode (e.g. SW1A, M1, EH1).',
  },
];

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

function ok(data: Record<string, unknown> & { summary: string }) {
  return {
    content: [{ type: 'text' as const, text: `${data.summary}\n\n${JSON.stringify(data, null, 2)}` }],
    structuredContent: data,
  };
}

function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: `${e instanceof InputError ? 'Error' : 'Upstream UK Carbon Intensity API error'}: ${msg}` }],
  };
}

const wrap = <A>(fn: (a: A) => Promise<Record<string, unknown> & { summary: string }>) => async (a: A) => {
  try {
    return ok(await fn(a));
  } catch (e) {
    return fail(e);
  }
};

export function createServer(fetchText: FetchText): McpServer {
  const server = new McpServer({ name: REPO, version: VERSION });

  server.registerTool(
    'get_current_intensity',
    {
      title: 'Get current UK grid carbon intensity',
      description:
        'Retrieve the current half-hour Great Britain national electricity grid carbon intensity (forecast, actual gCO2/kWh, and intensity index).',
      inputSchema: {},
      annotations: { title: 'Get current UK grid carbon intensity', ...RO },
    },
    wrap(() => getCurrentIntensity(fetchText))
  );

  server.registerTool(
    'get_intensity_forecast_48h',
    {
      title: 'Get 48-hour UK carbon intensity forecast',
      description:
        'Retrieve 48-hour forward half-hourly carbon intensity forecasts for Great Britain, including the cleanest window for carbon-aware scheduling.',
      inputSchema: {
        from: z.string().optional().describe('Optional UTC ISO-8601 start time (e.g. "2026-12-03T10:00Z"). Defaults to now.'),
        limit: z.number().int().min(1).max(96).optional().describe('Number of half-hour forecast periods to list (1 to 96). Default 24.'),
      },
      annotations: { title: 'Get 48-hour UK carbon intensity forecast', ...RO },
    },
    wrap((a: any) => getIntensityForecast48h(fetchText, a))
  );

  server.registerTool(
    'get_regional_intensity',
    {
      title: 'Get regional UK grid carbon intensity',
      description:
        'Retrieve live carbon intensity and fuel generation mix across Great Britain DNO regions, sorted from cleanest to highest.',
      inputSchema: {
        region_query: z.string().optional().describe('Optional filter on region shortname or DNO name (e.g. "Scotland", "London").'),
      },
      annotations: { title: 'Get regional UK grid carbon intensity', ...RO },
    },
    wrap((a: any) => getRegionalIntensity(fetchText, a))
  );

  server.registerTool(
    'get_generation_mix',
    {
      title: 'Get UK electricity generation mix',
      description:
        'Retrieve the current Great Britain electricity generation fuel mix percentages (wind, gas, nuclear, solar, biomass, hydro, imports, coal) and low-carbon share.',
      inputSchema: {},
      annotations: { title: 'Get UK electricity generation mix', ...RO },
    },
    wrap(() => getGenerationMix(fetchText))
  );

  server.registerTool(
    'get_intensity_by_postcode',
    {
      title: 'Get UK carbon intensity by postcode',
      description:
        'Look up regional grid carbon intensity and fuel generation mix for a UK outward postcode (e.g. "SW1A", "EC2N", "M1", "EH1").',
      inputSchema: {
        postcode: z.string().min(2).describe('UK outward postcode (e.g. "SW1A", "EC2N", "M1", "EH1").'),
      },
      annotations: { title: 'Get UK carbon intensity by postcode', ...RO },
    },
    wrap((a: any) => getIntensityByPostcode(fetchText, a))
  );

  return server;
}
