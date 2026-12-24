import { useEffect, useState } from 'react';

export interface TourStep {
  target: 'guardrails' | 'chat' | 'cart' | 'mcp-trace';
  shortTitle: string;
  title: string;
  body: string;
}

export const WALKTHROUGH_STEPS: TourStep[] = [
  {
    target: 'guardrails',
    shortTitle: 'Diet & Allergen Guardrails',
    title: 'Deterministic Diet & Allergen Guardrails',
    body: 'Your Veg, Jain, Egg, and Hinglish allergen filters (like moongphali or jhinga) run in code below the LLM—unsafe dishes are hidden before Genie ever sees them.',
  },
  {
    target: 'chat',
    shortTitle: 'Order Naturally in English or Hinglish',
    title: 'Order Naturally with Live Streaming',
    body: 'Chat in English or Hinglish ("teekha veg bina moongphali"), browse scannable restaurant cards, or tap View Menu for instant dish steppers.',
  },
  {
    target: 'cart',
    shortTitle: 'Live Cart & Thermal Checkout',
    title: 'Live Cart & Atomic Confirmation Gate',
    body: 'Add dishes with Blinkit-style ADD / − 1 + steppers. Genie can never place an order behind your back—every checkout issues a single-use cnf_* confirmation ticket.',
  },
  {
    target: 'mcp-trace',
    shortTitle: 'Optional MCP Trace Inspector',
    title: 'MCP Trace Inspector (Collapsed by Default)',
    body: 'Curious what ran under the hood? Toggle MCP Trace anytime to inspect live tool latencies, hidden-by-policy counts, and copy your /mcp client config.',
  },
];

export function WalkthroughOverlay({
  open,
  stepIndex,
  onStepChange,
  onClose,
}: {
  open: boolean;
  stepIndex: number;
  onStepChange: (next: number) => void;
  onClose: () => void;
}) {
  const [spotRect, setSpotRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  const step = WALKTHROUGH_STEPS[stepIndex] ?? WALKTHROUGH_STEPS[0]!;
  const isLast = stepIndex >= WALKTHROUGH_STEPS.length - 1;

  useEffect(() => {
    if (!open) return;

    function measure() {
      const el = document.querySelector(`[data-tour="${step.target}"]`);
      if (!el) {
        setSpotRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        setSpotRect(null);
        return;
      }
      setSpotRect({
        top: Math.max(4, r.top - 6),
        left: Math.max(4, r.left - 6),
        width: r.width + 12,
        height: r.height + 12,
      });
    }

    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && !isLast) onStepChange(stepIndex + 1);
      if (e.key === 'ArrowLeft' && stepIndex > 0) onStepChange(stepIndex - 1);
    }
    window.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, step.target, stepIndex, isLast, onClose, onStepChange]);

  if (!open) return null;

  return (
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label="Workspace Walkthrough">
      <div className="tour-backdrop" onClick={onClose} />

      {spotRect && (
        <div
          className="tour-spotlight"
          style={{
            top: `${spotRect.top}px`,
            left: `${spotRect.left}px`,
            width: `${spotRect.width}px`,
            height: `${spotRect.height}px`,
          }}
        />
      )}

      <div className={`tour-card target-${step.target}`}>
        <div className="tour-top-row">
          <span className="tour-step-badge">
            Step {stepIndex + 1} of {WALKTHROUGH_STEPS.length}
          </span>
          <div className="tour-dots" aria-hidden="true">
            {WALKTHROUGH_STEPS.map((s, idx) => (
              <span
                key={s.target}
                className={`tour-dot ${idx === stepIndex ? 'active' : idx < stepIndex ? 'done' : ''}`}
              />
            ))}
          </div>
        </div>

        <h3 className="tour-title">{step.title}</h3>
        <p className="tour-body">{step.body}</p>

        <div className="tour-milestones">
          {WALKTHROUGH_STEPS.map((m, idx) => (
            <button
              key={m.target}
              type="button"
              className={`tour-milestone ${idx === stepIndex ? 'active' : ''}`}
              onClick={() => onStepChange(idx)}
            >
              <span className="tour-ms-num">{idx < stepIndex ? '✓' : idx + 1}</span>
              <span className="tour-ms-lbl">{m.shortTitle}</span>
            </button>
          ))}
        </div>

        <div className="tour-footer">
          <button type="button" className="tour-skip-btn" onClick={onClose}>
            Skip Tour
          </button>
          <div className="tour-nav-btns">
            <button
              type="button"
              className="btn-secondary sm"
              disabled={stepIndex === 0}
              onClick={() => onStepChange(Math.max(0, stepIndex - 1))}
            >
              Back
            </button>
            <button
              type="button"
              className="btn-primary sm"
              onClick={() => {
                if (isLast) {
                  onClose();
                } else {
                  onStepChange(stepIndex + 1);
                }
              }}
            >
              {isLast ? 'Done' : 'Next →'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
