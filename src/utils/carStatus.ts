import type { Order } from "../../types";
import { OrderStatus } from "../../types";
import { isSecuredStatus } from "../../constants";

/**
 * "Did we get the car?" (Rob, 2026-11-28): "WE DONT NEED TO LINK - BUT GOT CAR
 * MEANS ITS SECURED - EITHER INCOMING OR GROUND".
 *  - got:      the order is secured (Secured / Received / Delivered)
 *  - exchange: open order being sourced by dealer exchange (status Dealer Exchange)
 *  - waiting:  any other open order (Factory Order, Locate)
 * Allocation links play no part. The data stores no secured date and no
 * incoming-vs-on-the-ground flag, so "got" cannot be split further yet.
 */
export type CarStatus = "got" | "exchange" | "waiting";

export const LONG_WAIT_DAYS = 30;

export function carStatusOf(order: Pick<Order, "status">): CarStatus {
  if (isSecuredStatus(order.status)) return "got";
  if (order.status === OrderStatus.DealerExchange) return "exchange";
  return "waiting";
}

/** Whole days since an order date stored as YYYY-MM-DD (local). Null when unparseable or in the future. */
export function daysSinceOrder(date: string | undefined, now: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((date ?? "").trim());
  if (!m) return null;
  const start = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today.getTime() - start.getTime()) / 86_400_000);
  return days >= 0 ? days : null;
}

export interface OpenOrderSummary {
  /** Open (not secured) orders — they still need a car. */
  open: number;
  exchange: number;
  waiting: number;
  /** Waiting LONG_WAIT_DAYS or more since the order date. Subset of `waiting`. */
  waitingLong: number;
}

export function summarizeOpenOrders(orders: Order[], now: Date = new Date()): OpenOrderSummary {
  const s: OpenOrderSummary = { open: 0, exchange: 0, waiting: 0, waitingLong: 0 };
  for (const order of orders) {
    const status = carStatusOf(order);
    if (status === "got") continue;
    s.open++;
    s[status]++;
    if (status === "waiting") {
      const days = daysSinceOrder(order.date, now);
      if (days !== null && days >= LONG_WAIT_DAYS) s.waitingLong++;
    }
  }
  return s;
}
