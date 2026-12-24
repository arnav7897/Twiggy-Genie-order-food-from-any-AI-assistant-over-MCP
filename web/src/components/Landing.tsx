import { useState } from 'react';
import { DietMark, OrderStepper } from './Marks';

const PRESET_INTENTS = [
  {
    label: 'Spicy veg under ₹300, no peanuts',
    prompt: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
  },
  {
    label: 'Jain thali, gluten free',
    prompt: 'jain food, gluten free',
  },
  {
    label: 'Teekha bina moongphali',
    prompt: 'teekha veg bina moongphali',
  },
  {
    label: 'Kuch bhi',
    prompt: 'kuch bhi',
  },
];

const MCP_TOOLS = [
  { name: 'search_restaurants', desc: 'Diet, allergen, IST open hours and ETA filter' },
  { name: 'get_menu', desc: 'Policy-filtered menu with hidden count' },
  { name: 'add_to_cart', desc: 'Hard allergen block with safe alternatives' },
  { name: 'view_cart', desc: 'Single-restaurant cart and active exclusions' },
  { name: 'preview_order', desc: 'Live re-check, issues 5-minute confirmation ID' },
  { name: 'place_order', desc: 'Single-use SQL checkout with >₹2,000 double check' },
  { name: 'track_order', desc: 'Timestamp state computed on read' },
  { name: 'cancel_order', desc: 'Allowed in Placed or Accepted state' },
];

const GUARDRAIL_PROOFS = [
  { input: 'moongphali / groundnut', rule: 'Canonicalised to peanut and blocked', badge: 'Peanut', cls: 'danger' },
  { input: 'jhinga / prawn curry', rule: 'Matched on name and allergen tags', badge: 'Shellfish', cls: 'danger' },
  { input: 'Chicken on Jain profile', rule: 'Strict ladder: Jain, Veg, Egg, Non-Veg', badge: 'Diet block', cls: 'danger' },
  { input: 'Cart total ₹2,480', rule: 'Requires second confirmation before placing', badge: 'Over ₹2,000', cls: 'amber' },
];

export function Landing({
  city,
  onLaunchSandbox,
  onOpenAuth,
  onOpenMcpSetup,
  launching,
}: {
  city: string;
  onLaunchSandbox: (presetPrompt?: string) => void;
  onOpenAuth: () => void;
  onOpenMcpSetup: () => void;
  launching: boolean;
}) {
  const [demoAck, setDemoAck] = useState(false);

  return (
    <div className="landing-wrap">
      <section className="hero-split">
        <div className="hero-left">
          <h1 className="hero-title">
            Food ordering with guardrails enforced in code
          </h1>

          <p className="hero-sub">
            Order in English or Hinglish across 120 restaurants and 3,000 dishes. Every search,
            menu, and cart mutation is checked against dietary rules, Hinglish allergen synonyms,
            and an atomic confirmation gate below the LLM.
          </p>

          <div className="hero-ctas">
            <button
              type="button"
              className="btn-primary lg"
              disabled={launching}
              onClick={() => onLaunchSandbox()}
            >
              {launching ? 'Starting sandbox...' : 'Launch guest sandbox'}
            </button>
            <button type="button" className="btn-secondary lg" onClick={onOpenAuth}>
              Sign in
            </button>
          </div>

          <div className="preset-block">
            <div className="preset-label">Try a preset prompt</div>
            <div className="preset-strip">
              {PRESET_INTENTS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="preset-chip"
                  disabled={launching}
                  onClick={() => onLaunchSandbox(p.prompt)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="hero-footnote">
            Guest sandbox creates a 24-hour synthetic token via{' '}
            <code className="mono-inline">POST /api/eval/token</code>. Connect any external client
            from{' '}
            <button type="button" className="inline-link" onClick={onOpenMcpSetup}>
              MCP Setup
            </button>
            .
          </div>
        </div>

        <div className="hero-right">
          <div className="ticket-card">
            <div className="ticket-head">
              <div>
                <div className="ticket-rest-title">
                  <strong>Chaat Hub</strong>
                  <span className="rating-text num">4.7</span>
                </div>
                <div className="ticket-meta num">
                  South Indian · 22 mins · {city}
                </div>
              </div>
              <span className="exception-badge veg">Peanut-free</span>
            </div>

            <div className="ticket-lines">
              <div className="ticket-line">
                <div className="ticket-item-name">
                  <DietMark type="veg" />
                  <div>
                    <div className="ticket-dish-title">Mysore Masala Dosa × 1</div>
                    <div className="ticket-dish-sub">Coconut chutney</div>
                  </div>
                </div>
                <span className="num price-bold">₹343</span>
              </div>
              <div className="ticket-line">
                <div className="ticket-item-name">
                  <DietMark type="veg" jain />
                  <div>
                    <div className="ticket-dish-title">Idli Sambar × 2</div>
                    <div className="ticket-dish-sub">Jain-friendly</div>
                  </div>
                </div>
                <span className="num price-bold">₹260</span>
              </div>
              <div className="ticket-line muted">
                <span>Delivery fee (free at ₹500)</span>
                <span className="num free-txt">Free</span>
              </div>
              <div className="ticket-line muted">
                <span>GST (5%)</span>
                <span className="num">₹30</span>
              </div>
            </div>

            <div className="ticket-total">
              <span>Total</span>
              <span className="num">₹633</span>
            </div>

            <div className="ticket-gate-meta">
              <code className="mono-id">cnf_7f2a9c4e</code>
              <span>5:00 TTL</span>
            </div>

            <button
              type="button"
              className={`ticket-ack-btn ${demoAck ? 'done' : ''}`}
              onClick={() => setDemoAck((v) => !v)}
            >
              {demoAck ? 'Order confirmed' : 'Confirm order'}
            </button>
          </div>
        </div>
      </section>

      <section className="bento-row">
        <div className="bento-card">
          <h2>Guardrails enforced below the tool boundary</h2>
          <div className="proof-list">
            {GUARDRAIL_PROOFS.map((g) => (
              <div key={g.input} className="proof-item">
                <div>
                  <div className="proof-input">{g.input}</div>
                  <div className="proof-rule">{g.rule}</div>
                </div>
                <span className={`exception-badge ${g.cls}`}>{g.badge}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bento-card">
          <h2>Timestamp-driven order tracking</h2>
          <p className="bento-copy">
            Order status is computed on read from <code className="mono-inline">placed_at</code>,{' '}
            <code className="mono-inline">sim_speed</code>, and{' '}
            <code className="mono-inline">cancelled_at</code>, with live SSE updates.
          </p>
          <OrderStepper state="PREPARING" />
          <div className="bento-metrics">
            <div>
              <span className="metric-val num">15/15</span>
              <span className="metric-lbl">Policy traps passed</span>
            </div>
            <div>
              <span className="metric-val num">0</span>
              <span className="metric-lbl">Allergen leaks</span>
            </div>
            <div>
              <span className="metric-val num">5 ms</span>
              <span className="metric-lbl">Median tool call</span>
            </div>
          </div>
        </div>

        <div className="bento-card">
          <h2>8-tool stateless MCP server</h2>
          <div className="tools-grid">
            {MCP_TOOLS.map((t) => (
              <div key={t.name} className="tool-row">
                <code className="tool-name">{t.name}</code>
                <span className="tool-desc">{t.desc}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="landing-footer">
        <span>Twiggy // Genie · Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune</span>
        <span className="mono-id">/mcp</span>
      </footer>
    </div>
  );
}
