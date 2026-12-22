export type Hint =
  | { kind: 'modifier'; value: 'spicy' | 'mild' | 'cheap' | 'fast'; token: string }
  | { kind: 'exclude'; value: 'peanut' | 'onion' | 'garlic' | 'egg'; token: string }
  | { kind: 'affirm'; value: 'yes'; token: string }
  | { kind: 'deny'; value: 'no'; token: string };

export interface TagResult {
  text: string;
  hints: Hint[];
}

export const DENY_LIST = [
  'do',
  'teen',
  'char',
  'paanch',
  'ek',
  'ha',
  'ji',
  'aur',
  'kar',
] as const;

const MODIFIERS: ReadonlyArray<readonly [string, 'spicy' | 'mild' | 'cheap' | 'fast']> = [
  ['kam mirchi', 'mild'],
  ['teekha', 'spicy'],
  ['tikha', 'spicy'],
  ['sasta', 'cheap'],
  ['jaldi', 'fast'],
];

const INGREDIENTS: ReadonlyArray<readonly [string, 'peanut' | 'onion' | 'garlic' | 'egg']> = [
  ['moongphali', 'peanut'],
  ['pyaaz', 'onion'],
  ['lahsun', 'garlic'],
  ['anda', 'egg'],
];

const WHOLE_MESSAGE_RESPONSES: Record<string, Hint> = {
  haan: { kind: 'affirm', value: 'yes', token: 'haan' },
  haanji: { kind: 'affirm', value: 'yes', token: 'haanji' },
  nahi: { kind: 'deny', value: 'no', token: 'nahi' },
};

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWholePhraseRegex(phrase: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(phrase)}(?![\\p{L}\\p{N}])`, 'gu');
}

interface PatternSpec {
  phrase: string;
  regex: RegExp;
  hint: Hint;
}

const PATTERNS: readonly PatternSpec[] = [
  ...INGREDIENTS.flatMap(([noun, value]): PatternSpec[] => {
    const phrases = [`bina ${noun}`, `${noun} ke bina`, `${noun} nahi chahiye`];
    return phrases.map((phrase) => ({
      phrase,
      regex: buildWholePhraseRegex(phrase),
      hint: { kind: 'exclude', value, token: phrase },
    }));
  }),
  ...MODIFIERS.map(([phrase, value]): PatternSpec => ({
    phrase,
    regex: buildWholePhraseRegex(phrase),
    hint: { kind: 'modifier', value, token: phrase },
  })),
].sort((a, b) => b.phrase.length - a.phrase.length);

export function tagHints(text: string): TagResult {
  const normalized = text.normalize('NFKC').toLowerCase();
  const trimmed = normalized.trim();
  const whole = WHOLE_MESSAGE_RESPONSES[trimmed];
  if (whole) {
    return { text, hints: [whole] };
  }

  const occupied: Array<[number, number]> = [];
  const hints: Hint[] = [];

  for (const spec of PATTERNS) {
    spec.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = spec.regex.exec(normalized)) !== null) {
      const start = match.index;
      const end = start + match[0].length;
      const overlaps = occupied.some(([s, e]) => start < e && end > s);
      if (!overlaps) {
        occupied.push([start, end]);
        hints.push(spec.hint);
      }
    }
  }

  return { text, hints };
}
