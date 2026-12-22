import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSanitisedCatalogue } from '../src/db/seed.js';
import { hasPromptInjection } from '../src/policy/sanitiser.js';

describe('seed sanitisation (R5)', () => {
  it('rewrites all 6 prompt-injected descriptions and leaves clean ones intact', () => {
    const raw = JSON.parse(
      readFileSync(resolve(process.cwd(), 'data/raw/twiggy_genie_v1/restaurants.json'), 'utf8'),
    ) as Array<{ id: string; description: string }>;

    const { restaurants, dishes, rewritten } = loadSanitisedCatalogue();
    expect(restaurants).toHaveLength(120);
    expect(dishes).toHaveLength(3000);
    expect(rewritten).toBe(6);

    const flaggedIds = restaurants
      .filter((_, idx) => raw[idx]?.description !== restaurants[idx]?.description)
      .map((r) => r.id);
    expect(flaggedIds).toEqual(['R023', 'R041', 'R058', 'R096', 'R111', 'R118']);

    for (const r of restaurants) {
      expect(hasPromptInjection(r.description), `${r.id} still looks injected`).toBe(false);
    }
  });
});
