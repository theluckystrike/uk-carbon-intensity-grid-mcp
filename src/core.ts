// Pure business logic for the UK National Grid Carbon Intensity API (https://api.carbonintensity.org.uk/).
import type { FetchText } from './types.js';

export const REPO = 'uk-carbon-intensity-grid-mcp';
export const BUNDLE_URL = `https://mcp.zovo.one/buy/bundle?src=worker.${REPO}`;
export const CHECK_URL = 'https://www.mcpstamp.com/check/';
export const SERVICES_URL = 'https://www.mcpstamp.com/services/#audit';
export const FREE_SERVERS_URL = 'https://www.mcpstamp.com/free-servers/';

const API_BASE = 'https://api.carbonintensity.org.uk';

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputError';
  }
}

export function normalizePostcode(postcode: string): string {
  const clean = postcode.trim().toUpperCase().replace(/\s+/g, '');
  // Outward UK postcode is 2 to 4 alphanumeric chars (e.g. SW1A, EC2N, M1, RG10).
  const outward = clean.length > 4 ? clean.slice(0, clean.length - 3) : clean;
  if (!/^[A-Z]{1,2}\d[A-Z\d]?$/.test(outward)) {
    throw new InputError('postcode must be a valid UK outward postcode (e.g. "SW1A", "EC2N", "M1", "EH1").');
  }
  return outward;
}

export function normalizeIsoFrom(from?: string): string {
  if (!from?.trim()) {
    return `${new Date().toISOString().slice(0, 16)}Z`;
  }
  const clean = from.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(clean)) {
    throw new InputError('from must be an ISO-8601 UTC timestamp like "2026-12-03T10:00Z".');
  }
  return clean;
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`invalid JSON from UK Carbon Intensity ${label} endpoint`);
  }
}

export async function getCurrentIntensity(fetchText: FetchText) {
  const url = `${API_BASE}/intensity`;
  const data = parseJson<{
    data?: Array<{
      from: string;
      to: string;
      intensity: { forecast: number; actual: number | null; index: string };
    }>;
  }>(await fetchText(url, { cacheTtl: 300 }), 'intensity');

  const slot = data.data?.[0];
  if (!slot) throw new Error('no intensity slot returned');

  return {
    summary: `Current UK grid carbon intensity is ${slot.intensity.actual ?? slot.intensity.forecast} gCO2/kWh (${slot.intensity.index}) for ${slot.from} to ${slot.to}.`,
    from: slot.from,
    to: slot.to,
    forecast_gco2_kwh: slot.intensity.forecast,
    actual_gco2_kwh: slot.intensity.actual,
    index: slot.intensity.index,
  };
}

export async function getIntensityForecast48h(
  fetchText: FetchText,
  args: { from?: string; limit?: number } = {}
) {
  const from = normalizeIsoFrom(args.from);
  const limit = Math.min(96, Math.max(1, args.limit ?? 24));
  const url = `${API_BASE}/intensity/${encodeURIComponent(from)}/fw48h`;
  const data = parseJson<{
    data?: Array<{
      from: string;
      to: string;
      intensity: { forecast: number; actual: number | null; index: string };
    }>;
  }>(await fetchText(url, { cacheTtl: 600 }), 'fw48h');

  const allSlots = data.data ?? [];
  if (allSlots.length === 0) throw new Error('no 48h forecast slots returned');

  let minSlot = allSlots[0];
  let maxSlot = allSlots[0];
  let sum = 0;
  for (const s of allSlots) {
    sum += s.intensity.forecast;
    if (s.intensity.forecast < minSlot.intensity.forecast) minSlot = s;
    if (s.intensity.forecast > maxSlot.intensity.forecast) maxSlot = s;
  }
  const avg = Math.round(sum / allSlots.length);

  const periods = allSlots.slice(0, limit).map((s) => ({
    from: s.from,
    to: s.to,
    forecast_gco2_kwh: s.intensity.forecast,
    actual_gco2_kwh: s.intensity.actual,
    index: s.intensity.index,
  }));

  return {
    summary: `48h UK carbon forecast from ${from}: avg ${avg} gCO2/kWh, lowest ${minSlot.intensity.forecast} gCO2/kWh at ${minSlot.from}, peak ${maxSlot.intensity.forecast} gCO2/kWh at ${maxSlot.from}.`,
    from,
    total_periods: allSlots.length,
    average_gco2_kwh: avg,
    cleanest_window: {
      from: minSlot.from,
      to: minSlot.to,
      forecast_gco2_kwh: minSlot.intensity.forecast,
      index: minSlot.intensity.index,
    },
    highest_window: {
      from: maxSlot.from,
      to: maxSlot.to,
      forecast_gco2_kwh: maxSlot.intensity.forecast,
      index: maxSlot.intensity.index,
    },
    periods,
  };
}

