import type {
  Cart,
  ChatMessage,
  DietPreference,
  Dish,
  GroupOrder,
  HealthInfo,
  Order,
  OrderPreview,
  Restaurant,
  SpiceLevel,
  ToolTraceEntry,
  UserMemory,
  UserProfile,
} from './types';

export class ApiClientError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiClientError(
      data?.message || `Request failed with status ${res.status}`,
      res.status,
      data?.error || 'REQUEST_FAILED'
    );
  }
  return data as T;
}

export const api = {
  health: () => requestJson<HealthInfo>('/api/health'),

  signup: (payload: {
    email: string;
    password: string;
    name: string;
    city: string;
    address: string;
    diet: DietPreference;
    allergens: string[];
    defaultBudget: number;
    spicePreference: SpiceLevel;
  }) => requestJson<{ token: string; user: UserProfile }>('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),

  login: (email: string, password: string) =>
    requestJson<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: (token: string) => requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, token),

  evalToken: (payload: { diet: DietPreference; allergens: string[]; city: string; budget: number; name?: string }) =>
    requestJson<{ token: string; user: UserProfile }>('/api/eval/token', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getProfile: (token: string) => requestJson<{ user: UserProfile }>('/api/profile', {}, token),

  updateProfile: (token: string, patch: Partial<UserProfile>) =>
    requestJson<{ user: UserProfile }>('/api/profile', { method: 'PUT', body: JSON.stringify(patch) }, token),

  getMemory: (token: string) => requestJson<{ memory: UserMemory }>('/api/profile/memory', {}, token),

  getRecommendations: (token: string | null, hour: number) =>
    requestJson<{ mealPeriod: string; headline: string; dishes: Dish[] }>(`/api/recommendations?hour=${hour}`, {}, token),

  getCatalogMeta: () =>
    requestJson<{ cities: string[]; cuisines: string[] }>('/api/restaurants/meta'),

  searchRestaurants: (
    params: {
      query?: string;
      city?: string;
      cuisine?: string;
      vegOnly?: boolean;
      jainOnly?: boolean;
      minRating?: string;
      maxPrice?: string;
      maxEta?: string;
      openOnly?: boolean;
      sortBy?: 'rating' | 'eta' | 'price_asc' | '';
    },
    token?: string | null
  ) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
    });
    return requestJson<{ restaurants: Restaurant[]; count: number }>(`/api/restaurants?${qs.toString()}`, {}, token);
  },

  getMenu: (
    restaurantId: string,
    token?: string | null,
    safeOnly = false,
    filters?: { query?: string; spiceLevel?: string; maxPrice?: string }
  ) => {
    const qs = new URLSearchParams({ safeOnly: String(safeOnly) });
    if (filters?.query?.trim()) qs.set('query', filters.query.trim());
    if (filters?.spiceLevel?.trim()) qs.set('spiceLevel', filters.spiceLevel.trim());
    if (filters?.maxPrice?.trim()) qs.set('maxPrice', filters.maxPrice.trim());
    return requestJson<{ restaurant: Restaurant; dishes: Dish[]; filteredOutCount: number }>(
      `/api/restaurants/${encodeURIComponent(restaurantId)}/menu?${qs.toString()}`,
      {},
      token
    );
  },

  getCart: (token: string) => requestJson<{ cart: Cart }>('/api/cart', {}, token),

  addToCart: (token: string, payload: { dishId: string; quantity?: number; replaceCart?: boolean; notes?: string }) =>
    requestJson<{ cart: Cart }>('/api/cart/items', { method: 'POST', body: JSON.stringify(payload) }, token),

  updateCartQty: (token: string, dishId: string, quantity: number) =>
    requestJson<{ cart: Cart }>(`/api/cart/items/${encodeURIComponent(dishId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }, token),

  removeCartItem: (token: string, dishId: string) =>
    requestJson<{ cart: Cart }>(`/api/cart/items/${encodeURIComponent(dishId)}`, { method: 'DELETE' }, token),

  clearCart: (token: string) => requestJson<{ cart: Cart }>('/api/cart', { method: 'DELETE' }, token),

  previewOrder: (token: string) => requestJson<{ preview: OrderPreview }>('/api/orders/preview', { method: 'POST' }, token),

  placeOrder: (
    token: string,
    payload: {
      confirmationId: string;
      paymentMethod: string;
      specialInstructions?: string;
      acknowledgeHighValue?: boolean;
      acknowledgeBudgetExceeded?: boolean;
    }
  ) => requestJson<{ order: Order }>('/api/orders', { method: 'POST', body: JSON.stringify(payload) }, token),

  listOrders: (token: string) => requestJson<{ orders: Order[] }>('/api/orders', {}, token),

  cancelOrder: (token: string, orderId: string) =>
    requestJson<{ order: Order }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' }, token),

  advanceOrder: (token: string, orderId: string) =>
    requestJson<{ order: Order }>(`/api/orders/${encodeURIComponent(orderId)}/advance`, { method: 'POST' }, token),

  reorderOrder: (token: string, orderId: string) =>
    requestJson<{ cart: Cart; addedCount: number; skippedItems: Array<{ dishName: string; reason: string }> }>(
      `/api/orders/${encodeURIComponent(orderId)}/reorder`,
      { method: 'POST' },
      token
    ),

  getConversations: (token: string) =>
    requestJson<{ conversations: Array<{ id: string; title: string; updatedAt: string }> }>('/api/genie/conversations', {}, token),

  getConversationMessages: (token: string, conversationId: string) =>
    requestJson<{ messages: ChatMessage[] }>(`/api/genie/conversations/${encodeURIComponent(conversationId)}/messages`, {}, token),

  listGroups: (token: string) => requestJson<{ groups: GroupOrder[] }>('/api/groups', {}, token),

  createGroup: (token: string, title: string, restaurantId?: string) =>
    requestJson<{ group: GroupOrder }>('/api/groups', { method: 'POST', body: JSON.stringify({ title, restaurantId }) }, token),

  getGroup: (token: string, code: string) =>
    requestJson<{ group: GroupOrder }>(`/api/groups/${encodeURIComponent(code)}`, {}, token),

  addGroupItem: (token: string, code: string, dishId: string, quantity = 1) =>
    requestJson<{ group: GroupOrder }>(`/api/groups/${encodeURIComponent(code)}/items`, {
      method: 'POST',
      body: JSON.stringify({ dishId, quantity }),
    }, token),

  removeGroupItem: (token: string, code: string, itemId: string) =>
    requestJson<{ group: GroupOrder }>(`/api/groups/${encodeURIComponent(code)}/items/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    }, token),

  checkoutGroup: (token: string, code: string) =>
    requestJson<{ cart: Cart }>(`/api/groups/${encodeURIComponent(code)}/checkout`, { method: 'POST' }, token),
};

