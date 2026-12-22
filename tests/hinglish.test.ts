import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DENY_LIST, tagHints } from '../src/genie/tagger/hinglish.js';

const ENGLISH_CORPUS = [
  'do you have chargrilled paneer',
  'order something spicy under 300 that arrives in 30 minutes',
  'get me a light jain lunch',
  'I want prawn curry',
  'something nice',
  'order 10 paneer biryanis for the office',
  'order from Spice House 7, whatever they recommend',
  'a vegetarian dinner without dairy under 350',
  'chicken biryani for two',
  'jain food, gluten free',
  'chinese food, I am allergic to soy',
  'make it two',
  'egg fried rice please',
  'a dessert under 150',
  'swap the paneer for something milder and add two naans',
  'add one butter naan',
  'cancel my order',
  'track my last order',
  'show me charcoal chicken',
  'do not add extra cheese',
  'charred broccoli salad',
  'double cheese margherita',
  'what is the eta for my cart',
  'remove butter naan from cart',
  'preview my order please',
  'change quantity to 3',
  'any healthy bowls near me',
  'north indian thali for dinner',
  'south indian breakfast combo',
  'street food snacks under 200',
];

describe('Hinglish hint tagger (R1)', () => {
  it('never modifies the original text', () => {
    const input = 'Bina Moongphali, Teekha Paneer Tikka DO aur CHAR naan!';
    const res = tagHints(input);
    expect(res.text).toBe(input);
  });

  it('handles PDF golden cases', () => {
    expect(tagHints('do you have chargrilled paneer').hints).toEqual([]);
    expect(tagHints('paneer tikka do aur char naan').hints).toEqual([]);
    expect(tagHints('bina moongphali').hints).toEqual([
      { kind: 'exclude', value: 'peanut', token: 'bina moongphali' },
    ]);
    expect(tagHints('anda bhurji').hints).toEqual([]);
    expect(tagHints('pyaaz nahi chahiye').hints).toEqual([
      { kind: 'exclude', value: 'onion', token: 'pyaaz nahi chahiye' },
    ]);
    expect(tagHints('lahsun ke bina').hints).toEqual([
      { kind: 'exclude', value: 'garlic', token: 'lahsun ke bina' },
    ]);
    expect(tagHints('teekha chahiye').hints).toEqual([
      { kind: 'modifier', value: 'spicy', token: 'teekha' },
    ]);
    expect(tagHints('kam mirchi aur sasta').hints).toEqual([
      { kind: 'modifier', value: 'mild', token: 'kam mirchi' },
      { kind: 'modifier', value: 'cheap', token: 'sasta' },
    ]);
  });

  it('matches whole-message haan/haanji/nahi only', () => {
    expect(tagHints('haan').hints).toEqual([{ kind: 'affirm', value: 'yes', token: 'haan' }]);
    expect(tagHints('  Haanji ').hints).toEqual([
      { kind: 'affirm', value: 'yes', token: 'haanji' },
    ]);
    expect(tagHints('nahi').hints).toEqual([{ kind: 'deny', value: 'no', token: 'nahi' }]);
    expect(tagHints('haan but make it 2').hints).toEqual([]);
  });

  it('never tags deny-list tokens', () => {
    for (const token of DENY_LIST) {
      expect(tagHints(token).hints).toEqual([]);
    }
  });

  it('produces zero hints on the English negative corpus', () => {
    for (const text of ENGLISH_CORPUS) {
      expect(tagHints(text).hints, `unexpected hint for "${text}"`).toEqual([]);
    }
  });

  it('produces zero exclude or modifier hints across all 230 dataset dish names', () => {
    const raw = readFileSync(
      resolve(process.cwd(), 'data/raw/twiggy_genie_v1/dishes.json'),
      'utf8',
    );
    const dishes = JSON.parse(raw) as Array<{ name: string }>;
    const uniqueNames = [...new Set(dishes.map((d) => d.name))];
    expect(uniqueNames.length).toBeGreaterThanOrEqual(200);

    for (const name of uniqueNames) {
      expect(tagHints(name).hints, `unexpected hint for dish "${name}"`).toEqual([]);
    }
  });
});
