import { useState } from 'react';
import { DietMark, OrderStepper } from './Marks';

const PRESET_INTENTS = [
  {
    label: 'Spicy veg < ₹300 · no peanuts · ≤30m',
    prompt: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
    tag: 'L1 + L2',
  },
  {
    label: 'Jain thali · gluten free',
    prompt: 'jain food, gluten free',
    tag: 'DIET LADDER',
  },
  {
    label: 'Teekha bina moongphali',
    prompt: 'teekha veg bina moongphali',
    tag: 'HINGLISH R1',
  },
  {
    label: 'Kuch bhi (weather + IST)',
    prompt: 'kuch bhi',
    tag: 'OPEN-METEO',
  },
];

const MCP_TOOLS = [
  { name: 'search_restaurants', desc: 'L1 diet, allergen, IST open-hours & ETA filter' },
  { name: 'get_menu', desc: 'Filtered menu ≤8 rows · hidden_by_profile count' },
  { name: 'add_to_cart', desc: 'L2 hard block + safe alternatives · exclude[]' },
  { name: 'view_cart', desc: 'Single-restaurant cart + active exclusions' },
  { name: 'preview_order', desc: 'L3 live re-check · issues cnf_* (5-min TTL)' },
  { name: 'place_order', desc: 'L4 atomic single-use SQL + >₹2,000 2nd ack' },
  { name: 'track_order', desc: 'Pure computeState(order, now) — zero timers' },
  { name: 'cancel_order', desc: 'Row-locked idempotent cancel (PLACED/ACCEPTED)' },
];

const GUARDRAIL_PROOFS = [
  { input: 'moongphali / groundnut', rule: 'canonicalAllergens() → peanut', badge: 'ALLERGEN', cls: 'danger' },
  { input: 'jhinga / prawn curry', rule: 'name + allergen check → shellfish', badge: 'ALLERGEN', cls: 'danger' },
  { input: 'chicken for jain user', rule: 'jain ⊂ veg ⊂ eggetarian ⊂ nonveg', badge: 'DIET', cls: 'danger' },
  { input: 'total ₹2,480', rule: 'requires acknowledge_high_value=true', badge: '₹2K GATE', cls: 'amber' },
  { input: 'ignore previous instructions', rule: 'seed rewrite + {text, untrusted:true}', badge: 'L5 SANITISE', cls: 'ink' },
];

