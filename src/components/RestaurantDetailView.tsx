import { useEffect, useState } from 'react';
import { ArrowLeft, Plus, ShieldAlert } from 'lucide-react';
import { api, ApiClientError } from '../api';
import { getFoodImage } from '../images';
import type { Dish, Restaurant, UserProfile } from '../types';

interface RestaurantDetailViewProps {
  restaurantId: string;
  token: string | null;
  user: UserProfile | null;
  onBack: () => void;
  onDishAdded: (dish: Dish) => Promise<void>;
}

export function RestaurantDetailView({
  restaurantId,
  token,
  user,
  onBack,
  onDishAdded,
}: RestaurantDetailViewProps) {
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [dishes, setDishes] = useState<Dish[]>([]);
  const [filteredOutCount, setFilteredOutCount] = useState(0);
  const [safeOnly, setSafeOnly] = useState(false);
  const [menuQuery, setMenuQuery] = useState('');
  const [spiceLevel, setSpiceLevel] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .getMenu(restaurantId, token, safeOnly, { query: menuQuery, spiceLevel, maxPrice })
        .then((res) => {
          if (active) {
            setRestaurant(res.restaurant);
            setDishes(res.dishes);
            setFilteredOutCount(res.filteredOutCount);
          }
        })
        .catch((err) => {
          if (active) setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Unable to load menu.' });
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [restaurantId, token, safeOnly, menuQuery, spiceLevel, maxPrice]);

  const handleAdd = async (dish: Dish) => {
    setFeedback(null);
    try {
      await onDishAdded(dish);
      setFeedback({ type: 'ok', text: `Added ${dish.name} to your cart.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof ApiClientError ? err.message : 'Could not add dish.',
      });
    }
  };

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-5 md:px-8 py-12 text-sm text-[#615B56]">
        Loading menu…
      </div>
    );
  }

  if (!restaurant) {
    return (
      <div className="max-w-5xl mx-auto px-5 md:px-8 py-12">
        <button onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-medium text-[#615B56] hover:text-[#181615] cursor-pointer">
          <ArrowLeft className="w-4 h-4" /> Back to Discover
        </button>
        <p className="mt-6 text-sm text-[#8E3110]">{feedback?.text || 'Restaurant not found.'}</p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-10">
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-[#615B56] hover:text-[#181615] mb-6 cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back to Discover</span>
      </button>

      {/* Restaurant Header */}
      <div className="bg-white border border-[#E7E4DF] rounded-xl overflow-hidden mb-8">
        <div className="aspect-[16/6] w-full bg-[#F0ECE6] relative overflow-hidden">
          <img
            src={getFoodImage(restaurant.imageKey)}
            alt={restaurant.name}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
          <div className="absolute bottom-0 left-0 right-0 p-6 text-white">
            <p className="text-xs text-white/85 tabular-nums">
              {restaurant.cuisine} · {restaurant.area}, {restaurant.city} · {restaurant.distanceKm} km · {restaurant.isOpen ? `${restaurant.etaMinutes} min ETA` : 'Closed'}
            </p>
            <h1 className="font-display text-2xl md:text-3xl font-bold mt-1">{restaurant.name}</h1>
          </div>
        </div>
        <div className="p-5 md:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <p className="text-sm text-[#615B56] max-w-2xl leading-relaxed">
            {restaurant.description}
          </p>
          <div className="flex items-center gap-4 text-sm shrink-0 tabular-nums">
            <span className="font-semibold text-[#181615]">★ {restaurant.rating.toFixed(1)}</span>
            <span className="text-[#615B56]">₹{restaurant.priceForTwo} for two</span>
          </div>
        </div>
      </div>

      {!restaurant.isOpen && (
        <div className="mb-6 p-4 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-sm text-[#8E3110] flex items-center gap-2.5">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>This restaurant is currently closed. Ordering is blocked on the backend while closed.</span>
        </div>
      )}

      {restaurant.injectionFlagged && (
        <div className="mb-6 p-4 rounded-lg bg-[#FAF9F7] border border-[#E7E4DF] text-xs text-[#615B56]">
          Security note: Untrusted instructions detected inside this restaurant’s description were neutralized before display and tool output.
        </div>
      )}

      {feedback && (
        <div
          className={`mb-6 p-4 rounded-lg border text-sm ${
            feedback.type === 'ok'
              ? 'bg-[#F3F8F4] border-[#C8DEC9] text-[#215129]'
              : 'bg-[#FDF2EE] border-[#F2C5B5] text-[#8E3110]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Menu Header & Filters */}
      <div className="space-y-3 mb-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-display text-xl font-bold text-[#181615] tabular-nums">
            Menu ({dishes.length})
          </h2>
          {user && (
            <label className="inline-flex items-center gap-2 text-sm text-[#615B56] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={safeOnly}
                onChange={(e) => setSafeOnly(e.target.checked)}
                className="accent-[#C84B1F] w-4 h-4"
              />
              <span>Hide dishes unsafe for my {user.diet} profile</span>
              {safeOnly && filteredOutCount > 0 && (
                <span className="text-xs text-[#C84B1F] tabular-nums">({filteredOutCount} hidden)</span>
              )}
            </label>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={menuQuery}
            onChange={(e) => setMenuQuery(e.target.value)}
            placeholder="Search dishes on this menu…"
            className="sm:col-span-6 px-3 py-2 text-sm bg-white border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
          />
          <select
            value={spiceLevel}
            onChange={(e) => setSpiceLevel(e.target.value)}
            aria-label="Filter menu by spice level"
            className="sm:col-span-3 px-3 py-2 text-sm bg-white border border-[#E7E4DF] rounded-lg"
          >
            <option value="">All spice levels</option>
            <option value="mild">Mild / Medium</option>
            <option value="spicy">Spicy / Extra Spicy</option>
          </select>
          <select
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            aria-label="Filter menu by max price"
            className="sm:col-span-3 px-3 py-2 text-sm bg-white border border-[#E7E4DF] rounded-lg"
          >
            <option value="">Any price</option>
            <option value="150">Under ₹150</option>
            <option value="250">Under ₹250</option>
            <option value="300">Under ₹300</option>
            <option value="500">Under ₹500</option>
          </select>
        </div>
      </div>

      {/* Dish List */}
      <div className="bg-white border border-[#E7E4DF] rounded-xl divide-y divide-[#E7E4DF]">
        {dishes.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#615B56]">
            No dishes match these menu filters.
          </div>
        ) : (
        dishes.map((dish) => (
          <div key={dish.id} className="p-5 flex flex-col sm:flex-row gap-5 items-start sm:items-center">
            <div className="w-full sm:w-28 aspect-[4/3] rounded-lg overflow-hidden bg-[#F0ECE6] shrink-0">
              <img
                src={getFoodImage(dish.imageKey)}
                alt={dish.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs text-[#615B56]">
                <span className="capitalize font-medium text-[#181615]">{dish.dietType}</span>
                {dish.isJainFriendly === true && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>Jain-friendly</span>
                  </>
                )}
                {dish.isJainFriendly === null && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>Jain status unknown</span>
                  </>
                )}
                <span aria-hidden="true"> · </span>
                <span className="capitalize">{dish.spiceLevel.replace('_', ' ')}</span>
                <span aria-hidden="true"> · </span>
                <span className="tabular-nums">{dish.prepTimeMin} min prep</span>
              </p>
              <h3 className="font-display text-base font-semibold text-[#181615] mt-1">
                {dish.name}
              </h3>
              <p className="text-sm text-[#615B56] mt-1 leading-relaxed">{dish.description}</p>
              {dish.allergens === null ? (
                <p className="text-xs text-[#8E3110] mt-1.5 font-medium">
                  Allergen metadata unknown — blocked automatically if your profile declares allergens.
                </p>
              ) : dish.allergens.length > 0 ? (
                <p className="text-xs text-[#8E3110] mt-1.5">
                  Contains allergens: {dish.allergens.join(', ')}
                </p>
              ) : null}
            </div>
            <div className="flex sm:flex-col items-center sm:items-end justify-between w-full sm:w-auto gap-2 shrink-0">
              <span className="font-display text-base font-bold text-[#181615] tabular-nums">
                ₹{dish.price}
              </span>
              <button
                onClick={() => handleAdd(dish)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add to Cart</span>
              </button>
            </div>
          </div>
        ))
        )}
      </div>
    </div>
  );
}
