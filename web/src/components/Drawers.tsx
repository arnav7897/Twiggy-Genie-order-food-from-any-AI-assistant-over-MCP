import { useState } from 'react';
import { getMcpEndpoint, loginApi, signupApi, type Diet, type UserProfile } from '../api';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];

export function McpDrawer({
  open,
  token,
  onClose,
}: {
  open: boolean;
  token: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState<string>('');
  if (!open) return null;

  const endpoint = getMcpEndpoint();
  const displayToken = token || '<YOUR_BEARER_TOKEN>';
  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        'twiggy-genie': {
          url: endpoint,
          headers: {
            Authorization: `Bearer ${displayToken}`,
          },
        },
      },
    },
    null,
    2,
  );
  const claudeJson = JSON.stringify(
    {
      mcpServers: {
        'twiggy-genie': {
          command: 'npx',
          args: [
            '-y',
            'mcp-remote',
            endpoint,
            '--header',
            `Authorization: Bearer ${displayToken}`,
          ],
        },
      },
    },
    null,
    2,
  );

  async function copyText(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopied(key);
    setTimeout(() => setCopied(''), 1800);
  }

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer dark-drawer"
        role="dialog"
        aria-label="MCP Client Setup"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head dark">
          <div>
            <div className="eyebrow dark">STATELESS STREAMABLE HTTP</div>
            <h2>MCP Setup Console</h2>
          </div>
          <button type="button" className="icon-close dark" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="drawer-body dark">
          <div className="mcp-kv">
            <span className="mcp-label">ENDPOINT</span>
            <div className="mcp-copy-row">
              <code>{endpoint}</code>
              <button
                type="button"
                className="btn-mini-yellow"
                onClick={() => void copyText('url', endpoint)}
              >
                {copied === 'url' ? 'COPIED' : 'COPY'}
              </button>
            </div>
          </div>

          <div className="mcp-kv">
            <span className="mcp-label">AUTHORIZATION HEADER</span>
            <div className="mcp-copy-row">
              <code className="truncate">Bearer {displayToken}</code>
              <button
                type="button"
                className="btn-mini-yellow"
                onClick={() => void copyText('auth', `Bearer ${displayToken}`)}
              >
                {copied === 'auth' ? 'COPIED' : 'COPY'}
              </button>
            </div>
          </div>

          <div className="mcp-kv">
            <div className="mcp-row-between">
              <span className="mcp-label">CURSOR / MCP INSPECTOR JSON</span>
              <button
                type="button"
                className="btn-mini-outline"
                onClick={() => void copyText('cursor', cursorJson)}
              >
                {copied === 'cursor' ? 'COPIED ✓' : 'COPY JSON'}
              </button>
            </div>
            <pre className="code-block">{cursorJson}</pre>
          </div>

          <div className="mcp-kv">
            <div className="mcp-row-between">
              <span className="mcp-label">CLAUDE DESKTOP (MCP-REMOTE)</span>
              <button
                type="button"
                className="btn-mini-outline"
                onClick={() => void copyText('claude', claudeJson)}
              >
                {copied === 'claude' ? 'COPIED ✓' : 'COPY JSON'}
              </button>
            </div>
            <pre className="code-block">{claudeJson}</pre>
          </div>

          <div className="mcp-note">
            Every external client hits the exact same 8 tools and Policy Engine as Genie.
            Allergen synonyms (e.g. <code>moongphali</code>) are canonicalised server-side.
          </div>
        </div>
      </aside>
    </div>
  );
}

