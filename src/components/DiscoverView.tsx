import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '../api';
import { getFoodImage } from '../images';
import type { HealthInfo, Restaurant, UserProfile } from '../types';

interface DiscoverViewProps {
  token: string | null;
  user: UserProfile | null;
  health: HealthInfo | null;
  onSelectRestaurant: (restaurantId: string) => void;
}

const FALLBACK_CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const FALLBACK_CUISINES = ['South Indian', 'North Indian', 'Biryani', 'Chinese', 'Street Food', 'Healthy', 'Desserts', 'Seafood'];
const PAGE_SIZE = 24;

export function DiscoverView({ token, user, health, onSelectRestaurant }: DiscoverViewProps) {
  const [query, setQuery] = useState('');
  const [city, setCity] = useState(user?.city || '');
  const [cuisine, setCuisine] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [jainOnly, setJainOnly] = useState(user?.diet === 'jain');
  const [openOnly, setOpenOnly] = useState(false);
  const [minRating, setMinRating] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [sortBy, setSortBy] = useState<'rating' | 'eta' | 'price_asc' | ''>('');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [cityOptions, setCityOptions] = useState<string[]>(FALLBACK_CITIES);
  const [cuisineOptions, setCuisineOptions] = useState<string[]>(FALLBACK_CUISINES);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .getCatalogMeta()
      .then((meta) => {
        if (meta.cities.length > 0) {
          setCityOptions(meta.cities);
          setCity((prev) => {
            if (!prev) return prev;
            const lower = prev.toLowerCase();
            if (lower === 'bangalore' && !meta.cities.some((c) => c.toLowerCase() === 'bangalore') && meta.cities.some((c) => c.toLowerCase() === 'bengaluru')) {
              return meta.cities.find((c) => c.toLowerCase() === 'bengaluru') || prev;
            }
            if (lower === 'bengaluru' && !meta.cities.some((c) => c.toLowerCase() === 'bengaluru') && meta.cities.some((c) => c.toLowerCase() === 'bangalore')) {
              return meta.cities.find((c) => c.toLowerCase() === 'bangalore') || prev;
            }
            return prev;
          });
        }
        if (meta.cuisines.length > 0) setCuisineOptions(meta.cuisines);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    setVisibleCount(PAGE_SIZE);
    const timer = setTimeout(() => {
      api
        .searchRestaurants(
          { query, city, cuisine, vegOnly, jainOnly, minRating, maxEta, maxPrice, openOnly, sortBy },
          token
        )
        .then((res) => {
          if (active) setRestaurants(res.restaurants);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : 'Failed to load restaurants.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, city, cuisine, vegOnly, jainOnly, minRating, maxEta, maxPrice, openOnly, sortBy, token]);

  return (
    <div className="max-w-7xl mx-auto px-5 md:px-8 py-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#181615]">Discover restaurants</h1>
          <p className="text-sm text-[#615B56] mt-1">
            Filter by cuisine, city, rating, price, and distance-calculated delivery ETA.
          </p>
        </div>
        {health && !health.dataset.officialDatasetImported && (
          <p className="text-xs text-[#615B56] max-w-md">
            {health.dataset.isSyntheticFallback ? (
              <>
                Showing <span className="font-semibold text-[#181615]">synthetic fallback dataset (NOT official)</span>. Run <span className="font-mono text-[#181615]">npm run db:import-official</span> to load the official catalog into Turso.
              </>
            ) : (
              <>
                Showing built-in development catalog. Set <span className="font-mono text-[#181615]">DATASET_MODE=synthetic</span> for the 120/3,000 synthetic fallback or run <span className="font-mono text-[#181615]">npm run db:import-official</span> for the official dataset.
              </>
            )}
          </p>
        )}
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white border border-[#E7E4DF] rounded-xl p-4 md:p-5 mb-8 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-[#615B56] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search dishes, restaurants, or areas…"
              className="w-full pl-9 pr-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
            />
          </div>
          <select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            aria-label="Filter by city"
            className="md:col-span-2 px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          >
            <option value="">All cities</option>
            {cityOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            aria-label="Filter by cuisine"
            className="md:col-span-2 px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          >
            <option value="">All cuisines</option>
            {cuisineOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
            aria-label="Filter by maximum ETA"
            className="md:col-span-1 px-2.5 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          >
            <option value="">Any ETA</option>
            <option value="25">≤ 25 min</option>
            <option value="30">≤ 30 min</option>
            <option value="40">≤ 40 min</option>
          </select>
          <select
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            aria-label="Filter by max dish price"
            className="md:col-span-2 px-2.5 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
          >
            <option value="">Any price</option>
            <option value="200">Dishes ≤ ₹200</option>
            <option value="300">Dishes ≤ ₹300</option>
            <option value="500">Dishes ≤ ₹500</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E7E4DF]">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setVegOnly((v) => !v)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                vegOnly ? 'bg-[#181615] text-white border-[#181615]' : 'bg-[#FAF9F7] text-[#615B56] border-[#E7E4DF] hover:text-[#181615]'
              }`}
            >
              Pure Veg
            </button>
            <button
              onClick={() => setJainOnly((v) => !v)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                jainOnly ? 'bg-[#181615] text-white border-[#181615]' : 'bg-[#FAF9F7] text-[#615B56] border-[#E7E4DF] hover:text-[#181615]'
              }`}
            >
              Jain Options
            </button>
            <button
              onClick={() => setOpenOnly((v) => !v)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                openOnly ? 'bg-[#181615] text-white border-[#181615]' : 'bg-[#FAF9F7] text-[#615B56] border-[#E7E4DF] hover:text-[#181615]'
              }`}
            >
              Open Now
            </button>
            <select
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              aria-label="Minimum rating"
              className="px-2.5 py-1.5 text-xs font-medium bg-[#FAF9F7] text-[#615B56] border border-[#E7E4DF] rounded-md"
            >
              <option value="">Any rating</option>
              <option value="4.5">4.5+</option>
              <option value="4.0">4.0+</option>
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'rating' | 'eta' | 'price_asc' | '')}
              aria-label="Sort restaurants"
              className="px-2.5 py-1.5 text-xs font-medium bg-[#FAF9F7] text-[#615B56] border border-[#E7E4DF] rounded-md"
            >
              <option value="">Sort: Recommended</option>
              <option value="rating">Top Rated</option>
              <option value="eta">Fastest ETA</option>
              <option value="price_asc">Price: Low to High</option>
            </select>
          </div>
          <span className="text-xs text-[#615B56] tabular-nums">
            {loading ? 'Searching…' : `${restaurants.length} restaurant${restaurants.length === 1 ? '' : 's'} found`}
          </span>
        </div>
      </div>

      {error && (
        <div className="mb-6 p-4 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-sm text-[#8E3110]">
          {error}
        </div>
      )}

      {!loading && restaurants.length === 0 ? (
        <div className="py-16 text-center bg-white border border-[#E7E4DF] rounded-xl">
          <p className="font-display text-lg font-semibold text-[#181615]">No restaurants match these filters</p>
          <p className="text-sm text-[#615B56] mt-1">Try broadening your city, cuisine, or delivery ETA filter.</p>
          <button
            onClick={() => {
              setQuery('');
              setCity('');
              setCuisine('');
              setVegOnly(false);
              setJainOnly(false);
              setOpenOnly(false);
              setMinRating('');
              setMaxEta('');
              setMaxPrice('');
            }}
            className="mt-4 px-4 py-2 text-sm font-semibold text-white bg-[#C84B1F] rounded-lg cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-7">
            {restaurants.slice(0, visibleCount).map((rest) => (
              <button
                key={rest.id}
                onClick={() => onSelectRestaurant(rest.id)}
                className={`group text-left bg-white border border-[#E7E4DF] rounded-xl overflow-hidden transition-transform duration-200 hover:-translate-y-0.5 cursor-pointer flex flex-col ${
                  !rest.isOpen ? 'opacity-75' : ''
                }`}
              >
                <div className="aspect-[4/3] w-full overflow-hidden bg-[#F0ECE6] relative">
                  <img
                    src={getFoodImage(rest.imageKey)}
                    alt={rest.name}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                  {!rest.isOpen && (
                    <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                      <span className="text-xs font-semibold text-white tracking-wide">Currently Closed</span>
                    </div>
                  )}
                </div>
                <div className="p-5 flex-1 flex flex-col">
                  <p className="text-xs text-[#615B56] tabular-nums">
                    <span>{rest.cuisine}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{rest.city}</span>
                    <span aria-hidden="true"> · </span>
                    <span>{rest.isOpen ? `${rest.etaMinutes} min` : 'Closed'}</span>
                  </p>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <h2 className="font-display text-lg font-semibold text-[#181615] group-hover:text-[#C84B1F] transition-colors truncate">
                      {rest.name}
                    </h2>
                    <span className="text-sm font-semibold text-[#181615] tabular-nums shrink-0">
                      ★ {rest.rating.toFixed(1)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm text-[#615B56] line-clamp-2 flex-1">
                    {rest.description}
                  </p>
                  <div className="mt-4 pt-3 border-t border-[#E7E4DF] flex items-center justify-between text-xs text-[#615B56] tabular-nums">
                    <span>₹{rest.priceForTwo} for two</span>
                    <span>
                      {rest.distanceKm} km
                      {rest.hasJainOptions ? ' · Jain' : ''}
                      {rest.isVegOnly ? ' · Pure Veg' : ''}
                    </span>
                  </div>
                </div>
              </button>
            ))}
          </div>

          {restaurants.length > visibleCount && (
            <div className="mt-10 text-center">
              <button
                onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
                className="px-6 py-2.5 text-sm font-semibold text-[#181615] bg-white hover:bg-[#F3F1ED] border border-[#E7E4DF] rounded-lg cursor-pointer"
              >
                Load more ({restaurants.length - visibleCount} remaining)
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
