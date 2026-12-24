export type GenieState =
  | 'IDLE'
  | 'SEARCHING'
  | 'CART'
  | 'PREVIEW'
  | 'HIGH_VALUE_ACK'
  | 'PLACED'
  | 'TRACKING';

export interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
  toolSummary?: string;
}

export interface GenieSession {
  userId: string;
  state: GenieState;
  lastRestaurantIds: string[];
  lastRestaurants: Array<{ id: string; name: string }>;
  lastDishIds: string[];
  lastDishes: Array<{ id: string; name: string; price?: number; veg_type?: string }>;
  lastRestaurantId: string | null;
  lastDishId: string | null;
  pendingConfirmationId: string | null;
  pendingTotalPayable: number | null;
  requiresHighValueAck: boolean;
  lastOrderId: string | null;
  history: ChatTurn[];
  updatedAt: number;
}

const MAX_HISTORY_ENTRIES = 8; // last 4 user/assistant turns
const MAX_SESSIONS = 500;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;

export function createEmptySession(userId: string): GenieSession {
  return {
    userId,
    state: 'IDLE',
    lastRestaurantIds: [],
    lastRestaurants: [],
    lastDishIds: [],
    lastDishes: [],
    lastRestaurantId: null,
    lastDishId: null,
    pendingConfirmationId: null,
    pendingTotalPayable: null,
    requiresHighValueAck: false,
    lastOrderId: null,
    history: [],
    updatedAt: Date.now(),
  };
}

export function appendTurn(session: GenieSession, turn: ChatTurn): void {
  session.history.push(turn);
  if (session.history.length > MAX_HISTORY_ENTRIES) {
    session.history.splice(0, session.history.length - MAX_HISTORY_ENTRIES);
  }
  session.updatedAt = Date.now();
}

export function clearPendingConfirmation(session: GenieSession): void {
  session.pendingConfirmationId = null;
  session.pendingTotalPayable = null;
  session.requiresHighValueAck = false;
}

export class SessionStore {
  private readonly sessions = new Map<string, GenieSession>();

  get(userId: string): GenieSession {
    const now = Date.now();
    const existing = this.sessions.get(userId);
    if (existing && now - existing.updatedAt < SESSION_TTL_MS) {
      existing.updatedAt = now;
      return existing;
    }

    if (this.sessions.size >= MAX_SESSIONS) {
      for (const [key, s] of this.sessions) {
        if (now - s.updatedAt >= SESSION_TTL_MS) this.sessions.delete(key);
      }
      if (this.sessions.size >= MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest) this.sessions.delete(oldest);
      }
    }

    const fresh = createEmptySession(userId);
    this.sessions.set(userId, fresh);
    return fresh;
  }

  reset(userId: string): GenieSession {
    const fresh = createEmptySession(userId);
    this.sessions.set(userId, fresh);
    return fresh;
  }
}
