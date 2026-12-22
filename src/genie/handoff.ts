import { z } from 'zod';

export const SIMPLE_INTENTS = [
  'search',
  'add_item',
  'set_quantity',
  'remove_item',
  'track',
] as const;

export type SimpleIntent = (typeof SIMPLE_INTENTS)[number];

export const CONFIDENCE_THRESHOLD = 0.8;

const SIMPLE_SET = new Set<string>(SIMPLE_INTENTS);

const ParseResultSchema = z.object({
  intent: z.string().min(1),
  confidence: z.number().min(0).max(1),
  actions: z.array(z.unknown()),
});

export type Route = 'planner' | 'loop';

export function decideRoute(raw: unknown): Route {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return 'loop';
    }
  }

  const parsed = ParseResultSchema.safeParse(candidate);
  if (!parsed.success) return 'loop';

  const { intent, confidence, actions } = parsed.data;
  if (SIMPLE_SET.has(intent) && confidence >= CONFIDENCE_THRESHOLD && actions.length === 1) {
    return 'planner';
  }
  return 'loop';
}
