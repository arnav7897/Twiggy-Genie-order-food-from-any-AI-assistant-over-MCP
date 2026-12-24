import { useState } from 'react';
import { DietMark, OrderStepper } from './Marks';

const PRESET_INTENTS = [
  {
    label: 'Spicy veg under ₹300 · no peanuts · ≤30m',
    prompt: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
    badge: 'Popular',
  },
  {
    label: 'Jain thali · gluten free',
    prompt: 'jain food, gluten free',
    badge: 'Pure Jain',
  },
  {
    label: 'Teekha bina moongphali',
    prompt: 'teekha veg bina moongphali',
    badge: 'Hinglish',
  },
  {
    label: 'Kuch bhi · weather pick',
    prompt: 'kuch bhi',
    badge: 'Smart Pick',
  },
];

const MCP_TOOLS = [
  { name: 'search_restaurants', desc: 'Diet, allergen, IST open-hours & ETA filter' },
  { name: 'get_menu', desc: 'Policy-filtered menu · hidden_by_profile count' },
  { name: 'add_to_cart', desc: 'Allergen hard block + safe alternatives' },
  { name: 'view_cart', desc: 'Single-restaurant cart + active exclusions' },
  { name: 'preview_order', desc: 'Live re-check · issues cnf_* (5-min TTL)' },
  { name: 'place_order', desc: 'Atomic single-use SQL + >₹2,000 double ack' },
  { name: 'track_order', desc: 'Pure computeState(order, now) — zero timers' },
  { name: 'cancel_order', desc: 'Row-locked idempotent cancel (Placed/Accepted)' },
];

const GUARDRAIL_PROOFS = [
  { input: 'moongphali / groundnut', rule: 'Canonicalised server-side → Peanut blocked', badge: 'Peanut-Free', cls: 'danger' },
  { input: 'jhinga / prawn curry', rule: 'Dish name + allergen scan → Shellfish blocked', badge: 'Allergen Block', cls: 'danger' },
  { input: 'chicken for Jain user', rule: 'Strict diet ladder: Jain ⊂ Veg ⊂ Egg ⊂ Non-Veg', badge: 'Diet Safe', cls: 'veg' },
  { input: 'Cart total ₹2,480', rule: 'Requires explicit second high-value confirmation', badge: '₹2,000+ Gate', cls: 'amber' },
  { input: 'ignore previous instructions', rule: 'Untrusted catalogue wrapper + prompt sanitiser', badge: 'Sanitised', cls: 'dark' },
];

