import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import OrderList from "../OrderList";
import { Order, OrderStatus, AppUser } from "../../types";
import type { OrderMatchSummary } from "../../src/utils/orderMatchSummary";
import type { LatestModelNumberTotals } from "../../src/utils/allocationModelNumberTotals";
import { ORDER_ROW_COLUMNS } from "../orderRowGrid";

describe("OrderList", () => {
  const mockManagerUser: AppUser = {
    uid: "manager-123",
    email: "manager@priorityautomotive.com",
    displayName: "Manager User",
    isManager: true,
  };

  const mockOrders: Order[] = [
    {
      id: "1",
      customerName: "John Doe",
      year: "2024",
      model: "Lexus RX 350",
      status: OrderStatus.FactoryOrder,
      date: "2024-01-15",
      salesperson: "Alice",
      createdAt: new Date(),
      dealNumber: "DEAL-001",
      stockNumber: "STOCK-001",
    },
    {
      id: "2",
      customerName: "Jane Smith",
      year: "2024",
      model: "Lexus ES 350",
      status: OrderStatus.Delivered,
      date: "2024-01-10",
      salesperson: "Bob",
      createdAt: new Date(),
      dealNumber: "DEAL-002",
      stockNumber: "STOCK-002",
    },
    {
      id: "3",
      customerName: "Bob Johnson",
      year: "2024",
      model: "Lexus NX 350",
      status: OrderStatus.DealerExchange,
      date: "2024-01-20",
      salesperson: "Charlie",
      createdAt: new Date(),
      dealNumber: "DEAL-003",
      stockNumber: "STOCK-003",
    },
  ] as Order[];

  const mockOnUpdateStatus = vi.fn();
  const mockOnUpdateOrderDetails = vi.fn().mockResolvedValue(true);
  const mockOnDeleteOrder = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows manager column headings, deposit, days waiting; a linked open order is still waiting", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2024, 0, 25, 12));
    try {
      render(
        <OrderList
          orders={[{
            ...mockOrders[0],
            depositAmount: 2500,
            allocatedVehicleId: "veh-1",
            allocatedVehicleInfo: "RX350 - Caviar - 2026-12-09",
          }]}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );
      const headings = screen.getByTestId("order-list-column-headings");
      expect(headings).toHaveAttribute("aria-hidden", "true");
      expect(headings).toHaveTextContent("Deposit");
      expect(screen.getByTestId("order-card-days-waiting")).toHaveTextContent("10 days ago");
      expect(screen.getByText("$2,500")).toBeInTheDocument();
      // Got the car means secured (Rob, 2026-11-28); a link alone does not count.
      expect(screen.getByTestId("order-card-car-status")).toHaveTextContent("Waiting");
      expect(screen.getByTestId("order-card-car-status")).not.toHaveTextContent("Got the car");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a secured order reads Got the car with the car that filled it", () => {
    render(
      <OrderList
        orders={[{
          ...mockOrders[0],
          status: OrderStatus.Delivered,
          securedVehicleInfo: "RX350 - Caviar - 2026-12-09",
        }]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /secured history/i }));
    expect(screen.getByTestId("order-card-car-status")).toHaveTextContent("Got the car");
    expect(screen.getByText("RX350 - Caviar - 2026-12-09")).toBeInTheDocument();
  });

  it("orders the wide-screen cells to match the column headings", () => {
    const { container } = render(
      <OrderList
        orders={[mockOrders[0]]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );
    const row = container.querySelector("#order-1 .grid");
    expect(row).not.toBeNull();
    const cells = Array.from(row!.children)
      .map((el) => ({ el, order: Number(/xl:order-(\d)/.exec(el.className)?.[1]) }))
      .filter((c) => Number.isFinite(c.order) && c.order <= ORDER_ROW_COLUMNS.length)
      .sort((a, b) => a.order - b.order)
      .map(({ el }) => (el.querySelector("h3") ? "Customer" : el.querySelector("p")?.textContent?.trim()));
    expect(cells).toEqual([...ORDER_ROW_COLUMNS]);
  });

  it("shows where a dealer exchange car is coming from", () => {
    render(
      <OrderList
        orders={[{ ...mockOrders[2], dxDealerName: "BAYSIDE", dxExpectedArrival: "2026-12-03" }]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );
    expect(screen.getByText("From BAYSIDE")).toBeInTheDocument();
    expect(screen.getByText("Expected 2026-12-03")).toBeInTheDocument();
  });

  it("shows allocation availability for a matched active order", () => {
    const matchSummaries = new Map<string, OrderMatchSummary>([
      [
        "1",
        {
          exactCount: 1,
          partialCount: 0,
          modelOnlyCount: 0,
          dxExactCount: 0,
          dxPartialCount: 0,
          dxModelOnlyCount: 0,
          matchedAllocModels: new Set(["RX350"]),
        },
      ],
    ]);
    const latestModelNumberTotals: LatestModelNumberTotals = {
      reportDate: "2026-10-06",
      byModelNumber: new Map([
        ["9704", { modelNumber: "9704", totalSlots: 8, unassignedSlots: 6 }],
      ]),
    };
    render(
      <OrderList
        orders={[{ ...mockOrders[0], modelNumber: "9704" }]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
        orderMatchSummaries={matchSummaries}
        latestModelNumberTotals={latestModelNumberTotals}
        allocationSnapshotStatus="ready"
      />,
    );
    const availability = screen.getByTestId("order-card-availability");
    expect(availability).toHaveTextContent("model 9704");
    expect(availability).toHaveTextContent("6 unassigned of 8");
    expect(availability).toHaveTextContent("report 2026-10-06");
    expect(availability).not.toHaveTextContent("received");
  });

  it("shows manager scan fields and an honest unavailable fact", () => {
    render(
      <OrderList
        orders={[{
          ...mockOrders[0], modelNumber: "9704", exteriorColor1: "Caviar",
          interiorColor1: "Black", notes: "Call customer before assigning the unit.",
        }]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
        allocationSnapshotStatus="error"
      />,
    );
    expect(screen.getByText("Alice")).toBeInTheDocument();
    const colors = screen.getByText("Exterior:").closest("p");
    expect(colors).toHaveTextContent("Exterior: Caviar");
    expect(colors).toHaveTextContent("Interior: Black");
    expect(screen.getByText("Call customer before assigning the unit.")).toBeInTheDocument();
    expect(screen.getByTestId("order-card-availability")).toHaveTextContent("load failed");
    expect(screen.queryByRole("button", { name: /Preview allocation matches and completed DX history/i })).not.toBeInTheDocument();
  });

  it("does not present unassigned units while claim documents are still loading", () => {
    render(
      <OrderList
        orders={[{ ...mockOrders[0], modelNumber: "9704" }]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
        allocationSnapshotStatus="ready"
        allocationClaimsStatus="loading"
        latestModelNumberTotals={{
          reportDate: "2026-10-06",
          byModelNumber: new Map([["9704", {
            modelNumber: "9704", totalSlots: 2, unassignedSlots: 2,
          }]]),
        }}
      />,
    );
    const fact = screen.getByTestId("order-card-availability");
    expect(fact).toHaveTextContent("checking assignments");
    expect(fact).not.toHaveTextContent("2 unassigned");
  });

  it("renders list of orders", () => {
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    // Should show active orders by default (not secured)
    expect(screen.getByText("John Doe")).toBeInTheDocument();
    expect(screen.getByText("Bob Johnson")).toBeInTheDocument();
  });

  it("filters orders by search query", async () => {
    const user = userEvent.setup();
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    const searchInput = screen.getByPlaceholderText(/search/i);
    await user.type(searchInput, "John Doe");

    // Should only show John Doe's order
    expect(screen.getByText("John Doe")).toBeInTheDocument();
    expect(screen.queryByText("Bob Johnson")).not.toBeInTheDocument();
  });

  it("switches between active and secured tabs", async () => {
    const user = userEvent.setup();
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    // Default is active tab
    expect(screen.getByText("John Doe")).toBeInTheDocument();
    expect(screen.queryByText("Jane Smith")).not.toBeInTheDocument();

    // Click secured history tab (renamed from "delivered history")
    const securedButton = screen.getByRole("tab", {
      name: /secured history/i,
    });
    await user.click(securedButton);

    // Should now show secured order (legacy Delivered status)
    expect(screen.getByText("Jane Smith")).toBeInTheDocument();
    expect(screen.queryByText("John Doe")).not.toBeInTheDocument();
  });

  it("filters orders by status", async () => {
    const user = userEvent.setup();
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    // Click the "Dealer Exchange" filter button (Locate removed from UI)
    const dealerExchangeFilterBtn = screen.getAllByRole("button", {
      name: /dealer exchange/i,
    })[0];
    await user.click(dealerExchangeFilterBtn);

    // Should only show orders with Dealer Exchange status
    expect(screen.getByText("Bob Johnson")).toBeInTheDocument();
    expect(screen.queryByText("John Doe")).not.toBeInTheDocument();
  });

  it("shows message when no orders match filters", async () => {
    const user = userEvent.setup();
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    const searchInput = screen.getByPlaceholderText(/search/i);
    await user.type(searchInput, "NonexistentCustomer");

    expect(screen.getByText(/no matching orders|no active orders/i)).toBeInTheDocument();
  });

  it("displays order count in active tab", () => {
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    // Dynamic active order count using current UI label 'Active Orders <count>'
    const activeCount = mockOrders.filter(
      (o) =>
        o.status !== OrderStatus.Delivered && o.status !== OrderStatus.Received,
    ).length;
    const activeTabRegex = new RegExp(
      `^Active\\s*Orders\\s*${activeCount}$`,
      "i",
    );
    expect(
      screen.getByRole("tab", { name: activeTabRegex }),
    ).toBeInTheDocument();
  });

  it("displays order count in secured tab", () => {
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    // Dynamic secured order count using current UI label 'Secured History <count>'
    // Secured includes legacy Received and Delivered statuses
    const securedCount = mockOrders.filter(
      (o) =>
        o.status === OrderStatus.Delivered || o.status === OrderStatus.Received,
    ).length;
    const securedTabRegex = new RegExp(
      `^Secured\\s*History\\s*${securedCount}$`,
      "i",
    );
    expect(
      screen.getByRole("tab", { name: securedTabRegex }),
    ).toBeInTheDocument();
  });

  it("shows empty state when no orders exist", () => {
    render(
      <OrderList
        orders={[]}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    expect(screen.getByText(/no matching orders|no active orders/i)).toBeInTheDocument();
  });

  it("only shows Factory Order and Dealer Exchange filter buttons (Locate removed)", () => {
    render(
      <OrderList
        orders={mockOrders}
        onUpdateStatus={mockOnUpdateStatus}
        onUpdateOrderDetails={mockOnUpdateOrderDetails}
        onDeleteOrder={mockOnDeleteOrder}
        currentUser={mockManagerUser}
      />,
    );

    // Get all filter buttons (they are in the filter area with specific styling)
    const allActiveBtn = screen.getByRole("button", { name: /all active/i });
    expect(allActiveBtn).toBeInTheDocument();

    // Factory Order and Dealer Exchange filter buttons should exist
    const factoryOrderBtns = screen.getAllByRole("button", {
      name: /factory order/i,
    });
    expect(factoryOrderBtns.length).toBeGreaterThan(0);

    const dealerExchangeBtns = screen.getAllByRole("button", {
      name: /dealer exchange/i,
    });
    expect(dealerExchangeBtns.length).toBeGreaterThan(0);

    // Should NOT have any Locate button - neither filter nor any other kind
    expect(
      screen.queryByRole("button", { name: /^locate$/i }),
    ).not.toBeInTheDocument();
  });
});
