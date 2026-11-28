import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import OrderCard from "../OrderCard";
import StatusBadge from "../StatusBadge";
import { Order, OrderStatus, AppUser } from "../../types";
import {
  normalizeStatusForUI,
  isSecuredStatus,
  isActiveStatus,
} from "../../constants";

vi.mock("../OrderNotes", () => ({
  default: () => null,
}));

describe("Secured Status Feature", () => {
  const mockManagerUser: AppUser = {
    uid: "manager-123",
    email: "manager@priorityautomotive.com",
    displayName: "Manager User",
    isManager: true,
  };

  const mockNonManagerUser: AppUser = {
    uid: "user-456",
    email: "user@priorityautomotive.com",
    displayName: "Regular User",
    isManager: false,
  };

  const createMockOrder = (overrides: Partial<Order> = {}): Order =>
    ({
      id: "test-order-1",
      customerName: "Test Customer",
      year: "2024",
      model: "Lexus RX 350",
      status: OrderStatus.FactoryOrder,
      date: "2024-01-15",
      salesperson: "Alice",
      manager: "Bob",
      dealNumber: "DEAL-001",
      stockNumber: "STOCK-001",
      modelNumber: "MODEL-001",
      exteriorColor1: "EXT-001",
      interiorColor1: "INT-001",
      msrp: 50000,
      depositAmount: 1000,
      options: "Test options",
      ...overrides,
    }) as Order;

  const mockOnUpdateStatus = vi.fn();
  const mockOnUpdateOrderDetails = vi.fn().mockResolvedValue(true);
  const mockOnDeleteOrder = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("normalizeStatusForUI", () => {
    it("maps Received status to Secured", () => {
      expect(normalizeStatusForUI(OrderStatus.Received)).toBe(
        OrderStatus.Secured,
      );
    });

    it("maps Delivered status to Secured", () => {
      expect(normalizeStatusForUI(OrderStatus.Delivered)).toBe(
        OrderStatus.Secured,
      );
    });

    it("returns Secured status unchanged", () => {
      expect(normalizeStatusForUI(OrderStatus.Secured)).toBe(
        OrderStatus.Secured,
      );
    });

    it("returns other statuses unchanged", () => {
      expect(normalizeStatusForUI(OrderStatus.FactoryOrder)).toBe(
        OrderStatus.FactoryOrder,
      );
      expect(normalizeStatusForUI(OrderStatus.Locate)).toBe(OrderStatus.Locate);
      expect(normalizeStatusForUI(OrderStatus.DealerExchange)).toBe(
        OrderStatus.DealerExchange,
      );
    });
  });

  describe("isSecuredStatus", () => {
    it("returns true for Received status", () => {
      expect(isSecuredStatus(OrderStatus.Received)).toBe(true);
    });

    it("returns true for Delivered status", () => {
      expect(isSecuredStatus(OrderStatus.Delivered)).toBe(true);
    });

    it("returns true for Secured status", () => {
      expect(isSecuredStatus(OrderStatus.Secured)).toBe(true);
    });

    it("returns false for active statuses", () => {
      expect(isSecuredStatus(OrderStatus.FactoryOrder)).toBe(false);
      expect(isSecuredStatus(OrderStatus.Locate)).toBe(false);
      expect(isSecuredStatus(OrderStatus.DealerExchange)).toBe(false);
    });
  });

  describe("isActiveStatus", () => {
    it("returns false for secured statuses", () => {
      expect(isActiveStatus(OrderStatus.Received)).toBe(false);
      expect(isActiveStatus(OrderStatus.Delivered)).toBe(false);
      expect(isActiveStatus(OrderStatus.Secured)).toBe(false);
    });

    it("returns true for active statuses", () => {
      expect(isActiveStatus(OrderStatus.FactoryOrder)).toBe(true);
      expect(isActiveStatus(OrderStatus.Locate)).toBe(true);
      expect(isActiveStatus(OrderStatus.DealerExchange)).toBe(true);
    });
  });

  describe("StatusBadge", () => {
    it("displays Secured for Received status", () => {
      render(<StatusBadge status={OrderStatus.Received} />);
      expect(screen.getByText("Secured")).toBeInTheDocument();
    });

    it("displays Secured for Delivered status", () => {
      render(<StatusBadge status={OrderStatus.Delivered} />);
      expect(screen.getByText("Secured")).toBeInTheDocument();
    });

    it("displays original status for active statuses", () => {
      render(<StatusBadge status={OrderStatus.FactoryOrder} />);
      expect(screen.getByText("Factory Order")).toBeInTheDocument();
    });
  });

  describe("OrderCard Mark Secured Button", () => {
    it("shows Mark Secured button for active orders when user is manager", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Mark Secured asks where the car is: incoming or on the ground
      expect(screen.getByRole("button", { name: "Mark secured: incoming" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Mark secured: on the ground" })).toBeInTheDocument();
    });

    it("does NOT show Mark Received or Mark Delivered buttons", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should NOT show old buttons
      expect(
        screen.queryByRole("button", { name: /mark as received/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /mark as delivered/i }),
      ).not.toBeInTheDocument();
    });

    it("calls onUpdateStatus with Delivered and the car location when Mark Secured is clicked", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Click Mark Secured: on the ground
      await user.click(screen.getByRole("button", { name: "Mark secured: on the ground" }));

      // Delivered is the DB value for secured; the location rides along
      expect(mockOnUpdateStatus).toHaveBeenCalledWith(
        order.id,
        OrderStatus.Delivered,
        "ground",
      );
    });

    it("does not show Mark Secured button for secured orders", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should NOT show Mark Secured button for already secured orders
      expect(
        screen.queryByRole("button", { name: /mark secured/i }),
      ).not.toBeInTheDocument();
    });

    it("does not show Mark Secured button for non-manager users", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockNonManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should NOT show Mark Secured button for non-managers
      expect(
        screen.queryByRole("button", { name: /mark secured/i }),
      ).not.toBeInTheDocument();
    });

    it("shows Order Secured message for secured orders", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should show "Order Secured" message
      expect(screen.getByText("Order Secured")).toBeInTheDocument();
    });
  });

  describe("Where is the car (incoming / on the ground)", () => {
    it("manager switches a secured car from incoming to on the ground", async () => {
      const user = userEvent.setup();
      const onUpdateCarLocation = vi.fn();
      const order = createMockOrder({ status: OrderStatus.Delivered, securedCarLocation: "incoming" });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateCarLocation={onUpdateCarLocation}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );
      expect(screen.getByTestId("order-card-car-location")).toHaveTextContent("Incoming");
      await user.click(screen.getByRole("button", { name: /toggle order details/i }));

      expect(screen.getByTestId("car-location-incoming")).toHaveAttribute("aria-pressed", "true");
      await user.click(screen.getByTestId("car-location-ground"));
      expect(onUpdateCarLocation).toHaveBeenCalledWith(order.id, "ground");

      // Clicking the current location does nothing.
      await user.click(screen.getByTestId("car-location-incoming"));
      expect(onUpdateCarLocation).toHaveBeenCalledTimes(1);
    });

    it("reps never see the location switch", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered, securedCarLocation: "incoming" });
      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateCarLocation={vi.fn()}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockNonManagerUser}
        />,
      );
      await user.click(screen.getByRole("button", { name: /toggle order details/i }));
      expect(screen.queryByTestId("car-location-ground")).not.toBeInTheDocument();
    });
  });

  describe("Create to Secured Flow", () => {
    it("active order can be marked secured directly (single step)", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Locate });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // One tap: Mark secured: incoming
      await user.click(screen.getByRole("button", { name: "Mark secured: incoming" }));

      // Verify single-step flow: directly updates to Delivered status, incoming
      expect(mockOnUpdateStatus).toHaveBeenCalledTimes(1);
      expect(mockOnUpdateStatus).toHaveBeenCalledWith(
        order.id,
        OrderStatus.Delivered,
        "incoming",
      );
    });
  });

  describe("Unsecure Action (Mark as Unsecured)", () => {
    it("shows Mark as Unsecured button for secured orders when user is manager", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should show Mark as Unsecured button
      expect(
        screen.getByRole("button", { name: /mark as unsecured/i }),
      ).toBeInTheDocument();
    });

    it("does NOT show Mark as Unsecured button for non-manager users", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockNonManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should NOT show Mark as Unsecured button for non-managers
      expect(
        screen.queryByRole("button", { name: /mark as unsecured/i }),
      ).not.toBeInTheDocument();
    });

    it("does NOT show Mark as Unsecured button for active orders", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should NOT show Mark as Unsecured button for active orders
      expect(
        screen.queryByRole("button", { name: /mark as unsecured/i }),
      ).not.toBeInTheDocument();
    });

    it("shows confirmation dialog when Mark as Unsecured is clicked", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Click Mark as Unsecured
      const unsecureButton = screen.getByRole("button", {
        name: /mark as unsecured/i,
      });
      await user.click(unsecureButton);

      // Should show confirmation dialog
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.getByText("Confirm Unsecure Action")).toBeInTheDocument();
      expect(screen.getByText(/order will move back to/i)).toBeInTheDocument();
    });

    it("closes confirmation dialog when Cancel is clicked", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand and click unsecure
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);
      const unsecureButton = screen.getByRole("button", {
        name: /mark as unsecured/i,
      });
      await user.click(unsecureButton);

      // Click Cancel
      const cancelButton = screen.getByRole("button", { name: /cancel/i });
      await user.click(cancelButton);

      // Dialog should be closed and onUpdateStatus should NOT be called
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockOnUpdateStatus).not.toHaveBeenCalled();
    });

    it("calls onUpdateStatus with Factory Order when unsecure is confirmed", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Delivered });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand and click unsecure
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);
      const unsecureButton = screen.getByRole("button", {
        name: /mark as unsecured/i,
      });
      await user.click(unsecureButton);

      // Confirm the action
      const confirmButton = screen.getByRole("button", {
        name: /yes, mark as unsecured/i,
      });
      await user.click(confirmButton);

      // Should call onUpdateStatus with Factory Order status
      expect(mockOnUpdateStatus).toHaveBeenCalledWith(
        order.id,
        OrderStatus.FactoryOrder,
      );
    });

    it("works with legacy Received status as well", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.Received });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockManagerUser}
        />,
      );

      // Expand the card
      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Should show Mark as Unsecured button for legacy Received status
      expect(
        screen.getByRole("button", { name: /mark as unsecured/i }),
      ).toBeInTheDocument();
    });
  });

  describe("Manager Permission Enforcement", () => {
    it("non-manager cannot see Mark Secured button", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockNonManagerUser}
        />,
      );

      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      expect(
        screen.queryByRole("button", { name: /mark secured/i }),
      ).not.toBeInTheDocument();
    });

    it("non-manager cannot see status change dropdown", async () => {
      const user = userEvent.setup();
      const order = createMockOrder({ status: OrderStatus.FactoryOrder });

      render(
        <OrderCard
          order={order}
          onUpdateStatus={mockOnUpdateStatus}
          onUpdateOrderDetails={mockOnUpdateOrderDetails}
          onDeleteOrder={mockOnDeleteOrder}
          currentUser={mockNonManagerUser}
        />,
      );

      const expandButton = screen.getByRole("button", {
        name: /toggle order details/i,
      });
      await user.click(expandButton);

      // Non-manager should see status text but not dropdown
      expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
      expect(screen.getByText(/status:/i)).toBeInTheDocument();
    });
  });
});
