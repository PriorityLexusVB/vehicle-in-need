import type { Order } from "../../types";
import { OrderStatus } from "../../types";
import { isSecuredStatus } from "../../constants";

/**
 * "Did we get the car?" (Rob, 2026-11-28): "WE DONT NEED TO LINK - BUT GOT CAR
 * MEANS ITS SECURED - EITHER INCOMING OR GROUND".
 *  - got:      the order is secured (Secured / Received / Delivered)
 *  - exchange: open order being sourced by dealer exchange (status Dealer Exchange)
 *  - waiting:  any other open order (Factory Order, Locate)
 * Allocation links play no part. From 2026-11-28 a secure also records
 * securedAt and securedCarLocation (incoming / ground); older secured orders
 * have neither and fall back to createdAt / "not recorded".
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

export interface GotCarSummary {
  /** Secured in the window (by securedAt; older orders without it fall back to createdAt). */
  total: number;
  incoming: number;
  ground: number;
  /** Secured before the location was recorded (orders secured before 2026-11-28). */
  notRecorded: number;
}

type TimestampLike = { toDate: () => Date } | null | undefined;
const toDate = (t: unknown): Date | null =>
  t && typeof (t as { toDate?: unknown }).toDate === "function" ? (t as Exclude<TimestampLike, null | undefined>).toDate() : null;

/** Secured orders whose secured date (or, for older orders, created date) falls within the last `days` days. */
export function summarizeGotCar(orders: Order[], days = 30, now: Date = new Date()): GotCarSummary {
  const since = now.getTime() - days * 86_400_000;
  const s: GotCarSummary = { total: 0, incoming: 0, ground: 0, notRecorded: 0 };
  for (const order of orders) {
    if (carStatusOf(order) !== "got") continue;
    const when = toDate(order.securedAt) ?? toDate(order.createdAt);
    if (!when || when.getTime() < since) continue;
    s.total++;
    if (order.securedCarLocation === "incoming") s.incoming++;
    else if (order.securedCarLocation === "ground") s.ground++;
    else s.notRecorded++;
  }
  return s;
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
