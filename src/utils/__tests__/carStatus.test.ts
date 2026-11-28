import { describe, it, expect } from "vitest";
import { carStatusOf, daysSinceOrder, summarizeGotCar, summarizeOpenOrders } from "../carStatus";
import { OrderStatus, type Order } from "../../../types";

const NOW = new Date(2026, 10, 28, 12, 0, 0); // Nov 28 2026, local
const order = (over: Partial<Order>): Order =>
  ({ id: "x", status: OrderStatus.FactoryOrder, date: "2026-11-20", ...over }) as Order;

describe("carStatusOf — got the car means secured", () => {
  it("every secured status is got, with or without a link", () => {
    expect(carStatusOf(order({ status: OrderStatus.Secured }))).toBe("got");
    expect(carStatusOf(order({ status: OrderStatus.Received }))).toBe("got");
    expect(carStatusOf(order({ status: OrderStatus.Delivered }))).toBe("got");
  });
  it("a linked allocation car does not make an open order got", () => {
    expect(carStatusOf(order({ allocatedVehicleId: "v1" }))).toBe("waiting");
  });
  it("open Dealer Exchange = exchange; other open orders = waiting", () => {
    expect(carStatusOf(order({ status: OrderStatus.DealerExchange }))).toBe("exchange");
    expect(carStatusOf(order({}))).toBe("waiting");
    expect(carStatusOf(order({ status: OrderStatus.Locate }))).toBe("waiting");
  });
});

describe("daysSinceOrder", () => {
  it("counts whole local days and rejects bad or future dates", () => {
    expect(daysSinceOrder("2026-11-28", NOW)).toBe(0);
    expect(daysSinceOrder("2026-10-29", NOW)).toBe(30);
    expect(daysSinceOrder("2026-12-01", NOW)).toBeNull();
    expect(daysSinceOrder("11/20/2026", NOW)).toBeNull();
    expect(daysSinceOrder(undefined, NOW)).toBeNull();
  });
});

describe("summarizeGotCar", () => {
  const ts = (d: Date) => ({ toDate: () => d }) as unknown as Order["securedAt"];
  it("counts by secured date, falls back to created date, and splits by location", () => {
    const g = summarizeGotCar(
      [
        order({ status: OrderStatus.Delivered, securedAt: ts(new Date(2026, 10, 27)), securedCarLocation: "ground" }),
        order({ status: OrderStatus.Delivered, securedAt: ts(new Date(2026, 10, 20)), securedCarLocation: "incoming" }),
        // Old order secured recently: counts (secured date wins over a 3-month-old created date).
        order({ status: OrderStatus.Delivered, createdAt: ts(new Date(2026, 7, 1)), securedAt: ts(new Date(2026, 10, 25)), securedCarLocation: "incoming" }),
        // Secured 40 days ago: out of the window.
        order({ status: OrderStatus.Delivered, securedAt: ts(new Date(2026, 9, 19)), securedCarLocation: "ground" }),
        // Legacy secured, no securedAt: falls back to created date, location not recorded.
        order({ status: OrderStatus.Received, createdAt: ts(new Date(2026, 10, 10)) }),
        // Legacy with no dates at all: skipped.
        order({ status: OrderStatus.Delivered }),
        // Open order: never counted.
        order({ securedAt: ts(new Date(2026, 10, 27)), securedCarLocation: "ground" }),
      ],
      30,
      NOW,
    );
    expect(g).toEqual({ total: 4, incoming: 2, ground: 1, notRecorded: 1 });
  });
});

describe("summarizeOpenOrders", () => {
  it("counts only open orders and the long waits among them", () => {
    const s = summarizeOpenOrders(
      [
        order({ allocatedVehicleId: "v1" }), // open, linked: still waiting
        order({ status: OrderStatus.DealerExchange, date: "2026-09-01" }), // exchange, not a long wait
        order({ date: "2026-11-25" }),
        order({ date: "2026-10-29" }), // exactly 30 days: long wait
        order({ status: OrderStatus.Locate, date: "2026-09-01" }), // long wait
        order({ status: OrderStatus.Delivered, date: "2026-09-01" }), // got: excluded
      ],
      NOW,
    );
    expect(s).toEqual({ open: 5, exchange: 1, waiting: 4, waitingLong: 2 });
    expect(s.exchange + s.waiting).toBe(s.open);
  });
});
