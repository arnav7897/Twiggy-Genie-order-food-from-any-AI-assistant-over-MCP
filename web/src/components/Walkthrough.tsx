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
    shortTitle: 'Guardrails',
    title: 'Diet and allergen guardrails',
    body: 'Your diet and Hinglish allergen filters run in code below the LLM. Unsafe dishes are removed before Genie responds.',
  },
  {
    target: 'chat',
    shortTitle: 'Chat',
    title: 'Order in English or Hinglish',
    body: 'Search by cuisine, spice, or budget, then select View Menu on a restaurant card to add dishes directly.',
  },
  {
    target: 'cart',
    shortTitle: 'Cart and confirmation',
    title: 'Live cart and confirmation gate',
    body: 'Every checkout requires an explicit preview confirmation. Orders over ₹2,000 ask for a second confirmation.',
  },
  {
    target: 'mcp-trace',
    shortTitle: 'MCP trace',
    title: 'MCP trace inspector',
    body: 'Open the trace drawer anytime to inspect tool names, arguments, latency, and policy-filtered counts.',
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
        top: Math.max(4, r.top - 4),
        left: Math.max(4, r.left - 4),
        width: r.width + 8,
        height: r.height + 8,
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
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label="Workspace tour">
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
          <span className="tour-step-count num">
            {stepIndex + 1} of {WALKTHROUGH_STEPS.length}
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
              {m.shortTitle}
            </button>
          ))}
        </div>

        <div className="tour-footer">
          <button type="button" className="tour-skip-btn" onClick={onClose}>
            Skip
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
              {isLast ? 'Done' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
