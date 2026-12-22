import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

describe('R5: genie/ import ban for domain/ and policy/', () => {
  const eslint = new ESLint();
  const badCode = "import { decideRoute } from '../genie/handoff.js';\nexport const r = decideRoute({});\n";

  it('flags genie/ import inside src/policy/', async () => {
    const [result] = await eslint.lintText(badCode, { filePath: 'src/policy/check.ts' });
    const ruleIds = (result?.messages ?? []).map((m) => m.ruleId);
    expect(ruleIds).toContain('no-restricted-imports');
  });

  it('flags genie/ import inside src/domain/', async () => {
    const [result] = await eslint.lintText(badCode, { filePath: 'src/domain/order.ts' });
    const ruleIds = (result?.messages ?? []).map((m) => m.ruleId);
    expect(ruleIds).toContain('no-restricted-imports');
  });

  it('allows genie/ import inside src/api/', async () => {
    const [result] = await eslint.lintText(badCode, { filePath: 'src/api/chat.ts' });
    const ruleIds = (result?.messages ?? []).map((m) => m.ruleId);
    expect(ruleIds).not.toContain('no-restricted-imports');
  });
});
