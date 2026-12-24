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
        aria-label="MCP Trace and Setup"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head dark">
          <div>
            <h2>MCP trace and setup</h2>
            <p className="drawer-sub dark">
              {sessionMode === 'guest'
                ? 'Guest sandbox session'
                : sessionMode === 'user'
                  ? 'Authenticated session'
                  : 'Stateless endpoint'}
            </p>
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
            Tool trace ({traces.length})
          </button>
          <button
            type="button"
            className={`dark-tab ${tab === 'setup' ? 'active' : ''}`}
            onClick={() => setTab('setup')}
          >
            Client setup
          </button>
        </div>

        <div className="drawer-body dark">
          {tab === 'trace' ? (
            <>
              <div className="mcp-row-between">
                <span className="mcp-label">Recent tool calls</span>
                {traces.length > 0 && onClearTraces && (
                  <button type="button" className="btn-mini-outline" onClick={onClearTraces}>
                    Clear
                  </button>
                )}
              </div>

              {traces.length === 0 ? (
                <div className="trace-empty-box">
                  No tool calls yet. Search for restaurants or open a menu to see tool arguments,
                  latency, and filtered counts here.
                </div>
              ) : (
                <div className="trace-list-dark">
                  {traces.map((t, i) => (
                    <div
                      key={i}
                      className={`trace-entry ${t.ok === false ? 'err' : t.ok ? 'ok' : 'run'}`}
                    >
                      <div className="trace-entry-top">
                        <code className="trace-entry-tool">{t.tool}</code>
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
                <span className="mcp-label">Endpoint</span>
                <div className="mcp-copy-row">
                  <code className="truncate">{endpoint}</code>
                  <button
                    type="button"
                    className="btn-mini-outline"
                    onClick={() => void copyText('url', endpoint)}
                  >
                    {copied === 'url' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              <div className="mcp-kv">
                <span className="mcp-label">Authorization header</span>
                <div className="mcp-copy-row">
                  <code className="truncate">Bearer {displayToken}</code>
                  <button
                    type="button"
                    className="btn-mini-outline"
                    onClick={() => void copyText('auth', `Bearer ${displayToken}`)}
                  >
                    {copied === 'auth' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              <div className="mcp-kv">
                <div className="mcp-row-between">
                  <span className="mcp-label">Cursor and MCP Inspector JSON</span>
                  <button
                    type="button"
                    className="btn-mini-outline"
                    onClick={() => void copyText('cursor', cursorJson)}
                  >
                    {copied === 'cursor' ? 'Copied' : 'Copy JSON'}
                  </button>
                </div>
                <pre className="code-block">{cursorJson}</pre>
              </div>

              <div className="mcp-kv">
                <div className="mcp-row-between">
                  <span className="mcp-label">Claude Desktop (mcp-remote)</span>
                  <button
                    type="button"
                    className="btn-mini-outline"
                    onClick={() => void copyText('claude', claudeJson)}
                  >
                    {copied === 'claude' ? 'Copied' : 'Copy JSON'}
                  </button>
                </div>
                <pre className="code-block">{claudeJson}</pre>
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
        aria-label="Profile and Guardrails"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="drawer-head">
          <div>
            <h2>Profile and guardrails</h2>
            {user.email && <p className="drawer-sub">{user.email}</p>}
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <form className="drawer-body" onSubmit={(e) => void handleSubmit(e)}>
          <div className="field-block">
            <label>Diet</label>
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
            <label htmlFor="prof-city">City</label>
            <select id="prof-city" value={city} onChange={(e) => setCity(e.target.value)}>
              {CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="field-block">
            <label htmlFor="prof-allergens">Allergens</label>
            <div className="allergen-chip-row">
              {COMMON_ALLERGENS.map((a) => (
                <button
                  key={a}
                  type="button"
                  className={`allergen-toggle ${activeList.includes(a) ? 'active' : ''}`}
                  onClick={() => toggleAllergenChip(a)}
                >
                  {activeList.includes(a) ? `No ${a}` : a}
                </button>
              ))}
            </div>
            <input
              id="prof-allergens"
              value={allergens}
              onChange={(e) => setAllergens(e.target.value)}
              placeholder="moongphali, dairy, jhinga"
            />
          </div>

          <div className="field-block">
            <label htmlFor="prof-budget">Budget (₹)</label>
            <input
              id="prof-budget"
              type="number"
              className="num"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="500"
            />
          </div>

          <button type="submit" className="btn-primary full" disabled={saving}>
            {saving ? 'Saving...' : 'Save profile'}
          </button>
        </form>
      </aside>
    </div>
  );
}

export function AuthModal({
  open,
  initialMode = 'login',
  onSuccess,
  onContinueGuest,
  launchingGuest = false,
  isAlreadyGuest = false,
  onClose,
}: {
  open: boolean;
  initialMode?: 'login' | 'signup';
  onSuccess: (token: string, user: UserProfile) => void;
  onContinueGuest: () => void;
  launchingGuest?: boolean;
  isAlreadyGuest?: boolean;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'login' | 'signup'>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [city, setCity] = useState('Bengaluru');
  const [allergens, setAllergens] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setError('');
    }
  }, [open, initialMode]);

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
      setError(err instanceof Error ? err.message : 'Authentication failed. Check your credentials and try again.');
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
        aria-label={mode === 'login' ? 'Sign in' : 'Create account'}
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
              Sign in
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
              Create account
            </button>
          </div>
          <button type="button" className="icon-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="modal-body">
          <div className="auth-hero">
            <h2>{mode === 'login' ? 'Sign in to Twiggy Genie' : 'Create an account'}</h2>
            <p>Save your diet, allergens, city, and order history across sessions.</p>
          </div>

          <form className="auth-form" onSubmit={(e) => void submit(e)}>
            {error && <div className="alert-danger">{error}</div>}

            {mode === 'signup' && (
              <div className="two-col">
                <div className="field-block">
                  <label htmlFor="auth-name">Name</label>
                  <input
                    id="auth-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Aarav Sharma"
                    required
                  />
                </div>
                <div className="field-block">
                  <label htmlFor="auth-city">City</label>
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
              <label htmlFor="auth-email">Email</label>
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
              <label htmlFor="auth-pass">Password</label>
              <input
                id="auth-pass"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="8 or more characters"
                minLength={8}
                required
              />
            </div>

            {mode === 'signup' && (
              <>
                <div className="field-block">
                  <label>Diet</label>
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
                  <label htmlFor="auth-allergens">Allergens (optional)</label>
                  <input
                    id="auth-allergens"
                    value={allergens}
                    onChange={(e) => setAllergens(e.target.value)}
                    placeholder="moongphali, dairy"
                  />
                </div>
              </>
            )}

            <button type="submit" className="btn-primary full" disabled={submitting}>
              {submitting ? 'Working...' : mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <div className="auth-divider">
            <span>or</span>
          </div>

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
              ? 'Continue guest sandbox'
              : launchingGuest
                ? 'Starting sandbox...'
                : 'Continue as guest sandbox (24h)'}
          </button>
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
            You have <strong>{itemCount} item{itemCount === 1 ? '' : 's'}</strong> (
            <strong className="num">₹{subtotal}</strong>) in your cart. Exiting clears this session
            view and returns to the landing page.
          </p>
          <div className="confirm-actions">
            <button type="button" className="btn-secondary sm" onClick={onCancel}>
              Stay
            </button>
            <button type="button" className="btn-danger sm" onClick={onConfirmExit}>
              Exit to home
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
