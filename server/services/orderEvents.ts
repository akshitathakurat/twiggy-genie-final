import { EventEmitter } from 'events';

export interface OrderUpdateEvent {
  orderId: string;
  userId: string;
  status: string;
  note: string;
  updatedAt: string;
}

class OrderEventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(100);
  }

  emitOrderUpdate(event: OrderUpdateEvent): void {
    this.emitter.emit(`user:${event.userId}`, event);
  }

  subscribeUser(userId: string, listener: (event: OrderUpdateEvent) => void): () => void {
    const channel = `user:${userId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}

export const orderEventBus = new OrderEventBus();