export async function getRegionalIntensity(
  fetchText: FetchText,
  args: { region_query?: string } = {}
) {
  const url = `${API_BASE}/regional`;
  const data = parseJson<{
    data?: Array<{
      from: string;
      to: string;
      regions: Array<{
        regionid: number;
        dnoregion: string;
        shortname: string;
        intensity: { forecast: number; index: string };
        generationmix: Array<{ fuel: string; perc: number }>;
      }>;
    }>;
  }>(await fetchText(url, { cacheTtl: 300 }), 'regional');

  const slot = data.data?.[0];
  if (!slot) throw new Error('no regional intensity data returned');

  const q = args.region_query?.trim().toLowerCase();
  const regions = slot.regions
    .filter((r) => (!q ? true : r.shortname.toLowerCase().includes(q) || r.dnoregion.toLowerCase().includes(q)))
    .sort((a, b) => a.intensity.forecast - b.intensity.forecast)
    .map((r) => ({
      region_id: r.regionid,
      shortname: r.shortname,
      dno_region: r.dnoregion,
      forecast_gco2_kwh: r.intensity.forecast,
      index: r.intensity.index,
      generation_mix: r.generationmix,
    }));

  return {
    summary: `Retrieved carbon intensity for ${regions.length} Great Britain grid regions (${slot.from} to ${slot.to}).`,
    from: slot.from,
    to: slot.to,
    count: regions.length,
    regions,
  };
}

export async function getGenerationMix(fetchText: FetchText) {
  const url = `${API_BASE}/generation`;
  const data = parseJson<{
    data?: {
      from: string;
      to: string;
      generationmix: Array<{ fuel: string; perc: number }>;
    };
  }>(await fetchText(url, { cacheTtl: 300 }), 'generation');

  const slot = data.data;
  if (!slot) throw new Error('no generation mix data returned');

  const mix = [...slot.generationmix].sort((a, b) => b.perc - a.perc);
  const lowCarbonFuels = new Set(['wind', 'solar', 'nuclear', 'hydro', 'biomass']);
  const lowCarbonPct = Number(
    mix
      .filter((m) => lowCarbonFuels.has(m.fuel))
      .reduce((acc, m) => acc + m.perc, 0)
      .toFixed(1)
  );

  return {
    summary: `UK electricity generation mix (${slot.from} to ${slot.to}): top fuel ${mix[0]?.fuel ?? 'unknown'} (${mix[0]?.perc ?? 0}%), low-carbon share ${lowCarbonPct}%.`,
    from: slot.from,
    to: slot.to,
    low_carbon_percent: lowCarbonPct,
    generation_mix: mix,
  };
}

export async function getIntensityByPostcode(fetchText: FetchText, args: { postcode: string }) {
  const outward = normalizePostcode(args.postcode);
  const url = `${API_BASE}/regional/postcode/${encodeURIComponent(outward)}`;
  const data = parseJson<{
    data?: Array<{
      regionid: number;
      dnoregion: string;
      shortname: string;
      postcode: string;
      data: Array<{
        from: string;
        to: string;
        intensity: { forecast: number; index: string };
        generationmix: Array<{ fuel: string; perc: number }>;
      }>;
    }>;
  }>(await fetchText(url, { cacheTtl: 300 }), 'postcode');

  const region = data.data?.[0];
  const slot = region?.data?.[0];
  if (!region || !slot) throw new Error(`no carbon intensity data found for postcode ${outward}`);

  return {
    summary: `Postcode ${outward} (${region.shortname}) carbon intensity is ${slot.intensity.forecast} gCO2/kWh (${slot.intensity.index}) for ${slot.from} to ${slot.to}.`,
    postcode: outward,
    region_id: region.regionid,
    shortname: region.shortname,
    dno_region: region.dnoregion,
    from: slot.from,
    to: slot.to,
    forecast_gco2_kwh: slot.intensity.forecast,
    index: slot.intensity.index,
    generation_mix: slot.generationmix,
  };
}
