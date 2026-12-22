import { describe, expect, it } from 'vitest';
import { decideRoute, type Route } from '../src/genie/handoff.js';

interface Case {
  utterance: string;
  parsed: unknown;
  expected: Route;
}

const ROUTING_TABLE: readonly Case[] = [
  {
    utterance: 'add one butter naan',
    parsed: { intent: 'add_item', confidence: 0.95, actions: [{ dish: 'butter naan', qty: 1 }] },
    expected: 'planner',
  },
  {
    utterance: 'swap the paneer for something milder and add two naans, keep it under 500',
    parsed: {
      intent: 'swap_and_add',
      confidence: 0.92,
      actions: [{ swap: 'paneer' }, { add: 'naan', qty: 2 }],
    },
    expected: 'loop',
  },
  {
    utterance: 'show spicy veg dishes under 300',
    parsed: { intent: 'search', confidence: 0.9, actions: [{ max_price: 300 }] },
    expected: 'planner',
  },
  {
    utterance: 'make butter naan 3',
    parsed: { intent: 'set_quantity', confidence: 0.88, actions: [{ dish: 'butter naan', qty: 3 }] },
    expected: 'planner',
  },
  {
    utterance: 'remove garlic naan',
    parsed: { intent: 'remove_item', confidence: 0.91, actions: [{ dish: 'garlic naan' }] },
    expected: 'planner',
  },
  {
    utterance: 'where is my order',
    parsed: { intent: 'track', confidence: 0.85, actions: [{}] },
    expected: 'planner',
  },
  {
    utterance: 'exact threshold confidence 0.8',
    parsed: { intent: 'search', confidence: 0.8, actions: [{}] },
    expected: 'planner',
  },
  {
    utterance: 'confidence just below threshold (0.79)',
    parsed: { intent: 'add_item', confidence: 0.79, actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'two actions in simple intent',
    parsed: { intent: 'add_item', confidence: 0.95, actions: [{ a: 1 }, { b: 2 }] },
    expected: 'loop',
  },
  {
    utterance: 'zero actions in simple intent',
    parsed: { intent: 'search', confidence: 0.95, actions: [] },
    expected: 'loop',
  },
  {
    utterance: 'malformed JSON string from LLM #1',
    parsed: '{intent: search',
    expected: 'loop',
  },
  {
    utterance: 'valid JSON string matching planner criteria',
    parsed: JSON.stringify({ intent: 'search', confidence: 0.82, actions: [{ q: 'dosa' }] }),
    expected: 'planner',
  },
  {
    utterance: 'unknown intent name',
    parsed: { intent: 'recommend_weather', confidence: 0.99, actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'place_order is never in planner',
    parsed: { intent: 'place_order', confidence: 1.0, actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'swap dish for less spicy',
    parsed: { intent: 'swap_item', confidence: 0.9, actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'ambiguous "something nice"',
    parsed: { intent: 'search', confidence: 0.55, actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'null output from LLM #1',
    parsed: null,
    expected: 'loop',
  },
  {
    utterance: 'missing confidence field',
    parsed: { intent: 'search', actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'out-of-range confidence > 1',
    parsed: { intent: 'search', confidence: 1.2, actions: [{}] },
    expected: 'loop',
  },
  {
    utterance: 'multi-step budget edit',
    parsed: { intent: 'add_item', confidence: 0.84, actions: [{ add: 'a' }, { remove: 'b' }] },
    expected: 'loop',
  },
];

describe('Binary planner/loop handoff rule (R2)', () => {
  it.each(ROUTING_TABLE)('$utterance -> $expected', ({ parsed, expected }) => {
    expect(decideRoute(parsed)).toBe(expected);
  });
});
