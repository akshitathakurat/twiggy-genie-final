import { useCallback, useEffect, useState } from 'react';
import { api, streamOrderEvents } from './api';
import { AuthModal } from './components/AuthModal';
import { CartDrawer } from './components/CartDrawer';
import { DiscoverView } from './components/DiscoverView';
import { GenieChatView } from './components/GenieChatView';
import { GroupOrderView } from './components/GroupOrderView';
import { Header } from './components/Header';
import { LandingView } from './components/LandingView';
import { OrdersView } from './components/OrdersView';
import { ProfileView } from './components/ProfileView';
import { RestaurantDetailView } from './components/RestaurantDetailView';
import type {
  AppView,
  Cart,
  Dish,
  HealthInfo,
  Order,
  UserMemory,
  UserProfile,
} from './types';

export default function App() {
  const [view, setView] = useState<AppView>('landing');
  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string | null>(null);
  // Session token kept strictly in React memory (never localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [memory, setMemory] = useState<UserMemory | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [recommendations, setRecommendations] = useState<{
    mealPeriod: string;
    headline: string;
    dishes: Dish[];
  } | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [pendingGeniePrompt, setPendingGeniePrompt] = useState<string | null>(null);
  const [initialGroupCode, setInitialGroupCode] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);

  const showToast = useCallback((type: 'ok' | 'error', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 3800);
  }, []);

  useEffect(() => {
    api.health().then(setHealth).catch(() => {});
    const params = new URLSearchParams(window.location.search);
    const restParam = params.get('restaurant');
    const grpParam = params.get('group');
    if (restParam) {
      setSelectedRestaurantId(restParam);
      setView('restaurant');
    } else if (grpParam) {
      setInitialGroupCode(grpParam.toUpperCase());
      setView('groups');
    }
  }, []);

  useEffect(() => {
    api
      .getRecommendations(token, new Date().getHours())
      .then(setRecommendations)
      .catch(() => {});
  }, [token, user?.diet, user?.city]);

  const refreshUserData = useCallback(async (activeToken: string) => {
    const [cartRes, ordersRes, memRes] = await Promise.all([
      api.getCart(activeToken),
      api.listOrders(activeToken),
      api.getMemory(activeToken),
    ]);
    setCart(cartRes.cart);
    setOrders(ordersRes.orders);
    setMemory(memRes.memory);
  }, []);

  useEffect(() => {
    if (!token) {
      setCart(null);
      setOrders([]);
      setMemory(null);
      return;
    }
    void refreshUserData(token).catch(() => {});

    // G3: Live order tracking via SSE using Authorization: Bearer header (never URL query param)
    const stopStream = streamOrderEvents(token, (evt) => {
      api.listOrders(token).then((r) => setOrders(r.orders)).catch(() => {});
      showToast('ok', `Order ${evt.orderId} is now ${evt.status.replace(/_/g, ' ')}`);
    });
    return () => {
      stopStream();
    };
  }, [token, refreshUserData, showToast]);

  const handleAuthenticated = (newToken: string, profile: UserProfile) => {
    setToken(newToken);
    setUser(profile);
    showToast('ok', `Signed in as ${profile.name} (${profile.diet})`);
  };

  const handleLogout = () => {
    if (token) {
      api.logout(token).catch(() => {});
    }
    setToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
    setMemory(null);
    setView('landing');
    showToast('ok', 'Logged out.');
  };

  const handleAddDish = async (dish: Dish) => {
    if (!token) {
      setAuthModalOpen(true);
      throw new Error('Please sign in first to add items to your cart.');
    }
    const res = await api.addToCart(token, { dishId: dish.id, quantity: 1 });
    setCart(res.cart);
    showToast('ok', `Added ${dish.name} to cart.`);
  };

  const handleQuickAdd = (dish: Dish) => {
    void handleAddDish(dish).catch((err) => {
      if (token) showToast('error', err instanceof Error ? err.message : 'Unable to add dish.');
    });
  };

  const handleOpenRestaurant = (restaurantId: string) => {
    setSelectedRestaurantId(restaurantId);
    setView('restaurant');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleAskGenie = (prompt: string) => {
    if (!token) {
      setAuthModalOpen(true);
      return;
    }
    setPendingGeniePrompt(prompt);
    setView('genie');
  };

  const handleOrderPlaced = (order: Order) => {
    setOrders((prev) => [order, ...prev]);
    if (token) {
      api.getCart(token).then((r) => setCart(r.cart)).catch(() => {});
      api.getMemory(token).then((r) => setMemory(r.memory)).catch(() => {});
    }
    setView('orders');
    showToast('ok', `Order ${order.id} placed successfully!`);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F7] text-[#181615]">
      <Header
        currentView={view}
        onNavigate={(next) => {
          setView(next);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        user={user}
        cartCount={cart?.itemCount || 0}
        onOpenCart={() => setCartOpen(true)}
        onOpenAuth={() => setAuthModalOpen(true)}
      />

      {/* Compact Mobile Navigation Row */}
      <nav className="md:hidden flex items-center justify-around px-2 py-2 bg-white border-b border-[#E7E4DF] text-xs font-medium">
        {(['discover', 'genie', 'orders', 'groups', 'profile'] as AppView[]).map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`px-2 py-1 rounded capitalize cursor-pointer ${
              view === v ? 'text-[#C84B1F] font-semibold' : 'text-[#615B56]'
            }`}
          >
            {v}
          </button>
        ))}
      </nav>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-lg shadow-lg border text-sm font-medium max-w-sm ${
            toast.type === 'ok'
              ? 'bg-[#181615] text-white border-[#181615]'
              : 'bg-[#8E3110] text-white border-[#8E3110]'
          }`}
        >
          {toast.text}
        </div>
      )}

      <main className="flex-1">
        {view === 'landing' && (
          <LandingView
            user={user}
            memory={memory}
            recommendations={recommendations}
            health={health}
            onNavigate={setView}
            onOpenAuth={() => setAuthModalOpen(true)}
            onQuickAdd={handleQuickAdd}
            onOpenRestaurant={handleOpenRestaurant}
            onAskGenie={handleAskGenie}
          />
        )}

        {view === 'discover' && (
          <DiscoverView
            token={token}
            user={user}
            health={health}
            onSelectRestaurant={handleOpenRestaurant}
          />
        )}

        {view === 'restaurant' && selectedRestaurantId && (
          <RestaurantDetailView
            restaurantId={selectedRestaurantId}
            token={token}
            user={user}
            onBack={() => setView('discover')}
            onDishAdded={handleAddDish}
          />
        )}

        {view === 'genie' && (
          <GenieChatView
            token={token}
            user={user}
            memory={memory}
            cart={cart}
            pendingPrompt={pendingGeniePrompt}
            onConsumePendingPrompt={() => setPendingGeniePrompt(null)}
            onCartUpdated={setCart}
            onOpenCart={() => setCartOpen(true)}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}

        {view === 'orders' && (
          <OrdersView
            token={token}
            user={user}
            orders={orders}
            onOrdersChanged={setOrders}
            onCartLoaded={(nextCart) => {
              setCart(nextCart);
              setCartOpen(true);
            }}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}

        {view === 'groups' && (
          <GroupOrderView
            token={token}
            user={user}
            initialGroupCode={initialGroupCode}
            onConsumeInitialGroupCode={() => setInitialGroupCode(null)}
            onCartLoaded={setCart}
            onOpenCart={() => setCartOpen(true)}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}

        {view === 'profile' && (
          <ProfileView
            token={token}
            user={user}
            memory={memory}
            onUserUpdated={(updated) => {
              setUser(updated);
              if (token) void refreshUserData(token);
            }}
            onLogout={handleLogout}
            onOpenAuth={() => setAuthModalOpen(true)}
          />
        )}
      </main>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      <CartDrawer
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        token={token}
        cart={cart}
        onCartUpdated={setCart}
        onOrderPlaced={handleOrderPlaced}
      />
    </div>
  );
}
