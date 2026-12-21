export type DietPreference = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type SpiceLevel = 'mild' | 'medium' | 'spicy' | 'extra_spicy';

export interface UserProfile {
  userId: string;
  email: string;
  name: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  diet: DietPreference;
  allergens: string[];
  defaultBudget: number;
  spicePreference: SpiceLevel;
}

export interface Restaurant {
  id: string;
  name: string;
  cuisine: string;
  cuisines: string[];
  description: string;
  city: string;
  area: string;
  address: string;
  latitude: number;
  longitude: number;
  rating: number;
  reviewCount: number;
  avgPrepTimeMin: number;
  priceForTwo: number;
  isVegOnly: boolean;
  hasJainOptions: boolean;
  isOpen: boolean;
  imageKey: string;
  distanceKm: number;
  etaMinutes: number;
  dataSource: string;
  injectionFlagged?: boolean;
}

export interface Dish {
  id: string;
  restaurantId: string;
  restaurantName?: string;
  name: string;
  description: string;
  category: string;
  cuisine: string;
  price: number;
  dietType: 'veg' | 'nonveg' | 'egg' | 'unknown';
  isJainFriendly: boolean | null;
  spiceLevel: SpiceLevel;
  allergens: string[] | null;
  prepTimeMin: number;
  rating: number;
  isAvailable: boolean;
  isBestseller: boolean;
  imageKey: string;
  injectionFlagged?: boolean;
}

export interface CartItem {
  id: string;
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantName: string;
  dietType: 'veg' | 'nonveg' | 'egg' | 'unknown';
  isJainFriendly: boolean | null;
  spiceLevel: string;
  allergens: string[] | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  notes: string;
}

export interface Cart {
  cartId: string;
  userId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  restaurantOpen: boolean | null;
  version: number;
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  taxes: number;
  deliveryFee: number;
  total: number;
  distanceKm: number;
  etaMinutes: number;
  budgetExceeded: boolean;
  requiresHighValueAck: boolean;
  freeDeliveryThreshold: number;
}

export interface OrderPreview extends Cart {
  confirmationId: string;
  expiresAt: string;
  safetyChecksPassed: boolean;
  warnings: string[];
}

export interface Order {
  id: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  confirmationId: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  subtotal: number;
  taxes: number;
  deliveryFee: number;
  total: number;
  deliveryAddress: string;
  deliveryCity: string;
  etaMinutes: number;
  distanceKm: number;
  paymentMethod: string;
  specialInstructions: string;
  createdAt: string;
  updatedAt: string;
  items: Array<{
    id: string;
    dishId: string;
    dishName: string;
    dietType: string;
    spiceLevel: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  history: Array<{
    status: string;
    note: string;
    createdAt: string;
  }>;
  cancellable: boolean;
  nextStatus: string | null;
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  isError: boolean;
  durationMs: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTrace?: ToolTraceEntry[];
  createdAt: string;
}

export interface UserMemory {
  lastRestaurant: string | null;
  recentSpice: string | null;
  lastOrderSummary: string | null;
  totalOrders: number;
  favoriteCuisine: string | null;
}

export interface GroupOrder {
  id: string;
  shareCode: string;
  organizerUserId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  title: string;
  status: string;
  placedOrderId: string | null;
  items: Array<{
    id: string;
    userId: string;
    memberName: string;
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  subtotal: number;
  createdAt: string;
}

export interface HealthInfo {
  ok: boolean;
  geminiConfigured: boolean;
  mcpEndpoint: string;
  dataset: {
    restaurantCount: number;
    dishCount: number;
    source: string;
    label: string;
    configuredMode: 'dev' | 'synthetic' | 'official';
    isSyntheticFallback: boolean;
    officialDatasetImported: boolean;
    note: string;
  };
}

export type AppView = 'landing' | 'discover' | 'restaurant' | 'genie' | 'orders' | 'groups' | 'profile';
