import { describe, expect, it } from 'vitest';
import { Semaphore } from '../src/genie/llm.js';
import { routeFastPath } from '../src/genie/router.js';
import { appendTurn, SessionStore } from '../src/genie/state.js';

describe('Genie router fast path (R1/R2)', () => {
  it('matches exact whole-message affirm/deny/cancel/track phrases', () => {
    expect(routeFastPath('yes')).toEqual({ kind: 'affirm' });
    expect(routeFastPath('  Haan! ')).toEqual({ kind: 'affirm' });
    expect(routeFastPath('haanji')).toEqual({ kind: 'affirm' });
    expect(routeFastPath('nahi')).toEqual({ kind: 'deny' });
    expect(routeFastPath('no')).toEqual({ kind: 'deny' });
    expect(routeFastPath('cancel')).toEqual({ kind: 'cancel' });
    expect(routeFastPath('track my order')).toEqual({ kind: 'track' });
  });

  it('matches anchored "make it N" only for plain digits 1..10', () => {
    expect(routeFastPath('make it 2')).toEqual({ kind: 'set_qty', quantity: 2 });
    expect(routeFastPath('Make it 10!')).toEqual({ kind: 'set_qty', quantity: 10 });
    expect(routeFastPath('make it 0')).toBeNull();
    expect(routeFastPath('make it 11')).toBeNull();
    expect(routeFastPath('make it do')).toBeNull();
    expect(routeFastPath('make it two')).toBeNull();
  });

  it('sends compound or non-exact messages to LLM #1', () => {
    expect(routeFastPath('haan but make it 2')).toBeNull();
    expect(routeFastPath('yes please add butter naan')).toBeNull();
    expect(routeFastPath('do you have chargrilled paneer')).toBeNull();
    expect(routeFastPath('swap paneer for something milder')).toBeNull();
  });
});

describe('Genie SessionStore compaction', () => {
  it('compacts history to the last 4 turns (8 entries)', () => {
    const store = new SessionStore();
    const session = store.get('u1');
    for (let i = 0; i < 6; i++) {
      appendTurn(session, { role: 'user', text: `u-${i}` });
      appendTurn(session, { role: 'assistant', text: `a-${i}` });
    }
    expect(session.history).toHaveLength(8);
    expect(session.history[0]?.text).toBe('u-2');
    expect(session.history[7]?.text).toBe('a-5');
  });
});

describe('LLM Gateway Semaphore', () => {
  it('bounds concurrent in-flight calls', async () => {
    const sem = new Semaphore(2);
    let current = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 6 }, () =>
        sem.run(async () => {
          current++;
          peak = Math.max(peak, current);
          await new Promise((r) => setTimeout(r, 15));
          current--;
        }),
      ),
    );
    expect(peak).toBeLessThanOrEqual(2);
  });
});
