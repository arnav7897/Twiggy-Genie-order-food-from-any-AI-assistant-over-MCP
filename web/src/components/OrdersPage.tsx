import { useEffect, useState } from 'react';
import { API_BASE, cancelOrderApi, fetchOrderById, fetchOrders, type OrderRecord } from '../api';
import { OrderStepper } from './Marks';

function formatStateLabel(state: OrderRecord['state']): string {
  switch (state) {
    case 'OUT_FOR_DELIVERY':
      return 'Out for delivery';
    case 'PLACED':
      return 'Placed';
    case 'ACCEPTED':
      return 'Accepted';
    case 'PREPARING':
      return 'Preparing';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
  }
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function canCancel(state: OrderRecord['state']): boolean {
  return state === 'PLACED' || state === 'ACCEPTED';
}

export function OrdersPage({
  token,
  selectedOrderId,
  onSelectOrder,
  onOrderUpdated,
  onBackToGenie,
}: {
  token: string;
  selectedOrderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  onOrderUpdated: (order: OrderRecord) => void;
  onBackToGenie: () => void;
}) {
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<OrderRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    void (async () => {
      try {
        const list = await fetchOrders(token);
        if (cancelled) return;
        setOrders(list);
        if (selectedOrderId) {
          const found = list.find((o) => o.id === selectedOrderId);
          if (found) {
            setSelectedOrder(found);
          } else {
            const single = await fetchOrderById(token, selectedOrderId);
            if (!cancelled) setSelectedOrder(single);
          }
        } else {
          setSelectedOrder(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load orders.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, selectedOrderId]);

  // Live SSE updates for active selected order
  useEffect(() => {
    if (!selectedOrder) return;
    if (selectedOrder.state === 'DELIVERED' || selectedOrder.state === 'CANCELLED') return;

    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/orders/${selectedOrder.id}/stream`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const updated = JSON.parse(dataLine.slice(6)) as OrderRecord;
              if (updated.id) {
                setSelectedOrder(updated);
                setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
                onOrderUpdated(updated);
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      } catch {
        // stream aborted on unmount or state change
      }
    })();

    return () => controller.abort();
  }, [token, selectedOrder?.id, selectedOrder?.state, onOrderUpdated]);

  async function handleCancel(orderId: string) {
    setError('');
    setCancellingId(orderId);
    try {
      const updated = await cancelOrderApi(token, orderId);
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
      if (selectedOrder?.id === updated.id) setSelectedOrder(updated);
      onOrderUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order could not be cancelled.');
    } finally {
      setCancellingId(null);
    }
  }

  if (selectedOrder) {
    return (
      <main className="page-shell">
        <div className="page-head">
          <div>
            <button type="button" className="text-back-btn" onClick={() => onSelectOrder(null)}>
              Back to orders
            </button>
            <h1 className="page-title">{selectedOrder.restaurant_name ?? 'Order details'}</h1>
            <p className="page-sub num">
              <code className="mono-id">{selectedOrder.id}</code>
              <span> · </span>
              <span>Placed {formatDateTime(selectedOrder.placed_at)}</span>
            </p>
          </div>
          <span className={`order-pill ${selectedOrder.state.toLowerCase()}`}>
            {formatStateLabel(selectedOrder.state)}
          </span>
        </div>

        {error && <div className="alert-danger">{error}</div>}

        <section className="page-card">
          <div className="order-detail-top">
            <h2 className="section-heading">Live tracking</h2>
            <span className="meta-muted num">
              {selectedOrder.state === 'DELIVERED'
                ? 'Delivered'
                : selectedOrder.state === 'CANCELLED'
                  ? 'Order cancelled'
                  : `ETA ${formatDateTime(selectedOrder.eta_at)}`}
            </span>
          </div>
          <div className="order-stepper-pad">
            <OrderStepper state={selectedOrder.state} />
          </div>
        </section>

        <section className="page-card">
          <h2 className="section-heading">Items</h2>
          <div className="order-items-list">
            {selectedOrder.items.map((item) => (
              <div key={item.dish_id} className="order-item-row">
                <span>
                  {item.name} × {item.quantity}
                </span>
                <span className="num">₹{item.unit_price * item.quantity}</span>
              </div>
            ))}
          </div>
          <div className="order-bill-totals num">
            <div>
              <span>Subtotal</span>
              <span>₹{selectedOrder.subtotal}</span>
            </div>
            <div>
              <span>Delivery fee</span>
              <span>{selectedOrder.delivery_fee === 0 ? 'Free' : `₹${selectedOrder.delivery_fee}`}</span>
            </div>
            <div>
              <span>GST and charges</span>
              <span>₹{selectedOrder.taxes}</span>
            </div>
            <div className="grand">
              <span>Total</span>
              <span>₹{selectedOrder.total_payable}</span>
            </div>
          </div>

          <div className="order-detail-actions">
            <button type="button" className="btn-secondary sm" onClick={onBackToGenie}>
              Back to Genie
            </button>
            {canCancel(selectedOrder.state) && (
              <button
                type="button"
                className="btn-danger sm"
                disabled={cancellingId === selectedOrder.id}
                onClick={() => void handleCancel(selectedOrder.id)}
              >
                {cancellingId === selectedOrder.id ? 'Cancelling...' : 'Cancel order'}
              </button>
            )}
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="page-shell">
      <div className="page-head">
        <div>
          <h1 className="page-title">Orders</h1>
          <p className="page-sub">Live order tracking and past receipts</p>
        </div>
        <button type="button" className="btn-secondary sm" onClick={onBackToGenie}>
          Back to Genie
        </button>
      </div>

      {error && <div className="alert-danger">{error}</div>}

      {loading ? (
        <div className="page-card empty-state">Loading orders...</div>
      ) : orders.length === 0 ? (
        <div className="page-card empty-state">
          <p>No orders yet. Place an order from Genie to track it live here.</p>
          <button type="button" className="btn-primary sm" onClick={onBackToGenie}>
            Open Genie
          </button>
        </div>
      ) : (
        <div className="orders-list">
          {orders.map((order) => (
            <div key={order.id} className="order-list-card">
              <div className="order-list-top">
                <div>
                  <h2 className="order-list-title">{order.restaurant_name ?? 'Restaurant'}</h2>
                  <div className="order-list-meta num">
                    <code className="mono-id">{order.id.slice(0, 12)}</code>
                    <span> · </span>
                    <span>{formatDateTime(order.placed_at)}</span>
                    <span> · </span>
                    <span>
                      {order.items.reduce((sum, item) => sum + item.quantity, 0)} items
                    </span>
                  </div>
                </div>
                <span className={`order-pill ${order.state.toLowerCase()}`}>
                  {formatStateLabel(order.state)}
                </span>
              </div>

              <div className="order-list-items">
                {order.items.map((item) => `${item.name} ×${item.quantity}`).join(', ')}
              </div>

              <div className="order-list-foot">
                <span className="order-list-total num">₹{order.total_payable}</span>
                <div className="order-list-actions">
                  {canCancel(order.state) && (
                    <button
                      type="button"
                      className="btn-danger sm"
                      disabled={cancellingId === order.id}
                      onClick={() => void handleCancel(order.id)}
                    >
                      {cancellingId === order.id ? 'Cancelling...' : 'Cancel'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary sm"
                    onClick={() => onSelectOrder(order.id)}
                  >
                    Track order
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
