import { useEffect, useState } from 'react';
import { Copy, LogOut } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { DietPreference, SpiceLevel, UserMemory, UserProfile } from '../types';

interface ProfileViewProps {
  token: string | null;
  user: UserProfile | null;
  memory: UserMemory | null;
  onUserUpdated: (user: UserProfile) => void;
  onLogout: () => void;
  onOpenAuth: () => void;
}

const COMMON_ALLERGENS = ['peanuts', 'dairy', 'gluten', 'nuts', 'soy', 'shellfish', 'egg', 'sesame'];

export function ProfileView({
  token,
  user,
  memory,
  onUserUpdated,
  onLogout,
  onOpenAuth,
}: ProfileViewProps) {
  const [name, setName] = useState(user?.name || '');
  const [address, setAddress] = useState(user?.address || '');
  const [city, setCity] = useState(user?.city || 'Bangalore');
  const [diet, setDiet] = useState<DietPreference>(user?.diet || 'veg');
  const [allergens, setAllergens] = useState<string[]>(user?.allergens || []);
  const [defaultBudget, setDefaultBudget] = useState(user?.defaultBudget || 500);
  const [spicePreference, setSpicePreference] = useState<SpiceLevel>(user?.spicePreference || 'medium');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!user) return;
    setName(user.name);
    setAddress(user.address);
    setCity(user.city);
    setDiet(user.diet);
    setAllergens(user.allergens);
    setDefaultBudget(user.defaultBudget);
    setSpicePreference(user.spicePreference);
    setMessage('');
    setError('');
  }, [user]);

  if (!user || !token) {
    return (
      <div className="max-w-3xl mx-auto px-5 md:px-8 py-20 text-center">
        <h1 className="font-display text-3xl font-bold text-[#181615]">Dietary profile & MCP access</h1>
        <p className="text-sm text-[#615B56] mt-2">
          Sign in to configure your diet, allergen exclusions, delivery address, and budget.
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

  const toggleAllergen = (alg: string) => {
    setAllergens((prev) => (prev.includes(alg) ? prev.filter((a) => a !== alg) : [...prev, alg]));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const res = await api.updateProfile(token, {
        name,
        address,
        city,
        diet,
        allergens,
        defaultBudget: Number(defaultBudget) || 500,
        spicePreference,
      });
      onUserUpdated(res.user);
      setMessage('Profile updated. Any pending order confirmation IDs were invalidated for safety.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const mcpUrl = `${window.location.origin}/mcp`;

  return (
    <div className="max-w-5xl mx-auto px-5 md:px-8 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold text-[#181615]">Profile & preferences</h1>
          <p className="text-sm text-[#615B56] mt-1">{user.email}</p>
        </div>
        <button
          onClick={onLogout}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#615B56] hover:text-[#181615] bg-white border border-[#E7E4DF] rounded-lg cursor-pointer self-start sm:self-auto"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Log Out</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form onSubmit={handleSave} className="lg:col-span-7 bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-5">
          {message && <div className="p-3 rounded-lg bg-[#F3F8F4] border border-[#C8DEC9] text-xs text-[#215129]">{message}</div>}
          {error && <div className="p-3 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-xs text-[#8E3110]">{error}</div>}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#615B56] mb-1">Full Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#615B56] mb-1">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
              >
                <option value="Bengaluru">Bengaluru</option>
                <option value="Bangalore">Bangalore</option>
                <option value="Mumbai">Mumbai</option>
                <option value="Delhi">Delhi</option>
                <option value="Hyderabad">Hyderabad</option>
                <option value="Pune">Pune</option>
                <option value="Chennai">Chennai</option>
                <option value="Kolkata">Kolkata</option>
                <option value="Ahmedabad">Ahmedabad</option>
                <option value="Jaipur">Jaipur</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#615B56] mb-1">Delivery Address</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#615B56] mb-1.5">Dietary Preference</label>
            <div className="grid grid-cols-4 gap-2">
              {(['veg', 'jain', 'eggetarian', 'nonveg'] as DietPreference[]).map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setDiet(opt)}
                  className={`py-2 text-xs font-medium rounded-lg border capitalize cursor-pointer ${
                    diet === opt
                      ? 'bg-[#C84B1F] text-white border-[#C84B1F]'
                      : 'bg-[#FAF9F7] text-[#181615] border-[#E7E4DF]'
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#615B56] mb-1.5">Blocked Allergens</label>
            <div className="flex flex-wrap gap-2">
              {COMMON_ALLERGENS.map((alg) => (
                <button
                  key={alg}
                  type="button"
                  onClick={() => toggleAllergen(alg)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border capitalize cursor-pointer ${
                    allergens.includes(alg)
                      ? 'bg-[#181615] text-white border-[#181615]'
                      : 'bg-white text-[#615B56] border-[#E7E4DF]'
                  }`}
                >
                  {alg}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#615B56] mb-1">Default Budget (₹)</label>
              <input
                type="number"
                min={100}
                step={50}
                value={defaultBudget}
                onChange={(e) => setDefaultBudget(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#615B56] mb-1">Spice Preference</label>
              <select
                value={spicePreference}
                onChange={(e) => setSpicePreference(e.target.value as SpiceLevel)}
                className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg"
              >
                <option value="mild">Mild</option>
                <option value="medium">Medium</option>
                <option value="spicy">Spicy</option>
                <option value="extra_spicy">Extra Spicy</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] rounded-lg cursor-pointer disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Preferences'}
          </button>
        </form>

        <aside className="lg:col-span-5 space-y-5">
          {/* Isolated Preference Memory (G2) */}
          <div className="bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-3">
            <h2 className="font-display text-base font-bold text-[#181615]">Order memory (isolated)</h2>
            {memory && memory.totalOrders > 0 ? (
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-[#615B56]">Completed orders</dt>
                  <dd className="font-semibold tabular-nums">{memory.totalOrders}</dd>
                </div>
                {memory.lastRestaurant && (
                  <div className="flex justify-between">
                    <dt className="text-[#615B56]">Last restaurant</dt>
                    <dd className="font-semibold">{memory.lastRestaurant}</dd>
                  </div>
                )}
                {memory.recentSpice && (
                  <div className="flex justify-between">
                    <dt className="text-[#615B56]">Usual spice</dt>
                    <dd className="font-semibold capitalize">{memory.recentSpice}</dd>
                  </div>
                )}
                {memory.lastOrderSummary && (
                  <div className="pt-2 border-t border-[#E7E4DF]">
                    <dt className="text-xs text-[#615B56]">Last order</dt>
                    <dd className="text-xs text-[#181615] mt-1">{memory.lastOrderSummary}</dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="text-xs text-[#615B56]">
                Place an order to build private, user-specific taste memory for Genie.
              </p>
            )}
          </div>

          {/* Remote MCP Endpoint Connection Card */}
          <div className="bg-white border border-[#E7E4DF] rounded-xl p-6 space-y-3">
            <h2 className="font-display text-base font-bold text-[#181615]">Remote MCP connection</h2>
            <p className="text-xs text-[#615B56] leading-relaxed">
              Connect MCP Inspector or any Streamable HTTP MCP client using your session Bearer token.
            </p>
            <div className="p-3 rounded-lg bg-[#FAF9F7] border border-[#E7E4DF] font-mono text-[11px] break-all">
              {mcpUrl}
            </div>
            <button
              onClick={() => {
                navigator.clipboard?.writeText(token);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-[#181615] bg-[#FAF9F7] hover:bg-[#F3F1ED] border border-[#E7E4DF] rounded-lg cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{copied ? 'Session Bearer Token Copied' : 'Copy Session Bearer Token'}</span>
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
