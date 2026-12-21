import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { Cart, Order, UserProfile } from '../types';

interface OrdersViewProps {
  token: string | null;
  user: UserProfile | null;
  orders: Order[];
  onOrdersChanged: (orders: Order[]) => void;
  onCartLoaded: (cart: Cart) => void;
  onOpenAuth: () => void;
}

const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

export function OrdersView({
  token,
  user,
  orders,
  onOrdersChanged,
  onCartLoaded,
  onOpenAuth,
}: OrdersViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  if (!user || !token) {
    return (
      <div className="max-w-3xl mx-auto px-5 md:px-8 py-20 text-center">
        <h1 className="font-display text-3xl font-bold text-[#181615]">Order tracking & history</h1>
        <p className="text-sm text-[#615B56] mt-2">Sign in to view your live order status and past meals.</p>
        <button
          onClick={onOpenAuth}
          className="mt-6 px-6 py-3 text-sm font-semibold text-white bg-[#C84B1F] rounded-lg cursor-pointer"
        >
          Sign In
        </button>
      </div>
    );
  }

  const handleAdvance = async (orderId: string) => {
    setBusyId(orderId);
    setError('');
    setNotice('');
    try {
      const res = await api.advanceOrder(token, orderId);
      onOrdersChanged(orders.map((o) => (o.id === orderId ? res.order : o)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to advance order.');
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (orderId: string) => {
    setBusyId(orderId);
    setError('');
    setNotice('');
    try {
      const res = await api.cancelOrder(token, orderId);
      onOrdersChanged(orders.map((o) => (o.id === orderId ? res.order : o)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to cancel order.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReorder = async (orderId: string) => {
    setBusyId(orderId);
    setError('');
    setNotice('');
    try {
      const res = await api.reorderOrder(token, orderId);
      onCartLoaded(res.cart);
      if (res.skippedItems.length > 0) {
        const skippedList = res.skippedItems.map((s) => `${s.dishName} (${s.reason})`).join('; ');
        setNotice(`Added ${res.addedCount} safe item(s) to cart. Skipped: ${skippedList}`);
      } else {
        setNotice(`Added ${res.addedCount} item(s) to cart with current safety checks verified.`);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to reorder right now.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-10">
      <div className="mb-8">
        <h1 className="font-display text-3xl font-bold text-[#181615]">Orders & live tracking</h1>
        <p className="text-sm text-[#615B56] mt-1">
          Connected via Server-Sent Events (SSE). Advance orders through the lifecycle using the status simulator below.
        </p>
      </div>

      {error && (
        <div className="mb-6 p-4 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-sm text-[#8E3110]">
          {error}
        </div>
      )}

      {notice && (
        <div className="mb-6 p-4 rounded-lg bg-[#F3F8F4] border border-[#C8DEC9] text-sm text-[#215129]">
          {notice}
        </div>
      )}

      {orders.length === 0 ? (
        <div className="py-16 text-center bg-white border border-[#E7E4DF] rounded-xl">
          <p className="font-display text-lg font-semibold text-[#181615]">No orders yet</p>
          <p className="text-sm text-[#615B56] mt-1">Place your first order via Discover or Genie to track it live.</p>
        </div>
      ) : (
        <div className="space-y-6">
          {orders.map((order) => {
            const stepIndex = LIFECYCLE.indexOf(order.status as (typeof LIFECYCLE)[number]);
            return (
              <article key={order.id} className="bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-mono text-[#615B56]">
                      {order.id} · {order.paymentMethod} · ETA {order.etaMinutes} min
                    </p>
                    <h2 className="font-display text-xl font-bold text-[#181615] mt-1">
                      {order.restaurantName}
                    </h2>
                    <p className="text-xs text-[#615B56] mt-0.5">{order.deliveryAddress}, {order.deliveryCity}</p>
                    {order.specialInstructions && (
                      <p className="text-xs text-[#615B56] mt-1 italic">Note: {order.specialInstructions}</p>
                    )}
                  </div>
                  <div className="sm:text-right tabular-nums">
                    <p className="text-sm font-bold text-[#181615]">₹{order.total.toFixed(2)}</p>
                    <p
                      className={`text-xs font-semibold mt-0.5 ${
                        order.status === 'CANCELLED' ? 'text-[#8E3110]' : 'text-[#C84B1F]'
                      }`}
                    >
                      {order.status.replace(/_/g, ' ')}
                    </p>
                  </div>
                </div>

                {/* Progress Timeline */}
                {order.status !== 'CANCELLED' && (
                  <div className="grid grid-cols-5 gap-2 pt-2">
                    {LIFECYCLE.map((st, idx) => {
                      const reached = idx <= stepIndex;
                      return (
                        <div key={st} className="space-y-1.5">
                          <div className={`h-1.5 rounded-full ${reached ? 'bg-[#C84B1F]' : 'bg-[#E7E4DF]'}`} />
                          <p className={`text-[11px] leading-tight ${reached ? 'text-[#181615] font-semibold' : 'text-[#615B56]'}`}>
                            {st.replace(/_/g, ' ')}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="pt-4 border-t border-[#E7E4DF] divide-y divide-[#E7E4DF]">
                  {order.items.map((item) => (
                    <div key={item.id} className="py-2 flex justify-between text-sm tabular-nums">
                      <span className="text-[#181615]">
                        {item.quantity}× {item.dishName}
                      </span>
                      <span className="text-[#615B56]">₹{item.lineTotal.toFixed(2)}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-3 border-t border-[#E7E4DF] flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-[#615B56]">
                    Confirmation ID: <span className="font-mono">{order.confirmationId.slice(0, 14)}…</span>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => void handleReorder(order.id)}
                      disabled={busyId === order.id}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#181615] bg-[#FAF9F7] hover:bg-[#F3F1ED] border border-[#E7E4DF] rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reorder</span>
                    </button>
                    {order.cancellable && (
                      <button
                        onClick={() => void handleCancel(order.id)}
                        disabled={busyId === order.id}
                        className="px-3.5 py-2 text-xs font-semibold text-[#8E3110] bg-[#FDF2EE] hover:bg-[#F9DFD6] rounded-lg cursor-pointer disabled:opacity-50"
                      >
                        Cancel Order
                      </button>
                    )}
                    {order.nextStatus && (
                      <button
                        onClick={() => void handleAdvance(order.id)}
                        disabled={busyId === order.id}
                        className="px-3.5 py-2 text-xs font-semibold text-white bg-[#181615] hover:bg-[#2E2A27] rounded-lg cursor-pointer disabled:opacity-50"
                      >
                        Simulate Next: {order.nextStatus.replace(/_/g, ' ')}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
