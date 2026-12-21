import { useState } from 'react';
import { X } from 'lucide-react';
import { api, ApiClientError } from '../api';
import type { DietPreference, SpiceLevel, UserProfile } from '../types';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (token: string, user: UserProfile) => void;
}

const COMMON_ALLERGENS = ['peanuts', 'dairy', 'gluten', 'nuts', 'soy', 'shellfish', 'egg'];

export function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup' | 'eval'>('eval');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bangalore');
  const [address, setAddress] = useState('100 Feet Road, Indiranagar');
  const [diet, setDiet] = useState<DietPreference>('veg');
  const [allergens, setAllergens] = useState<string[]>(['peanuts']);
  const [budget, setBudget] = useState(500);
  const [spicePreference, setSpicePreference] = useState<SpiceLevel>('medium');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const toggleAllergen = (alg: string) => {
    setAllergens((prev) => (prev.includes(alg) ? prev.filter((a) => a !== alg) : [...prev, alg]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      if (mode === 'login') {
        const res = await api.login(email, password);
        onAuthenticated(res.token, res.user);
      } else if (mode === 'signup') {
        const res = await api.signup({
          email,
          password,
          name,
          city,
          address,
          diet,
          allergens,
          defaultBudget: Number(budget) || 500,
          spicePreference,
        });
        onAuthenticated(res.token, res.user);
      } else {
        const res = await api.evalToken({
          diet,
          allergens,
          city,
          budget: Number(budget) || 500,
          name: name.trim() || undefined,
        });
        onAuthenticated(res.token, res.user);
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" role="dialog" aria-modal="true" aria-labelledby="auth-modal-title">
      <div className="bg-white border border-[#E7E4DF] rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 md:p-8 shadow-xl">
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h2 id="auth-modal-title" className="font-display text-2xl font-bold text-[#181615]">
              {mode === 'login' ? 'Welcome back' : mode === 'signup' ? 'Create account' : 'Instant session profile'}
            </h2>
            <p className="text-sm text-[#615B56] mt-1">
              {mode === 'eval'
                ? 'Provision an isolated user via POST /api/eval/token with live safety guardrails.'
                : 'Your cart, orders, and dietary preferences stay private to your account.'}
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="p-2 text-[#615B56] hover:text-[#181615] hover:bg-[#FAF9F7] rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1 p-1 bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg mb-6">
          {(['eval', 'login', 'signup'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setMode(tab);
                setError('');
              }}
              className={`py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === tab ? 'bg-white text-[#181615] shadow-sm font-semibold' : 'text-[#615B56] hover:text-[#181615]'
              }`}
            >
              {tab === 'eval' ? 'Quick Profile' : tab === 'login' ? 'Log In' : 'Sign Up'}
            </button>
          ))}
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-[#FDF2EE] border border-[#F2C5B5] text-sm text-[#8E3110]">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {(mode === 'signup' || mode === 'eval') && (
            <div>
              <label className="block text-xs font-medium text-[#615B56] mb-1">Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required={mode === 'signup'}
                placeholder="e.g. Akshita"
                className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
              />
            </div>
          )}

          {(mode === 'login' || mode === 'signup') && (
            <>
              <div>
                <label className="block text-xs font-medium text-[#615B56] mb-1">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  placeholder="you@example.com"
                  className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#615B56] mb-1">Password</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  placeholder="At least 6 characters"
                  className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
                />
              </div>
            </>
          )}

          {(mode === 'signup' || mode === 'eval') && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#615B56] mb-1">City</label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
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
                <div>
                  <label className="block text-xs font-medium text-[#615B56] mb-1">Default Budget (₹)</label>
                  <input
                    type="number"
                    min={100}
                    step={50}
                    value={budget}
                    onChange={(e) => setBudget(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
                  />
                </div>
              </div>

              {mode === 'signup' && (
                <div>
                  <label className="block text-xs font-medium text-[#615B56] mb-1">Delivery Address</label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-[#FAF9F7] border border-[#E7E4DF] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#C84B1F]"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#615B56] mb-1.5">Dietary Preference</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {(['veg', 'jain', 'eggetarian', 'nonveg'] as DietPreference[]).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setDiet(opt)}
                      className={`py-2 px-2 text-xs font-medium rounded-lg border transition-colors capitalize cursor-pointer ${
                        diet === opt
                          ? 'bg-[#C84B1F] text-white border-[#C84B1F]'
                          : 'bg-[#FAF9F7] text-[#181615] border-[#E7E4DF] hover:border-[#C84B1F]'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#615B56] mb-1.5">Allergens to Block</label>
                <div className="flex flex-wrap gap-1.5">
                  {COMMON_ALLERGENS.map((alg) => {
                    const selected = allergens.includes(alg);
                    return (
                      <button
                        key={alg}
                        type="button"
                        onClick={() => toggleAllergen(alg)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors capitalize cursor-pointer ${
                          selected
                            ? 'bg-[#181615] text-white border-[#181615]'
                            : 'bg-white text-[#615B56] border-[#E7E4DF] hover:border-[#181615]'
                        }`}
                      >
                        {alg}
                      </button>
                    );
                  })}
                </div>
              </div>

              {mode === 'signup' && (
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
              )}
            </>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full mt-2 py-2.5 px-4 text-sm font-semibold text-white bg-[#C84B1F] hover:bg-[#A83C16] disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
          >
            {loading
              ? 'Processing…'
              : mode === 'login'
              ? 'Log In'
              : mode === 'signup'
              ? 'Create Account'
              : 'Start Isolated Session'}
          </button>
        </form>
      </div>
    </div>
  );
}
