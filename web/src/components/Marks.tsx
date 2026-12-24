import type { OrderRecord } from '../api';

export function DietMark({
  type,
  jain = false,
  label,
}: {
  type: string;
  jain?: boolean;
  label?: boolean;
}) {
  const normalized = type.toLowerCase();
  const variant =
    jain || normalized === 'jain'
      ? 'jain'
      : normalized === 'veg'
        ? 'veg'
        : normalized === 'egg' || normalized === 'eggetarian'
          ? 'egg'
          : 'nonveg';
  const title =
    variant === 'jain'
      ? 'Jain-friendly vegetarian'
      : variant === 'veg'
        ? 'Vegetarian'
        : variant === 'egg'
          ? 'Contains egg'
          : 'Non-vegetarian';

  return (
    <span className={`diet-mark-wrap ${variant}`} title={title}>
      <span className={`fssai-box ${variant}`} aria-label={title}>
        {variant === 'nonveg' ? <span className="fssai-tri" /> : <span className="fssai-dot" />}
      </span>
      {label && (
        <span className="diet-mark-label">
          {variant === 'jain' ? 'Jain' : variant === 'veg' ? 'Veg' : variant === 'egg' ? 'Egg' : 'Non-Veg'}
        </span>
      )}
    </span>
  );
}

const STEPS: Array<{ key: OrderRecord['state']; label: string }> = [
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'OUT_FOR_DELIVERY', label: 'On the way' },
  { key: 'DELIVERED', label: 'Delivered' },
];

export function OrderStepper({ state }: { state: OrderRecord['state'] }) {
  if (state === 'CANCELLED') {
    return (
      <div className="stepper-cancelled" role="status">
        Order Cancelled · Refund / Lock Released
      </div>
    );
  }
  const activeIdx = Math.max(
    0,
    STEPS.findIndex((s) => s.key === state),
  );
  return (
    <ol className="order-stepper" aria-label={`Order status: ${state}`}>
      {STEPS.map((step, i) => {
        const cls = i < activeIdx ? 'done' : i === activeIdx ? 'active' : 'pending';
        return (
          <li key={step.key} className={`step-node ${cls}`}>
            <span className="step-dot">{i < activeIdx ? '✓' : i + 1}</span>
            <span className="step-lbl">{step.label}</span>
          </li>
        );
      })}
    </ol>
  );
}
