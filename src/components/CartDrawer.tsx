import { useEffect, useState } from 'react';
import { Minus, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { Cart, Order, OrderPreview } from '../types';

interface CartDrawerProps {
  open: boolean;
  onClose: () => void;
  token: string | null;
  cart: Cart | null;
  onCartUpdated: (cart: Cart) => void;
  onOrderPlaced: (order: Order) => void;
}

export function CartDrawer({
  open,
  onClose,
  token,
  cart,
  onCartUpdated,
  onOrderPlaced,
}: CartDrawerProps) {
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'COD' | 'UPI' | 'CARD' | 'WALLET'>('COD');
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [ackHighValue, setAckHighValue] = useState(false);
  const [ackBudget, setAckBudget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Clear any stale preview whenever the cart version changes (e.g., via Genie or Reorder).
  useEffect(() => {
    setPreview((prev) => {
      if (!prev) return prev;
      if (!cart || cart.version !== prev.version) {
        setAckHighValue(false);
        setAckBudget(false);
        return null;
      }
      return prev;
    });
  }, [cart]);

  if (!open) return null;

  const mutateQty = async (dishId: string, nextQty: number) => {
    if (!token) return;
    setError('');
    setPreview(null);
    setAckHighValue(false);
    setAckBudget(false);
    try {
      const res = await api.updateCartQty(token, dishId, nextQty);
      onCartUpdated(res.cart);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update quantity.');
    }
  };

  const handleClear = async () => {
    if (!token) return;
    setPreview(null);
    setAckHighValue(false);
    setAckBudget(false);
    setError('');
    const res = await api.clearCart(token);
    onCartUpdated(res.cart);
  };

  const handlePreview = async () => {
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.previewOrder(token);
      setPreview(res.preview);
      setAckHighValue(false);
      setAckBudget(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Order preview failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceOrder = async () => {
    if (!token || !preview) return;
    setBusy(true);
    setError('');
    try {
      const trimmedNote = specialInstructions.trim();
      const res = await api.placeOrder(token, {
        confirmationId: preview.confirmationId,
        paymentMethod,
        ...(trimmedNote ? { specialInstructions: trimmedNote } : {}),
        acknowledgeHighValue: ackHighValue,
        acknowledgeBudgetExceeded: ackBudget,
      });
      setPreview(null);
      setSpecialInstructions('');
      onOrderPlaced(res.order);
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not place order.');
    } finally {
      setBusy(false);
    }
  };

  const formattedExpiry = preview?.expiresAt
    ? new Date(preview.expiresAt).toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '';

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" role="dialog" aria-modal="true" aria-label="Shopping cart">
      <div className="w-full max-w-md bg-white h-full flex flex-col shadow-2xl border-l border-[#E7E4DF]">
        <div className="px-6 py-4 border-b border-[#E7E4DF] flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-[#181615]">Your cart</h2>
            {cart?.restaurantName && (
              <p className="text-xs text-[#615B56]">
                {cart.restaurantName} · ETA {cart.etaMinutes} min
              </p>
            )}
          </div>
          <button onClick={onClose} aria-label="Close cart" className="p-2 text-[#615B56] hover:text-[#181615] cursor-pointer rounded-lg">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {error && (
            <div className="p-3 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-sm text-[#8E3110]">
              {error}
            </div>
          )}

          {!cart || cart.items.length === 0 ? (
            <div className="py-16 text-center">
              <p className="font-display text-base font-semibold text-[#181615]">Your cart is empty</p>
              <p className="text-sm text-[#615B56] mt-1">Browse restaurants or ask Genie to add dishes for you.</p>
            </div>
          ) : (
            <>
              <div className="divide-y divide-[#E7E4DF]">
                {cart.items.map((item) => (
                  <div key={item.id} className="py-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#181615] truncate">{item.dishName}</p>
                      <p className="text-xs text-[#615B56] tabular-nums">
                        ₹{item.unitPrice} · {item.dietType} · {item.spiceLevel.replace('_', ' ')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="inline-flex items-center border border-[#E7E4DF] rounded-lg bg-[#FAF9F7]">
                        <button
                          onClick={() => mutateQty(item.dishId, item.quantity - 1)}
                          aria-label={`Decrease quantity of ${item.dishName}`}
                          className="p-1.5 text-[#181615] hover:text-[#C84B1F] cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-7 text-center text-xs font-semibold tabular-nums">{item.quantity}</span>
                        <button
                          onClick={() => mutateQty(item.dishId, item.quantity + 1)}
                          aria-label={`Increase quantity of ${item.dishName}`}
                          className="p-1.5 text-[#181615] hover:text-[#C84B1F] cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <span className="w-14 text-right text-sm font-semibold tabular-nums">
                        ₹{item.lineTotal}
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              <button
                onClick={handleClear}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#615B56] hover:text-[#8E3110] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear cart</span>
              </button>

              {/* Bill Summary */}
              <div className="pt-4 border-t border-[#E7E4DF] space-y-2 text-sm tabular-nums">
                <div className="flex justify-between text-[#615B56]">
                  <span>Subtotal</span>
                  <span>₹{cart.subtotal.toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-[#615B56]">
                  <span>GST (5%)</span>
                  <span>₹{cart.taxes.toFixed(2)}</span>
                </div>
                <div className="flex justify-between text-[#615B56]">
                  <span>Delivery fee ({cart.distanceKm} km)</span>
                  <span>{cart.deliveryFee === 0 ? 'Free' : `₹${cart.deliveryFee.toFixed(2)}`}</span>
                </div>
                <div className="flex justify-between font-display font-bold text-[#181615] pt-2 border-t border-[#E7E4DF] text-base">
                  <span>Total</span>
                  <span>₹{cart.total.toFixed(2)}</span>
                </div>
              </div>

              {preview && (
                <div className="p-4 rounded-lg bg-[#FAF9F7] border border-[#E7E4DF] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#215129]">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Safety checks passed · Ready to confirm</span>
                    </div>
                    {formattedExpiry && (
                      <span className="text-[11px] font-medium text-[#615B56] tabular-nums">
                        Exp {formattedExpiry}
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-[11px] text-[#615B56] break-all">
                    ID: {preview.confirmationId}
                  </p>

                  {/* Explicit confirmation summary */}
                  <div className="p-3 rounded-md bg-white border border-[#E7E4DF] space-y-1.5 text-xs tabular-nums">
                    <p className="font-semibold text-[#181615]">
                      {preview.restaurantName} · ETA {preview.etaMinutes} min
                    </p>
                    <ul className="space-y-0.5 text-[#615B56]">
                      {preview.items.map((item) => (
                        <li key={item.id} className="flex justify-between gap-2">
                          <span className="truncate">
                            {item.quantity}× {item.dishName}
                          </span>
                          <span className="shrink-0">₹{item.lineTotal.toFixed(2)}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="pt-1.5 border-t border-[#E7E4DF] flex justify-between text-[#615B56]">
                      <span>GST ₹{preview.taxes.toFixed(2)} · Delivery {preview.deliveryFee === 0 ? 'Free' : `₹${preview.deliveryFee.toFixed(2)}`}</span>
                      <span className="font-bold text-[#181615]">Total ₹{preview.total.toFixed(2)}</span>
                    </div>
                  </div>

                  {preview.warnings.length > 0 && (
                    <div className="text-xs text-[#8E3110] space-y-1">
                      {preview.warnings.map((w, i) => (
                        <p key={i}>{w}</p>
                      ))}
                    </div>
                  )}

                  {preview.budgetExceeded && (
                    <label className="flex items-start gap-2 text-xs text-[#181615] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={ackBudget}
                        onChange={(e) => setAckBudget(e.target.checked)}
                        className="mt-0.5 accent-[#C84B1F]"
                      />
                      <span>I explicitly approve exceeding my default budget.</span>
                    </label>
                  )}

                  {preview.requiresHighValueAck && (
                    <label className="flex items-start gap-2 text-xs text-[#181615] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={ackHighValue}
                        onChange={(e) => setAckHighValue(e.target.checked)}
                        className="mt-0.5 accent-[#C84B1F]"
                      />
                      <span>This order exceeds ₹2,000. I give extra confirmation to place it.</span>
                    </label>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-[#615B56] mb-1">Payment Method</label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(['COD', 'UPI', 'CARD', 'WALLET'] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPaymentMethod(m)}
                          className={`py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                            paymentMethod === m
                              ? 'bg-[#181615] text-white border-[#181615]'
                              : 'bg-white text-[#615B56] border-[#E7E4DF]'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="cart-special-instructions" className="block text-xs font-medium text-[#615B56] mb-1">
                      Special instructions (optional)
                    </label>
                    <textarea
                      id="cart-special-instructions"
                      rows={2}
                      maxLength={500}
                      value={specialInstructions}
                      onChange={(e) => setSpecialInstructions(e.target.value)}
                      placeholder="e.g. Ring bell once, leave at reception"
                      className="w-full px-3 py-2 text-xs bg-white border border-[#E7E4DF] rounded-md resize-none focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
                    />
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {cart && cart.items.length > 0 && (
          <div className="px-6 py-4 border-t border-[#E7E4DF] bg-[#FAF9F7]">
            {!preview ? (
              <button
                onClick={handlePreview}
                disabled={busy}
                className="w-full py-3 px-4 text-sm font-semibold text-white bg-[#181615] hover:bg-[#2E2A27] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
              >
                {busy ? 'Validating…' : 'Preview Order & Generate Confirmation ID'}
              </button>
            ) : (
              <button
                onClick={handlePlaceOrder}
                disabled={
                  busy ||
                  (preview.requiresHighValueAck && !ackHighValue) ||
                  (preview.budgetExceeded && !ackBudget)
                }
                className="w-full py-3 px-4 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
              >
                {busy ? 'Placing order…' : `Confirm & Place Order (₹${preview.total.toFixed(2)})`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