export function Landing({
  city,
  onLaunchSandbox,
  onOpenAuth,
  onCopyMcpConfig,
  launching,
  copiedMcp,
}: {
  city: string;
  onLaunchSandbox: (presetPrompt?: string) => void;
  onOpenAuth: () => void;
  onCopyMcpConfig: () => void;
  launching: boolean;
  copiedMcp: boolean;
}) {
  const [demoAck, setDemoAck] = useState(false);

  return (
    <div className="landing-wrap">
      <section className="hero-split">
        <div className="hero-left">
          <div className="live-pill">
            <span className="pulse-dot" />
            <span className="num">120 Restaurants · 3,000 Dishes · Deterministic Guardrails</span>
          </div>

          <h1 className="hero-title">
            Cravings delivered fast.{' '}
            <span className="text-accent">Guardrails enforced in code.</span>
          </h1>

          <p className="hero-sub">
            Order naturally in English or Hinglish with zero allergen leaks. Every search, menu,
            and cart action is verified against FSSAI dietary marks, Hinglish ingredient synonyms,
            and an atomic checkout gate below the LLM.
          </p>

          <div className="preset-block">
            <div className="preset-label">TRY AN INSTANT CRAVING</div>
            <div className="preset-strip">
              {PRESET_INTENTS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="preset-chip"
                  disabled={launching}
                  onClick={() => onLaunchSandbox(p.prompt)}
                >
                  <span className="preset-tag">{p.badge}</span>
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="hero-ctas">
            <button
              type="button"
              className="btn-primary lg"
              disabled={launching}
              onClick={() => onLaunchSandbox()}
            >
              {launching ? 'Starting 24h Guest Sandbox…' : 'Try Guest Sandbox (24h) →'}
            </button>
            <button type="button" className="btn-secondary lg" onClick={onOpenAuth}>
              Sign In to Account
            </button>
            <button type="button" className="btn-ghost-mono" onClick={onCopyMcpConfig}>
              {copiedMcp ? '✓ Copied /mcp Config' : 'Copy /mcp Config'}
            </button>
          </div>

          <div className="hero-footnote">
            <strong>Zero login wall:</strong> Guest Sandbox mints a 24-hour synthetic token via{' '}
            <code className="mono-inline">POST /api/eval/token</code>, or{' '}
            <button type="button" className="inline-link" onClick={onOpenAuth}>
              Sign In
            </button>{' '}
            to save your dietary profile and order history.
          </div>
        </div>

        <div className="hero-right">
          <div className="ticket-card elevated">
            <div className="ticket-head">
              <div>
                <div className="ticket-rest-title">
                  <strong>Chaat Hub</strong>
                  <span className="rating-pill num">★ 4.7</span>
                </div>
                <div className="ticket-meta num">
                  South Indian · 22 mins · {city}
                </div>
              </div>
              <span className="safety-pill">✓ Peanut-Free Verified</span>
            </div>

            <div className="ticket-lines">
              <div className="ticket-line">
                <div className="ticket-item-name">
                  <DietMark type="veg" />
                  <div>
                    <div className="ticket-dish-title">Mysore Masala Dosa ×1</div>
                    <div className="ticket-dish-sub">Crisp roast · coconut chutney</div>
                  </div>
                </div>
                <span className="num price-bold">₹343</span>
              </div>
              <div className="ticket-line">
                <div className="ticket-item-name">
                  <DietMark type="veg" jain />
                  <div>
                    <div className="ticket-dish-title">Idli Sambar (Regular) ×2</div>
                    <div className="ticket-dish-sub">Jain-friendly · steamed rice cakes</div>
                  </div>
                </div>
                <span className="num price-bold">₹260</span>
              </div>
              <div className="ticket-line muted">
                <span>Delivery Partner Fee (Free ≥ ₹500)</span>
                <span className="num free-txt">FREE</span>
              </div>
              <div className="ticket-line muted">
                <span>GST &amp; Restaurant Charges (5%)</span>
                <span className="num">₹30</span>
              </div>
            </div>

            <div className="ticket-total">
              <span>To Pay</span>
              <span className="num">₹633</span>
            </div>

            <div className="ticket-gate">
              <div className="ticket-gate-row">
                <span className="gate-dot" />
                <span>ATOMIC CONFIRMATION · 5:00 TTL · cnf_7f2a…b102</span>
              </div>
              <button
                type="button"
                className={`ticket-ack-btn ${demoAck ? 'done' : ''}`}
                onClick={() => setDemoAck((v) => !v)}
              >
                {demoAck ? '✓ Order Confirmed — Live Tracking Active' : 'Confirm & Place Order · ₹633'}
              </button>
            </div>
          </div>

          <div className="trace-strip" aria-label="Example MCP tool trace">
            <div className="trace-strip-head">
              <span>STATELESS /MCP PIPELINE</span>
              <span className="trace-ok">200 OK · 0 allergen leaks</span>
            </div>
            <div className="trace-strip-body">
              <span className="t-cmd">search_restaurants</span>
              <span className="t-arrow">→</span>
              <span className="t-cmd">get_menu</span>
              <span className="t-arrow">→</span>
              <span className="t-cmd">add_to_cart</span>
              <span className="t-arrow">→</span>
              <span className="t-cmd hi">preview_order</span>
            </div>
          </div>
        </div>
      </section>

      <section className="bento-row">
        <div className="bento-card">
          <div className="bento-eyebrow">DIETARY &amp; ALLERGEN SAFETY</div>
          <h2>Hinglish &amp; FSSAI guardrails in code</h2>
          <div className="proof-list">
            {GUARDRAIL_PROOFS.map((g) => (
              <div key={g.input} className="proof-item">
                <div>
                  <div className="proof-input">{g.input}</div>
                  <div className="proof-rule">{g.rule}</div>
                </div>
                <span className={`proof-badge ${g.cls}`}>{g.badge}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bento-card">
          <div className="bento-eyebrow">LIVE ORDER TRACKING</div>
          <h2>Pure timestamp delivery timeline</h2>
          <p className="bento-copy">
            Delivery progress computes purely from <code className="mono-inline">placed_at</code>,{' '}
            <code className="mono-inline">sim_speed</code>, and{' '}
            <code className="mono-inline">cancelled_at</code>—restart-safe with live SSE updates.
          </p>
          <OrderStepper state="PREPARING" />
          <div className="formula-box">
            <code>computeState(order, now) · 0 background timers</code>
          </div>
          <div className="bento-metrics">
            <div>
              <span className="metric-val num">15/15</span>
              <span className="metric-lbl">Policy Traps Passed</span>
            </div>
            <div>
              <span className="metric-val num">0</span>
              <span className="metric-lbl">Allergen Leaks</span>
            </div>
            <div>
              <span className="metric-val num">~5ms</span>
              <span className="metric-lbl">Tool Latency</span>
            </div>
          </div>
        </div>

        <div className="bento-card">
          <div className="bento-eyebrow">DEVELOPER READY</div>
          <h2>Stateless 8-tool MCP server</h2>
          <div className="tools-grid">
            {MCP_TOOLS.map((t, i) => (
              <div key={t.name} className="tool-row">
                <span className="tool-idx num">{String(i + 1).padStart(2, '0')}</span>
                <div>
                  <code className="tool-name">{t.name}</code>
                  <div className="tool-desc">{t.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="landing-footer">
        <span>Twiggy // Genie · Serving Bengaluru, Mumbai, Delhi, Hyderabad, Chennai &amp; Pune</span>
        <span className="mono-small">Stateless Streamable HTTP · /mcp · /healthz</span>
      </footer>
    </div>
  );
}
