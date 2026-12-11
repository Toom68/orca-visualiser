import type { SpendEstimate, TokenUsage } from '../shared/contract';

export interface ModelPrice {
  input: number;
  cachedInput: number;
  output: number;
}

export interface ModelInfo {
  name: string;
  price: ModelPrice | 'free' | null;
}

export type ModelCatalog = Map<string, ModelInfo>;

export interface UsageTotalLike extends TokenUsage {
  model?: string | null;
}

export interface SpendCalculation extends SpendEstimate {
  unpricedModels: string[];
  includedModels: string[];
}

function priceValue(details: string, label: 'Input' | 'Cached input' | 'Output'): number | null {
  const escaped = label.replace(/\s+/g, '\\s+');
  const match = new RegExp(`\\$\\s*(\\d+(?:\\.\\d+)?)\\s*\\/\\s*1M\\s+${escaped}(?=\\s*(?:·|,|\\]|$))`, 'i').exec(details);
  return match?.[1] ? Number.parseFloat(match[1]) : null;
}

function parsePrice(details: string): ModelPrice | 'free' | null {
  if (/\bFree\b/i.test(details)) {
    return 'free';
  }
  const input = priceValue(details, 'Input');
  const cachedInput = priceValue(details, 'Cached input');
  const output = priceValue(details, 'Output');
  if (input === null || cachedInput === null || output === null) {
    return null;
  }
  return { input, cachedInput, output };
}

export function parseModelsList(text: string): ModelCatalog {
  const models: ModelCatalog = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^ {2}([^\s]+)\s{2,}(.+?)\s{2,}\[([^\]]+)\]\s*$/.exec(line);
    if (!match?.[1] || !match[2] || !match[3] || match[1].endsWith(':')) {
      continue;
    }
    models.set(match[1], {
      name: match[2].trim(),
      price: parsePrice(match[3]),
    });
  }
  return models;
}

export function modelLabel(id: string | null | undefined, models: ModelCatalog | null | undefined): string | null {
  if (!id) {
    return null;
  }
  return models?.get(id)?.name ?? id;
}

function usageEntries(usageByModel: Map<string, TokenUsage | null | undefined> | Record<string, TokenUsage | null | undefined> | UsageTotalLike[]): Array<[string, TokenUsage]> {
  if (usageByModel instanceof Map) {
    return [...usageByModel.entries()].filter((entry): entry is [string, TokenUsage] => Boolean(entry[1]));
  }
  if (Array.isArray(usageByModel)) {
    const merged = new Map<string, TokenUsage>();
    for (const row of usageByModel) {
      const key = row.model ?? 'unattributed';
      const existing = merged.get(key) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      existing.input += row.input;
      existing.output += row.output;
      existing.cacheRead += row.cacheRead;
      existing.cacheWrite += row.cacheWrite;
      merged.set(key, existing);
    }
    return [...merged.entries()];
  }
  return Object.entries(usageByModel).filter((entry): entry is [string, TokenUsage] => Boolean(entry[1]));
}

function hasUsage(usage: TokenUsage): boolean {
  return usage.input > 0 || usage.output > 0 || usage.cacheRead > 0 || usage.cacheWrite > 0;
}

export function estimateSpend(
  usageByModel: Map<string, TokenUsage | null | undefined> | Record<string, TokenUsage | null | undefined> | UsageTotalLike[],
  prices: ModelCatalog | null | undefined,
): SpendCalculation {
  let usd = 0;
  const unpricedModels: string[] = [];
  const includedModels: string[] = [];

  for (const [model, usage] of usageEntries(usageByModel)) {
    if (!hasUsage(usage)) {
      continue;
    }
    const price = prices?.get(model)?.price ?? null;
    if (price === 'free') {
      includedModels.push(model);
      continue;
    }
    if (!price) {
      unpricedModels.push(model);
      continue;
    }
    usd += (usage.input * price.input + usage.cacheRead * price.cachedInput + usage.cacheWrite * price.input + usage.output * price.output) / 1e6;
    includedModels.push(model);
  }

  const parts = ['token counts from Devin session logs x devin models list prices', 'cache writes billed at input price'];
  if (unpricedModels.length > 0) {
    parts.push(`${unpricedModels.length} unpriced model${unpricedModels.length === 1 ? '' : 's'} excluded`);
  }

  return {
    usd,
    estimated: true,
    basis: parts.join('; '),
    unpricedModels,
    includedModels,
  };
}
