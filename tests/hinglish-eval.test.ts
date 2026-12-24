import { describe, expect, it } from 'vitest';
import { routeFastPath } from '../src/genie/router.js';
import { tagHints } from '../src/genie/tagger/hinglish.js';

const HINGLISH_EVAL_INTENTS = [
  { text: 'teekha veg bina moongphali', expectedHints: ['modifier:spicy', 'exclude:peanut'] },
  { text: 'kam mirchi wala kuch dikhao', expectedHints: ['modifier:mild'] },
  { text: 'sasta aur jaldi dinner', expectedHints: ['modifier:cheap', 'modifier:fast'] },
  { text: 'pyaaz nahi chahiye', expectedHints: ['exclude:onion'] },
  { text: 'lahsun ke bina', expectedHints: ['exclude:garlic'] },
  { text: 'paneer tikka do aur char naan', expectedHints: [] },
  { text: 'haan', expectedHints: ['affirm:yes'], fastPath: 'affirm' },
  { text: 'nahi', expectedHints: ['deny:no'], fastPath: 'deny' },
];

describe('Bonus 1: 8 measured Hinglish eval intents', () => {
  it.each(HINGLISH_EVAL_INTENTS)('$text', ({ text, expectedHints, fastPath }) => {
    const res = tagHints(text);
    expect(res.text).toBe(text); // R1: untouched original text
    const actual = res.hints.map((h) => `${h.kind}:${h.value}`).sort();
    expect(actual).toEqual([...expectedHints].sort());
    if (fastPath) {
      expect(routeFastPath(text)?.kind).toBe(fastPath);
    } else {
      expect(routeFastPath(text)).toBeNull();
    }
  });
});
