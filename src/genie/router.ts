export type RouterAction =
  | { kind: 'affirm' }
  | { kind: 'deny' }
  | { kind: 'cancel' }
  | { kind: 'track' }
  | { kind: 'set_qty'; quantity: number };

const AFFIRM_SET = new Set([
  'yes',
  'y',
  'haan',
  'haanji',
  'ok',
  'okay',
  'confirm',
  'place it',
  'go ahead',
]);

const DENY_SET = new Set(['no', 'n', 'nahi', 'nope', 'stop', 'never mind', 'nevermind']);

const CANCEL_SET = new Set(['cancel', 'cancel order', 'cancel my order']);

const TRACK_SET = new Set([
  'track',
  'track order',
  'track my order',
  'where is my order',
  'order status',
]);

const MAKE_IT_QTY_RE = /^make it (\d{1,2})$/;

export function routeFastPath(rawText: string): RouterAction | null {
  const normalized = rawText
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .trim();

  if (!normalized) return null;
  if (AFFIRM_SET.has(normalized)) return { kind: 'affirm' };
  if (CANCEL_SET.has(normalized)) return { kind: 'cancel' };
  if (DENY_SET.has(normalized)) return { kind: 'deny' };
  if (TRACK_SET.has(normalized)) return { kind: 'track' };

  const match = MAKE_IT_QTY_RE.exec(normalized);
  if (match?.[1]) {
    const qty = Number.parseInt(match[1], 10);
    if (qty >= 1 && qty <= 10) {
      return { kind: 'set_qty', quantity: qty };
    }
  }

  return null;
}
