import { useEffect, useState } from 'react';
import { Copy, Link2, Plus, Trash2, Users } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { Cart, Dish, GroupOrder, Restaurant, UserProfile } from '../types';

interface GroupOrderViewProps {
  token: string | null;
  user: UserProfile | null;
  initialGroupCode?: string | null;
  onConsumeInitialGroupCode?: () => void;
  onCartLoaded: (cart: Cart) => void;
  onOpenCart: () => void;
  onOpenAuth: () => void;
}

export function GroupOrderView({
  token,
  user,
  initialGroupCode,
  onConsumeInitialGroupCode,
  onCartLoaded,
  onOpenCart,
  onOpenAuth,
}: GroupOrderViewProps) {
  const [groups, setGroups] = useState<GroupOrder[]>([]);
  const [activeGroup, setActiveGroup] = useState<GroupOrder | null>(null);
  const [title, setTitle] = useState('Team Lunch');
  const [joinCode, setJoinCode] = useState('');
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [selectedRestId, setSelectedRestId] = useState('');
  const [menuDishes, setMenuDishes] = useState<Dish[]>([]);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    api.listGroups(token).then((r) => setGroups(r.groups)).catch(() => {});
    api.searchRestaurants({ openOnly: true }, token).then((r) => {
      setRestaurants(r.restaurants);
      if (r.restaurants[0]) setSelectedRestId(r.restaurants[0].id);
    }).catch(() => {});
  }, [token]);

  useEffect(() => {
    if (!token || !initialGroupCode) return;
    const code = initialGroupCode.trim().toUpperCase();
    onConsumeInitialGroupCode?.();
    if (!code) return;
    setError('');
    setFeedback('');
    api
      .getGroup(token, code)
      .then((res) => {
        setActiveGroup(res.group);
        setFeedback(`Opened shared group ${res.group.shareCode}.`);
      })
      .catch((err) => {
        setError(err instanceof ApiClientError ? err.message : 'Shared group not found.');
      });
  }, [token, initialGroupCode, onConsumeInitialGroupCode]);

  useEffect(() => {
    const restId = activeGroup?.restaurantId || selectedRestId;
    if (!restId) return;
    api.getMenu(restId, token, true).then((r) => setMenuDishes(r.dishes)).catch(() => {});
  }, [activeGroup?.restaurantId, selectedRestId, token]);

  if (!user || !token) {
    return (
      <div className="max-w-3xl mx-auto px-5 md:px-8 py-20 text-center">
        <h1 className="font-display text-3xl font-bold text-[#181615]">Group orders</h1>
        <p className="text-sm text-[#615B56] mt-2">
          Create a shareable room so friends can add their own safe dishes to a single shared cart.
        </p>
        <button
          onClick={onOpenAuth}
          className="mt-6 px-6 py-3 text-sm font-semibold text-white bg-[#C84B1F] rounded-lg cursor-pointer"
        >
          Sign In
        </button>
      </div>
    );
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const res = await api.createGroup(token, title, selectedRestId || undefined);
      setActiveGroup(res.group);
      setGroups((prev) => [res.group, ...prev]);
      setFeedback(`Group created. Share code: ${res.group.shareCode}`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create group.');
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setError('');
    setFeedback('');
    try {
      const res = await api.getGroup(token, joinCode.trim());
      setActiveGroup(res.group);
      setJoinCode('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Group not found.');
    }
  };

  const handleAddItem = async (dishId: string) => {
    if (!activeGroup) return;
    setError('');
    setFeedback('');
    try {
      const res = await api.addGroupItem(token, activeGroup.shareCode, dishId, 1);
      setActiveGroup(res.group);
      setFeedback('Dish added with your dietary & allergen profile verified.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not add dish.');
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!activeGroup) return;
    setError('');
    setFeedback('');
    try {
      const res = await api.removeGroupItem(token, activeGroup.shareCode, itemId);
      setActiveGroup(res.group);
      setFeedback('Item removed from shared cart.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not remove item.');
    }
  };

  const handleCheckoutGroup = async () => {
    if (!activeGroup) return;
    setError('');
    try {
      const res = await api.checkoutGroup(token, activeGroup.shareCode);
      onCartLoaded(res.cart);
      onOpenCart();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not move group cart to checkout.');
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-5 md:px-8 py-10 space-y-8">
      <div>
        <h1 className="font-display text-3xl font-bold text-[#181615]">Group orders</h1>
        <p className="text-sm text-[#615B56] mt-1">
          Share a group code or link so everyone adds dishes under their own safety profile, then the organizer confirms the final order.
        </p>
      </div>

      {error && <div className="p-3.5 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-sm text-[#8E3110]">{error}</div>}
      {feedback && <div className="p-3.5 rounded-lg bg-[#F3F8F4] border border-[#C8DEC9] text-sm text-[#215129]">{feedback}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <form onSubmit={handleCreate} className="bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-4">
          <h2 className="font-display text-lg font-bold text-[#181615]">Start a group order</h2>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Group order title"
            required
            className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          />
          <select
            value={selectedRestId}
            onChange={(e) => setSelectedRestId(e.target.value)}
            className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          >
            {restaurants.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.city})
              </option>
            ))}
          </select>
          <button type="submit" className="px-4 py-2.5 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg cursor-pointer">
            Create Shareable Room
          </button>
        </form>

        <form onSubmit={handleJoin} className="bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-4">
          <h2 className="font-display text-lg font-bold text-[#181615]">Join with share code</h2>
          <input
            type="text"
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
            placeholder="Enter 8-character code"
            className="w-full px-3 py-2 text-sm font-mono bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          />
          <button type="submit" className="px-4 py-2.5 text-sm font-semibold text-white bg-[#181615] hover:bg-[#2E2A27] rounded-lg cursor-pointer">
            Open Group Cart
          </button>

          {groups.length > 0 && (
            <div className="pt-3 border-t border-[#E7E4DF]">
              <p className="text-xs text-[#615B56] mb-2">Your recent groups</p>
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setActiveGroup(g)}
                    className="px-3 py-1.5 text-xs font-medium bg-[#FAF9F7] border border-[#E7E4DF] rounded-md cursor-pointer hover:border-[#C84B1F]"
                  >
                    {g.title} · <span className="font-mono">{g.shareCode}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </form>
      </div>

      {activeGroup && (
        <div className="bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#E7E4DF]">
            <div>
              <h2 className="font-display text-xl font-bold text-[#181615] flex items-center gap-2">
                <Users className="w-5 h-5 text-[#C84B1F]" />
                <span>{activeGroup.title}</span>
              </h2>
              <p className="text-xs text-[#615B56] mt-1">
                {activeGroup.restaurantName || 'Any open restaurant'} · Code:{' '}
                <span className="font-mono font-semibold text-[#181615]">{activeGroup.shareCode}</span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(activeGroup.shareCode);
                  setFeedback(`Copied share code ${activeGroup.shareCode}.`);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy Code</span>
              </button>
              <button
                onClick={() => {
                  const link = `${window.location.origin}/?group=${encodeURIComponent(activeGroup.shareCode)}`;
                  navigator.clipboard?.writeText(link);
                  setFeedback(`Copied share link for ${activeGroup.shareCode}.`);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg cursor-pointer"
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>Copy Share Link</span>
              </button>
              {activeGroup.organizerUserId === user.userId && activeGroup.items.length > 0 && (
                <button
                  onClick={() => void handleCheckoutGroup()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg cursor-pointer"
                >
                  Load Into Cart (₹{activeGroup.subtotal})
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <h3 className="font-display text-sm font-bold text-[#181615] mb-3">Shared Cart Items</h3>
              {activeGroup.items.length === 0 ? (
                <p className="text-sm text-[#615B56]">No dishes added yet. Pick items on the right.</p>
              ) : (
                <div className="divide-y divide-[#E7E4DF]">
                  {activeGroup.items.map((item) => {
                    const canRemove =
                      activeGroup.status === 'OPEN' &&
                      (item.userId === user.userId || activeGroup.organizerUserId === user.userId);
                    return (
                      <div key={item.id} className="py-2.5 flex items-center justify-between gap-3 text-sm tabular-nums">
                        <div className="min-w-0">
                          <p className="font-medium text-[#181615] truncate">
                            {item.quantity}× {item.dishName}
                          </p>
                          <p className="text-xs text-[#615B56]">Added by {item.memberName}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-semibold">₹{item.lineTotal}</span>
                          {canRemove && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveItem(item.id)}
                              aria-label={`Remove ${item.dishName}`}
                              className="p-1.5 text-[#615B56] hover:text-[#8E3110] hover:bg-[#FDF2EE] rounded-md cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <h3 className="font-display text-sm font-bold text-[#181615] mb-3">
                Add safe dishes ({user.diet} profile)
              </h3>
              <div className="divide-y divide-[#E7E4DF] max-h-72 overflow-y-auto">
                {menuDishes.map((dish) => (
                  <div key={dish.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[#181615] truncate">{dish.name}</p>
                      <p className="text-xs text-[#615B56] tabular-nums">₹{dish.price} · {dish.spiceLevel}</p>
                    </div>
                    <button
                      onClick={() => void handleAddItem(dish.id)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-[#181615] hover:bg-[#C84B1F] rounded-lg cursor-pointer shrink-0"
                    >
                      <Plus className="w-3 h-3" />
                      <span>Add</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
