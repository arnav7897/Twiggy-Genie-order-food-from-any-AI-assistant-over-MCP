import { useEffect, useState } from 'react';
import {
  getMcpEndpoint,
  loginApi,
  signupApi,
  type Diet,
  type ToolTraceItem,
  type UserProfile,
} from '../api';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
const COMMON_ALLERGENS = ['peanut', 'dairy', 'gluten', 'shellfish', 'soy', 'nut'];

function formatDietLabel(d: Diet): string {
  if (d === 'veg') return 'Veg';
  if (d === 'jain') return 'Jain';
  if (d === 'eggetarian') return 'Egg';
  return 'Non-Veg';
}

export function McpDrawer({
  open,
  initialTab = 'trace',
  traces,
  token,
  sessionMode,
  onClearTraces,
  onClose,
}: {
  open: boolean;
  initialTab?: 'trace' | 'setup';
  traces: ToolTraceItem[];
  token: string;
  sessionMode: 'guest' | 'user' | 'none';
  onClearTraces?: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<'trace' | 'setup'>(initialTab);
  const [copied, setCopied] = useState<string>('');

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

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
        aria-label="MCP Trace & Client Setup"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head dark">
          <div>
            <div className="eyebrow dark">
              DEVELOPER INSPECTOR ·{' '}
              {sessionMode === 'guest'
                ? 'SANDBOX_24H'
                : sessionMode === 'user'
                  ? 'AUTHENTICATED'
                  : 'STATELESS'}
            </div>
            <h2>MCP Trace &amp; Setup</h2>
          </div>
          <button type="button" className="icon-close dark" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="dark-tabs">
          <button
            type="button"
            className={`dark-tab ${tab === 'trace' ? 'active' : ''}`}
            onClick={() => setTab('trace')}
          >
            Live Tool Trace ({traces.length})
          </button>
          <button
            type="button"
            className={`dark-tab ${tab === 'setup' ? 'active' : ''}`}
            onClick={() => setTab('setup')}
          >
            Client Setup (/mcp)
          </button>
        </div>

        <div className="drawer-body dark">
          {tab === 'trace' ? (
            <>
              <div className="mcp-row-between">
                <span className="mcp-label">IN-MEMORY &amp; REST GUARDRAIL CALLS</span>
                {traces.length > 0 && onClearTraces && (
                  <button type="button" className="btn-mini-outline" onClick={onClearTraces}>
                    Clear Log
                  </button>
                )}
              </div>

              {traces.length === 0 ? (
                <div className="trace-empty-box">
                  No tool calls recorded yet.
                  <br />
                  Ask Genie for restaurants, click <strong>View Menu</strong>, or add a dish to
                  inspect live tool arguments, policy filtering counts, and execution latency here.
                </div>
              ) : (
                <div className="trace-list-dark">
                  {traces.map((t, i) => (
                    <div
                      key={i}
                      className={`trace-entry ${t.ok === false ? 'err' : t.ok ? 'ok' : 'run'}`}
                    >
                      <div className="trace-entry-top">
                        <span className="trace-entry-tool">
                          {i + 1}. {t.tool}
                        </span>
                        <div className="trace-entry-badges">
                          {t.route && <span className="trace-route-tag">{t.route}</span>}
                          {t.duration_ms !== undefined && (
                            <span className="trace-entry-ms num">{t.duration_ms}ms</span>
                          )}
                        </div>
                      </div>
                      {t.summary && <div className="trace-entry-sum">{t.summary}</div>}
                      {t.args && Object.keys(t.args).length > 0 && (
                        <pre className="trace-args">{JSON.stringify(t.args)}</pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="mcp-kv">
                <span className="mcp-label">STREAMABLE HTTP ENDPOINT</span>
                <div className="mcp-copy-row">
                  <code>{endpoint}</code>
                  <button
                    type="button"
                    className="btn-mini-accent"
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
                    className="btn-mini-accent"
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
                External MCP clients hit the exact same 8 tools and deterministic Policy Engine as
                Genie. Hinglish synonyms like <code>moongphali</code> are canonicalised server-side.
              </div>
            </>
          )}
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

  useEffect(() => {
    if (open && user) {
      setDiet(user.diet);
      setCity(user.city);
      setAllergens((user.allergens ?? []).join(', '));
      setBudget(user.budget ? String(user.budget) : '');
    }
  }, [open, user]);

  if (!open || !user) return null;

  function toggleAllergenChip(item: string) {
    const parts = allergens
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const next = parts.includes(item) ? parts.filter((p) => p !== item) : [...parts, item];
    setAllergens(next.join(', '));
  }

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

  const activeList = allergens
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside
        className="drawer"
        role="dialog"
        aria-label="Edit Dietary Guardrails"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <div>
            <div className="eyebrow">DETERMINISTIC POLICY PROFILE</div>
            <h2>Dietary &amp; Budget Guardrails</h2>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form className="drawer-body" onSubmit={(e) => void handleSubmit(e)}>
          <div className="field-block">
            <label>Dietary Preference</label>
            <div className="seg-grid">
              {DIETS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`seg-btn ${diet === d ? 'active' : ''}`}
                  onClick={() => setDiet(d)}
                >
                  {formatDietLabel(d)}
                </button>
              ))}
            </div>
          </div>

          <div className="field-block">
            <label htmlFor="prof-city">Delivery City</label>
            <select id="prof-city" value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="field-block">
            <label htmlFor="prof-allergens">Allergens to Block (English or Hinglish)</label>
            <div className="allergen-chip-row">
              {COMMON_ALLERGENS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`allergen-toggle ${activeList.includes(a) ? 'active' : ''}`}
                  onClick={() => toggleAllergenChip(a)}
                >
                  {activeList.includes(a) ? `✓ No ${a}` : `+ ${a}`}
                </button>
              ))}
            </div>
            <input
              id="prof-allergens"
              value={allergens}
              onChange={(e) => setAllergens(e.target.value)}
              placeholder="e.g. moongphali, dairy, jhinga"
            />
            <span className="field-hint">
              Enforced below the tool boundary on every search, menu load, cart add, and checkout.
            </span>
          </div>

          <div className="field-block">
            <label htmlFor="prof-budget">Target Order Budget (₹)</label>
            <input
              id="prof-budget"
              type="number"
              className="num"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="e.g. 500"
            />
          </div>

          <button type="submit" className="btn-primary full" disabled={saving}>
            {saving ? 'Saving Guardrails…' : 'Save Guardrails'}
          </button>
        </form>
      </aside>
    </div>
  );
}

export function AuthModal({
  open,
  onSuccess,
  onContinueGuest,
  launchingGuest = false,
  isAlreadyGuest = false,
  onClose,
}: {
  open: boolean;
  onSuccess: (token: string, user: UserProfile) => void;
  onContinueGuest: () => void;
  launchingGuest?: boolean;
  isAlreadyGuest?: boolean;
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
        aria-modal="true"
        aria-label={mode === 'login' ? 'Sign In' : 'Create Account'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div className="tab-pill-group" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={`tab-pill ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login');
                setError('');
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              className={`tab-pill ${mode === 'signup' ? 'active' : ''}`}
              onClick={() => {
                setMode('signup');
                setError('');
              }}
            >
              Create Account
            </button>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="modal-body">
          <div className="auth-hero">
            <span className="brand-mini-badge">
              <span className="brand-tg">TG</span> Twiggy // Genie
            </span>
            <h2>
              {mode === 'login' ? 'Welcome back to Twiggy Genie' : 'Create your Twiggy Genie account'}
            </h2>
            <p>
              Save your dietary guardrails, Hinglish allergen filters, delivery city, and order
              history across sessions.
            </p>
          </div>

          <form className="auth-form" onSubmit={(e) => void submit(e)}>
            {error && <div className="alert-danger">{error}</div>}

            {mode === 'signup' && (
              <div className="two-col">
                <div className="field-block">
                  <label htmlFor="auth-name">Full Name</label>
                  <input
                    id="auth-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Aarav Sharma"
                    required
                  />
                </div>
                <div className="field-block">
                  <label htmlFor="auth-city">Delivery City</label>
                  <select id="auth-city" value={city} onChange={(e) => setCity(e.target.value)}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="field-block">
              <label htmlFor="auth-email">Email Address</label>
              <input
                id="auth-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@domain.in"
                required
              />
            </div>

            <div className="field-block">
              <label htmlFor="auth-pass">Password (8+ characters)</label>
              <input
                id="auth-pass"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                minLength={8}
                required
              />
            </div>

            {mode === 'signup' && (
              <>
                <div className="field-block">
                  <label>Dietary Guardrail</label>
                  <div className="seg-grid">
                    {DIETS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        className={`seg-btn ${diet === d ? 'active' : ''}`}
                        onClick={() => setDiet(d)}
                      >
                        {formatDietLabel(d)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field-block">
                  <label htmlFor="auth-allergens">Hinglish Allergens (optional)</label>
                  <input
                    id="auth-allergens"
                    value={allergens}
                    onChange={(e) => setAllergens(e.target.value)}
                    placeholder="e.g. moongphali, dairy, jhinga"
                  />
                </div>
              </>
            )}

            <button type="submit" className="btn-primary full" disabled={submitting}>
              {submitting
                ? 'Authenticating…'
                : mode === 'login'
                  ? 'Sign In to Twiggy Genie'
                  : 'Create Account →'}
            </button>
          </form>

          <div className="auth-divider">
            <span>OR TEST INSTANTLY</span>
          </div>

          <div className="guest-sandbox-card">
            <div className="guest-sandbox-top">
              <strong>Guest Sandbox Mode</strong>
              <span className="token-24h-badge">24h Synthetic Bearer Token</span>
            </div>
            <p>
              Explore all 120 restaurants, Hinglish chat, and deterministic MCP guardrails
              immediately with zero signup.
            </p>
            <button
              type="button"
              className="btn-secondary full"
              disabled={launchingGuest}
              onClick={() => {
                if (isAlreadyGuest) {
                  onClose();
                } else {
                  onClose();
                  onContinueGuest();
                }
              }}
            >
              {isAlreadyGuest
                ? 'Continue Current Guest Sandbox'
                : launchingGuest
                  ? 'Starting Guest Sandbox…'
                  : 'Continue as Guest Sandbox →'}
            </button>
          </div>

          <div className="auth-foot-note">
            Protected with <code>crypto.scrypt</code> password hashing &amp; server-side policy
            enforcement.
          </div>
        </div>
      </div>
    </div>
  );
}

export function ExitConfirmModal({
  open,
  itemCount,
  subtotal,
  onCancel,
  onConfirmExit,
}: {
  open: boolean;
  itemCount: number;
  subtotal: number;
  onCancel: () => void;
  onConfirmExit: () => void;
}) {
  if (!open) return null;

  return (
    <div className="drawer-backdrop center" onClick={onCancel}>
      <div
        className="modal-card compact"
        role="dialog"
        aria-modal="true"
        aria-label="Exit workspace confirmation"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-body">
          <h2 className="confirm-title">Leave ordering workspace?</h2>
          <p className="confirm-copy">
            You currently have <strong>{itemCount} item{itemCount === 1 ? '' : 's'}</strong> (
            <strong className="num">₹{subtotal}</strong>) in your cart. Exiting will end this
            session view and take you back to the home screen.
          </p>
          <div className="confirm-actions">
            <button type="button" className="btn-secondary" onClick={onCancel}>
              Stay in Workspace
            </button>
            <button type="button" className="btn-danger" onClick={onConfirmExit}>
              Exit to Home
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