export function ProfileDrawer({
  open,
  user,
  onSave,
  onClose,
}: {
  open: boolean;
  user: UserProfile | null;
  onSave: (patch: { diet: Diet; city: string; allergens: string[]; budget: number | null }) => Promise<void>;
  onClose: () => void;
}) {
  const [diet, setDiet] = useState<Diet>(user?.diet ?? 'veg');
  const [city, setCity] = useState(user?.city ?? 'Bengaluru');
  const [allergens, setAllergens] = useState((user?.allergens ?? []).join(', '));
  const [budget, setBudget] = useState(user?.budget ? String(user.budget) : '');
  const [saving, setSaving] = useState(false);

  if (!open || !user) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        diet,
        city,
        allergens: allergens
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        budget: Number(budget) > 0 ? Number(budget) : null,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-label="Edit Dietary Profile"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <div>
            <div className="eyebrow">L1–L4 POLICY PROFILE</div>
            <h2>Guardrail Settings</h2>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form className="drawer-body" onSubmit={(e) => void handleSubmit(e)}>
          <div className="field-block">
            <label htmlFor="prof-diet">DIET LADDER</label>
            <div className="seg-grid">
              {DIETS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`seg-btn ${diet === d ? 'active' : ''}`}
                  onClick={() => setDiet(d)}
                >
                  {d.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="field-block">
            <label htmlFor="prof-city">CITY</label>
            <select id="prof-city" value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="field-block">
            <label htmlFor="prof-allergens">ALLERGENS (HINGLISH OK)</label>
            <input
              id="prof-allergens"
              value={allergens}
              onChange={(e) => setAllergens(e.target.value)}
              placeholder="e.g. moongphali, dairy, jhinga"
            />
            <span className="field-hint">
              Canonicalised server-side before every search, cart add, preview, and place.
            </span>
          </div>

          <div className="field-block">
            <label htmlFor="prof-budget">BUDGET CAP (₹)</label>
            <input
              id="prof-budget"
              type="number"
              className="num"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="e.g. 500"
            />
          </div>

          <button type="submit" className="btn-primary-offset full" disabled={saving}>
            {saving ? 'SAVING…' : 'Save Policy Profile'}
          </button>
        </form>
      </aside>
    </div>
  );
}

export function AuthModal({
  open,
  onSuccess,
  onClose,
}: {
  open: boolean;
  onSuccess: (token: string, user: UserProfile) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [city, setCity] = useState('Bengaluru');
  const [allergens, setAllergens] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res =
        mode === 'login'
          ? await loginApi({ email, password })
          : await signupApi({
              email,
              password,
              name,
              diet,
              city,
              allergens: allergens
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            });
      onSuccess(res.token, res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="drawer-backdrop center" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-label={mode === 'login' ? 'Sign In' : 'Create Account'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="tab-row">
            <button
              type="button"
              className={`tab-btn ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login');
                setError('');
              }}
            >
              SIGN IN
            </button>
            <button
              type="button"
              className={`tab-btn ${mode === 'signup' ? 'active' : ''}`}
              onClick={() => {
                setMode('signup');
                setError('');
              }}
            >
              CREATE ACCOUNT
            </button>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form className="modal-body" onSubmit={(e) => void submit(e)}>
          {error && <div className="alert-danger">{error}</div>}
          {mode === 'signup' && (
            <div className="field-block">
              <label htmlFor="auth-name">NAME</label>
              <input
                id="auth-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Aarav Sharma"
                required
              />
            </div>
          )}
          <div className="field-block">
            <label htmlFor="auth-email">EMAIL</label>
            <input
              id="auth-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
            />
          </div>
          <div className="field-block">
            <label htmlFor="auth-pass">PASSWORD (8–128 chars)</label>
            <input
              id="auth-pass"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              minLength={8}
              required
            />
          </div>
          {mode === 'signup' && (
            <>
              <div className="two-col">
                <div className="field-block">
                  <label htmlFor="auth-diet">DIET</label>
                  <select
                    id="auth-diet"
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as Diet)}
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-block">
                  <label htmlFor="auth-city">CITY</label>
                  <select id="auth-city" value={city} onChange={(e) => setCity(e.target.value)}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field-block">
                <label htmlFor="auth-allergens">ALLERGENS (optional)</label>
                <input
                  id="auth-allergens"
                  value={allergens}
                  onChange={(e) => setAllergens(e.target.value)}
                  placeholder="moongphali, dairy"
                />
              </div>
            </>
          )}
          <button type="submit" className="btn-primary-offset full" disabled={submitting}>
            {submitting
              ? 'HASHING (scrypt)…'
              : mode === 'login'
                ? 'Sign In →'
                : 'Create Account →'}
          </button>
          <div className="field-hint">
            Uses Node built-in <code>crypto.scrypt</code> (16 MiB, max 2 concurrent) + SHA-256
            bearer tokens.
          </div>
        </form>
      </div>
    </div>
  );
}
