import { ArrowRight, Plus } from 'lucide-react';
import { getFoodImage, IMAGE_ASSETS } from '../images';
import type { AppView, Dish, HealthInfo, UserMemory, UserProfile } from '../types';

interface LandingViewProps {
  user: UserProfile | null;
  memory: UserMemory | null;
  recommendations: { mealPeriod: string; headline: string; dishes: Dish[] } | null;
  health: HealthInfo | null;
  onNavigate: (view: AppView) => void;
  onOpenAuth: () => void;
  onQuickAdd: (dish: Dish) => void;
  onOpenRestaurant: (restaurantId: string) => void;
  onAskGenie: (prompt: string) => void;
}

export function LandingView({
  user,
  memory,
  recommendations,
  health,
  onNavigate,
  onOpenAuth,
  onQuickAdd,
  onOpenRestaurant,
  onAskGenie,
}: LandingViewProps) {
  return (
    <div className="max-w-7xl mx-auto px-5 md:px-8">
      {/* Split Hero Section */}
      <section className="py-12 md:py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
        <div className="lg:col-span-6 flex flex-col justify-between py-2">
          <div>
            <p className="text-xs font-medium text-[#615B56] tracking-wide mb-4">
              {user ? `Delivering to ${user.city} · ${user.diet} profile` : 'Bengaluru · Mumbai · Delhi · Hyderabad · Chennai · Pune'}
            </p>
            <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.5rem] font-bold tracking-tight leading-[1.08] text-[#181615] max-w-xl [text-wrap:balance]">
              Safe, conversational food ordering powered by MCP.
            </h1>
            <p className="mt-5 text-base md:text-lg text-[#615B56] leading-relaxed max-w-lg">
              Tell Genie what you crave in English or Hinglish. Every dish is checked against your dietary rules, allergens, and budget before it ever reaches your cart.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                onClick={() => (user ? onNavigate('genie') : onOpenAuth())}
                className="inline-flex items-center gap-2 px-6 py-3 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#C84B1F]"
              >
                <span>{user ? 'Open Genie Assistant' : 'Start Ordering'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => onNavigate('discover')}
                className="px-6 py-3 text-sm font-semibold text-[#181615] bg-white hover:bg-[#F3F1ED] border border-[#E7E4DF] rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Browse Restaurants
              </button>
            </div>

            {user && memory?.lastRestaurant && (
              <div className="mt-8 pt-6 border-t border-[#E7E4DF]">
                <p className="text-sm text-[#615B56]">
                  Welcome back, {user.name}. Your last order was from{' '}
                  <span className="font-semibold text-[#181615]">{memory.lastRestaurant}</span>
                  {memory.recentSpice ? ` (${memory.recentSpice} spice)` : ''}.
                </p>
                <button
                  onClick={() => onAskGenie(`Would you show me my usual style from ${memory.lastRestaurant}?`)}
                  className="mt-2 text-sm font-semibold text-[#C84B1F] hover:underline cursor-pointer"
                >
                  Reorder similar with Genie
                </button>
              </div>
            )}
          </div>

          <div className="mt-10 pt-6 border-t border-[#E7E4DF] grid grid-cols-3 gap-6">
            <div>
              <p className="font-display text-2xl font-bold text-[#181615] tabular-nums">8</p>
              <p className="text-xs text-[#615B56] mt-0.5">Remote MCP tools</p>
            </div>
            <div>
              <p className="font-display text-2xl font-bold text-[#181615]">Fail-Closed</p>
              <p className="text-xs text-[#615B56] mt-0.5">Code-level safety checks</p>
            </div>
            <div>
              <p className="font-display text-2xl font-bold text-[#181615] tabular-nums">₹2,000</p>
              <p className="text-xs text-[#615B56] mt-0.5">Extra confirm threshold</p>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6">
          <div className="relative h-full min-h-[320px] lg:min-h-[460px] rounded-xl overflow-hidden bg-[#24201E]">
            <img
              src={IMAGE_ASSETS.hero}
              alt="Curated Indian dinner spread with paneer tikka, dal makhani, dum biryani, and garlic naan"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
            <div className="absolute bottom-0 left-0 right-0 p-6 md:p-8 text-white">
              <p className="text-xs font-medium text-white/80 mb-1">
                Live confirmation flow · Streamable HTTP MCP
              </p>
              <p className="font-display text-lg md:text-xl font-semibold leading-snug max-w-md">
                “Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian.”
              </p>
              <button
                onClick={() =>
                  onAskGenie(
                    'Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I am vegetarian.'
                  )
                }
                className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-white underline underline-offset-4 hover:text-[#F6C8B6] cursor-pointer"
              >
                <span>Try this exact request with Genie</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Time-Based Recommendations (Bonus D) */}
      {recommendations && recommendations.dishes.length > 0 && (
        <section className="py-12 border-t border-[#E7E4DF]">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
            <div>
              <p className="text-xs font-medium text-[#615B56] mb-1">
                {recommendations.mealPeriod} · Time-based picks
              </p>
              <h2 className="font-display text-2xl md:text-3xl font-bold text-[#181615]">
                {recommendations.headline}
              </h2>
            </div>
            <button
              onClick={() => onNavigate('discover')}
              className="text-sm font-semibold text-[#C84B1F] hover:underline whitespace-nowrap self-start sm:self-auto cursor-pointer"
            >
              Explore full catalog
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-7">
            {recommendations.dishes.map((dish) => (
              <article
                key={dish.id}
                className="group bg-white border border-[#E7E4DF] rounded-xl overflow-hidden transition-transform duration-200 hover:-translate-y-0.5 flex flex-col"
              >
                <button
                  onClick={() => onOpenRestaurant(dish.restaurantId)}
                  className="aspect-[4/3] w-full overflow-hidden bg-[#F0ECE6] cursor-pointer block"
                >
                  <img
                    src={getFoodImage(dish.imageKey)}
                    alt={dish.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                </button>
                <div className="p-5 flex-1 flex flex-col">
                  <p className="text-xs text-[#615B56]">
                    <span>{dish.restaurantName || dish.cuisine}</span>
                    <span aria-hidden="true"> · </span>
                    <span className="capitalize">{dish.dietType}</span>
                    {dish.isJainFriendly ? (
                      <>
                        <span aria-hidden="true"> · </span>
                        <span>Jain</span>
                      </>
                    ) : null}
                    <span aria-hidden="true"> · </span>
                    <span className="capitalize">{dish.spiceLevel.replace('_', ' ')}</span>
                  </p>
                  <button
                    onClick={() => onOpenRestaurant(dish.restaurantId)}
                    className="text-left mt-1.5 font-display text-base font-semibold text-[#181615] hover:text-[#C84B1F] transition-colors cursor-pointer"
                  >
                    {dish.name}
                  </button>
                  <p className="mt-1.5 text-sm text-[#615B56] line-clamp-2 flex-1">
                    {dish.description}
                  </p>
                  <div className="mt-4 pt-3 border-t border-[#E7E4DF] flex items-center justify-between">
                    <span className="font-display text-base font-bold text-[#181615] tabular-nums">
                      ₹{dish.price}
                    </span>
                    <button
                      onClick={() => onQuickAdd(dish)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#181615] bg-[#FAF9F7] hover:bg-[#C84B1F] hover:text-white border border-[#E7E4DF] hover:border-[#C84B1F] rounded-lg transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {/* Quiet Editorial How It Works */}
      <section className="py-12 border-t border-[#E7E4DF] grid grid-cols-1 md:grid-cols-3 gap-8">
        <div>
          <h3 className="font-display text-lg font-semibold text-[#181615]">
            01. Code-level safety guardrails
          </h3>
          <p className="mt-2 text-sm text-[#615B56] leading-relaxed">
            Allergens, vegetarian, Jain, and eggetarian rules are enforced in backend business logic on both cart addition and order placement—never trusted solely to AI prompts.
          </p>
        </div>
        <div>
          <h3 className="font-display text-lg font-semibold text-[#181615]">
            02. Single-use confirmation IDs
          </h3>
          <p className="mt-2 text-sm text-[#615B56] leading-relaxed">
            Every order requires an expiring, single-use confirmation ID returned by preview_order and bound strictly to your user ID and exact cart snapshot.
          </p>
        </div>
        <div>
          <h3 className="font-display text-lg font-semibold text-[#181615]">
            03. Official remote MCP server
          </h3>
          <p className="mt-2 text-sm text-[#615B56] leading-relaxed">
            Genie calls the exact same Streamable HTTP /mcp endpoint and eight tools available to external MCP clients using per-user bearer authentication.
          </p>
        </div>
      </section>

      {/* Footer */}
      <footer className="py-8 border-t border-[#E7E4DF] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-[#615B56]">
        <p>Twiggy Genie · India AI Open — AI Engineer Track</p>
        {health && (
          <p className="tabular-nums">
            Catalog: {health.dataset.restaurantCount} restaurants · {health.dataset.dishCount} dishes ({health.dataset.label})
          </p>
        )}
      </footer>
    </div>
  );
}