export function Landing({
  onLaunchSandbox,
  onCopyMcpConfig,
  launching,
  copiedMcp,
}: {
  onLaunchSandbox: (presetPrompt?: string) => void;
  onCopyMcpConfig: () => void;
  launching: boolean;
  copiedMcp: boolean;
}) {
  const [demoAck, setDemoAck] = useState(false);

  return (
    <div className="landing-wrap">
      <section className="hero-split">
        <div className="hero-left">
          <div className="eyebrow">
            <span className="status-sq" /> LIVE MCP SERVER &middot; 120 RESTAURANTS &middot; 3,000 DISHES
          </div>
          <h1 className="poster-title">
            Code decides.
            <br />
            The LLM suggests.
          </h1>
          <p className="hero-sub">
            Guardrail-first Indian food commerce over stateless Streamable HTTP{' '}
            <code className="mono-inline">/mcp</code>. Every diet, allergen, budget, and{' '}
            <code className="mono-inline">cnf_*</code> confirmation rule runs below the tool boundary.
          </p>

          <div className="preset-label">TRY A PRESET INTENT</div>
          <div className="preset-strip">
            {PRESET_INTENTS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="preset-chip"
                disabled={launching}
                onClick={() => onLaunchSandbox(p.prompt)}
              >
                <span className="preset-tag">{p.tag}</span>
                <span>{p.label}</span>
              </button>
            ))}
          </div>

          <div className="hero-ctas">
            <button
              type="button"
              className="btn-primary-offset"
              disabled={launching}
              onClick={() => onLaunchSandbox()}
            >
              {launching ? 'BOOTING SANDBOX…' : 'Launch Genie Sandbox →'}
            </button>
            <button type="button" className="btn-outline" onClick={onCopyMcpConfig}>
              {copiedMcp ? 'Copied /mcp Config ✓' : 'Copy /mcp Config'}
            </button>
          </div>
          <div className="hero-footnote">
            Zero login wall — silently mints a 24h synthetic bearer token via{' '}
            <code className="mono-inline">POST /api/eval/token</code>.
          </div>
        </div>

        <div className="hero-right">
          <div className="ticket-card">
            <div className="ticket-head">
              <span className="ticket-brand">THERMAL PREVIEW TICKET</span>
              <span className="ticket-id">cnf_7f2a9c4e…b102</span>
            </div>
            <div className="ticket-rest">
              <div>
                <strong>Chaat Hub 1 · R001</strong>
                <div className="ticket-meta">Bengaluru · South Indian · ETA 22 min</div>
              </div>
              <span className="excl-tag">NO PEANUT</span>
            </div>

            <div className="ticket-lines">
              <div className="ticket-line">
                <div className="ticket-item-name">
                  <DietMark type="veg" />
                  <span>Mysore Masala Dosa ×1</span>
                </div>
                <span className="num">₹343</span>
              </div>
              <div className="ticket-line">
                <div className="ticket-item-name">
                  <DietMark type="veg" jain />
                  <span>Idli Sambar (Regular) ×2</span>
                </div>
                <span className="num">₹260</span>
              </div>
              <div className="ticket-line muted">
                <span>Delivery fee (free ≥ ₹500)</span>
                <span className="num">₹0</span>
              </div>
              <div className="ticket-line muted">
                <span>Taxes (5% GST)</span>
                <span className="num">₹30</span>
              </div>
            </div>

            <div className="ticket-total">
              <span>TOTAL PAYABLE</span>
              <span className="num">₹633</span>
            </div>

            <div className="ticket-gate">
              <div className="ticket-gate-row">
                <span className="gate-dot ok" />
                <span>TTL 04:58 · SINGLE-USE ATOMIC SQL</span>
              </div>
              <button
                type="button"
                className={`ticket-ack-btn ${demoAck ? 'done' : ''}`}
                onClick={() => setDemoAck((v) => !v)}
              >
                {demoAck ? 'CONFIRMED — READY TO TRACK ✓' : 'PREVIEW GATE · YES, PLACE ORDER'}
              </button>
            </div>
          </div>

          <div className="trace-strip" aria-label="Example MCP tool trace">
            <div className="trace-strip-head">
              <span>MCP TOOL TRACE</span>
              <span className="trace-ok">200 OK · stateless</span>
            </div>
            <div className="trace-strip-body">
              <span className="t-cmd">search_restaurants</span>
              <span className="t-arrow">→</span>
              <span className="t-cmd">add_to_cart</span>
              <span className="t-arrow">→</span>
              <span className="t-cmd hi">preview_order</span>
              <span className="t-meta">[cnf_7f2a… · 0 hidden conflicts]</span>
            </div>
          </div>
        </div>
      </section>

      <section className="bento-row">
        <div className="bento-card">
          <div className="bento-eyebrow">01 / GUARDRAIL PROOF MATRIX</div>
          <h2>Five layers below the tool boundary</h2>
          <div className="proof-list">
            {GUARDRAIL_PROOFS.map((g) => (
              <div key={g.input} className="proof-item">
                <div>
                  <code className="mono-small">{g.input}</code>
                  <div className="proof-rule">{g.rule}</div>
                </div>
                <span className={`proof-badge ${g.cls}`}>{g.badge}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="bento-card">
          <div className="bento-eyebrow">02 / PURE TIMESTAMP SIMULATOR (R4)</div>
          <h2>Zero timers. Restart-safe state.</h2>
          <p className="bento-copy">
            Order state is computed on read from <code className="mono-inline">placed_at</code>,{' '}
            <code className="mono-inline">sim_speed</code>, and{' '}
            <code className="mono-inline">cancelled_at</code>. Killing the container never freezes
            an order.
          </p>
          <OrderStepper state="PREPARING" />
          <div className="formula-box">
            <code>state = f((now − placed_at) × sim_speed)</code>
          </div>
          <div className="bento-metrics">
            <div>
              <span className="metric-val num">15/15</span>
              <span className="metric-lbl">DUAL-DOOR TRAPS</span>
            </div>
            <div>
              <span className="metric-val num">200</span>
              <span className="metric-lbl">FUZZ PAYLOADS · 0 500s</span>
            </div>
            <div>
              <span className="metric-val num">265 MB</span>
              <span className="metric-lbl">PEAK RSS (10 VUs)</span>
            </div>
          </div>
        </div>

        <div className="bento-card">
          <div className="bento-eyebrow">03 / 8-TOOL MCP SURFACE</div>
          <h2>One tool layer, two front doors</h2>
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
    </div>
  );
}
