import { ShoppingBag } from 'lucide-react';
import type { AppView, UserProfile } from '../types';

interface HeaderProps {
  currentView: AppView;
  onNavigate: (view: AppView) => void;
  user: UserProfile | null;
  cartCount: number;
  onOpenCart: () => void;
  onOpenAuth: () => void;
}

const NAV_ITEMS: Array<{ view: AppView; label: string }> = [
  { view: 'discover', label: 'Discover' },
  { view: 'genie', label: 'Genie' },
  { view: 'orders', label: 'Orders' },
  { view: 'groups', label: 'Groups' },
  { view: 'profile', label: 'Profile' },
];

export function Header({
  currentView,
  onNavigate,
  user,
  cartCount,
  onOpenCart,
  onOpenAuth,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-30 bg-[#FAF9F7]/95 backdrop-blur-sm border-b border-[#E7E4DF]">
      <div className="max-w-7xl mx-auto px-5 md:px-8 h-16 flex items-center justify-between gap-8">
        {/* Zone 1: Single text element wordmark */}
        <button
          onClick={() => onNavigate('landing')}
          className="font-display text-lg font-bold tracking-tight text-[#181615] hover:text-[#C84B1F] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C84B1F] rounded"
        >
          Twiggy Genie
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#615B56]" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const active =
              currentView === item.view || (currentView === 'restaurant' && item.view === 'discover');
            return (
              <button
                key={item.view}
                onClick={() => onNavigate(item.view)}
                className={`relative py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C84B1F] rounded ${
                  active ? 'text-[#181615] font-semibold' : 'hover:text-[#181615]'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute left-0 right-0 -bottom-[19px] h-[2px] bg-[#C84B1F]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single primary action */}
        <div className="flex items-center shrink-0">
          {user ? (
            <button
              onClick={onOpenCart}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#C84B1F]"
            >
              <ShoppingBag className="w-4 h-4" aria-hidden="true" />
              <span className="tabular-nums">Cart ({cartCount})</span>
            </button>
          ) : (
            <button
              onClick={onOpenAuth}
              className="px-4 py-2 text-sm font-medium text-white bg-[#181615] hover:bg-[#2E2A27] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#181615]"
            >
              Sign In
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
