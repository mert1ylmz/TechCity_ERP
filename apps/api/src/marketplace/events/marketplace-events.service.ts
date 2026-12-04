import { Injectable, MessageEvent } from '@nestjs/common';
import * as crypto from 'crypto';
import { Observable, Subject, interval, merge } from 'rxjs';
import { map } from 'rxjs/operators';

export type MarketplaceLiveEventType =
  | 'ORDER_CREATED'
  | 'ORDER_CANCELLED'
  | 'RETURN_CREATED'
  | 'AUTO_CLOSED_OUT_OF_STOCK'
  | 'LISTING_PUBLISHED'
  | 'LISTING_SYNCED'
  | 'SHIPMENT_UPDATED';

export interface MarketplaceLiveEvent {
  id: string;
  type: MarketplaceLiveEventType;
  channel: string;
  accountId: string;
  storeName?: string;
  title: string;
  message: string;
  listingId?: string;
  orderId?: string;
  returnId?: string;
  remainingStock?: number;
  createdAt: string;
}

@Injectable()
export class MarketplaceEventsService {
  private readonly subject = new Subject<MarketplaceLiveEvent>();
  private readonly recentBuffer: MarketplaceLiveEvent[] = [];
  private readonly maxBuffer = 50;

  emit(event: Omit<MarketplaceLiveEvent, 'id' | 'createdAt'>): MarketplaceLiveEvent {
    const fullEvent: MarketplaceLiveEvent = {
      ...event,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.recentBuffer.unshift(fullEvent);
    if (this.recentBuffer.length > this.maxBuffer) {
      this.recentBuffer.length = this.maxBuffer;
    }
    this.subject.next(fullEvent);
    return fullEvent;
  }

  getRecent(limit = 25): MarketplaceLiveEvent[] {
    const safeLimit = Math.min(Math.max(limit, 1), this.maxBuffer);
    return this.recentBuffer.slice(0, safeLimit);
  }

  stream(): Observable<MessageEvent> {
    const event$ = this.subject.asObservable().pipe(
      map((ev): MessageEvent => ({
        id: ev.id,
        type: 'marketplace-event',
        data: ev,
      })),
    );
    const heartbeat$ = interval(25_000).pipe(
      map((): MessageEvent => ({
        type: 'heartbeat',
        data: { ts: new Date().toISOString() },
      })),
    );
    return merge(event$, heartbeat$);
  }
}