export interface GenieSSEEvent {
  type: 'status' | 'tool_start' | 'tool_result' | 'delta' | 'cart_updated' | 'done' | 'error';
  message?: string;
  conversationId?: string;
  trace?: ToolTraceEntry;
  text?: string;
  fullText?: string;
  toolTrace?: ToolTraceEntry[];
  cart?: Cart;
}

export async function streamGenieChat(
  token: string,
  payload: { message: string; conversationId?: string; localHour?: number },
  onEvent: (event: GenieSSEEvent) => void
): Promise<void> {
  const res = await fetch('/api/genie/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok || !res.body) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiClientError(errBody?.message || 'Unable to connect to Genie stream.', res.status, errBody?.error || 'STREAM_ERROR');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const chunks = buffer.split('\n\n');
    buffer = chunks.pop() || '';

    for (const chunk of chunks) {
      const line = chunk.trim();
      if (!line.startsWith('data:')) continue;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr) continue;
      try {
        const parsed = JSON.parse(jsonStr) as GenieSSEEvent;
        onEvent(parsed);
      } catch {
        // Ignore malformed SSE keep-alive fragment
      }
    }
  }
}

/**
 * Streams live order updates using Authorization: Bearer header so session
 * tokens are never exposed in URL query strings or proxy access logs.
 */
export function streamOrderEvents(
  token: string,
  onOrderUpdate: (event: { orderId: string; status: string; note: string }) => void
): () => void {
  const controller = new AbortController();

  (async () => {
    try {
      const res = await fetch('/api/orders/events', {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) return;

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';
        for (const chunk of chunks) {
          const line = chunk.trim();
          if (!line.startsWith('data:')) continue;
          const jsonStr = line.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const parsed = JSON.parse(jsonStr);
            if (parsed.type === 'order_update' && parsed.event) {
              onOrderUpdate(parsed.event);
            }
          } catch {
            // Ignore keep-alive comments
          }
        }
      }
    } catch {
      // Aborted on unmount/logout
    }
  })();

  return () => controller.abort();
}
