import type { Timestamp } from "firebase/firestore";

export enum OrderStatus {
  FactoryOrder = "Factory Order",
  // Legacy status: Locate is no longer selectable in the UI for new orders,
  // but is retained for backward compatibility with existing database records.
  // Existing orders with this status will display correctly, but users cannot
  // select this option when creating new orders or changing status.
  Locate = "Locate",
  DealerExchange = "Dealer Exchange",
  Received = "Received",
  Delivered = "Delivered",
  // Note: Secured is a UI-only status that maps legacy 'Received' and 'Delivered' for display
  // The database still stores 'Delivered' when marking an order as secured
  Secured = "Secured",
}

export type SecuredCarLocation = "incoming" | "ground";

export interface Order {
  id: string;
  salesperson: string;
  manager: string;
  date: string;
  customerName: string;
  stockNumber?: string;
  dealNumber: string;
  vin?: string;
  year: string;
  model: string;
  modelNumber: string;
  exteriorColor1: string; // Previously 'color'
  exteriorColor2?: string; // Previously 'extOption1'
  exteriorColor3?: string; // Previously 'extOption2'
  interiorColor1: string; // Previously 'interiorColor'
  interiorColor2?: string; // Previously 'intOption1'
  interiorColor3?: string; // Previously 'intOption2'
  msrp: number;
  sellingPrice?: number;
  gross?: number;
  depositAmount: number;
  status: OrderStatus;
  options: string;
  notes?: string;
  createdAt?: Timestamp; // Firestore server timestamp for ordering
  createdByUid?: string; // UID of user who created the order
  createdByEmail?: string; // Email of user who created the order
  salespersonEmail?: string; // Optional explicit reminder recipient for the salesperson

  // Denormalized note preview fields (written by managers when adding process notes)
  latestNoteText?: string;
  latestNoteAt?: Timestamp;
  latestNoteByUid?: string;
  latestNoteByName?: string;

  // Allocation vehicle linking (manager-only writes, enforced by Firestore rules)
  allocatedVehicleId?: string;       // ID of linked allocation vehicle — vehicle.id from the allocation snapshot
  allocatedVehicleInfo?: string;     // Human-readable summary (e.g. "RX 350 - Eminent White Pearl - May 2026")
  linkedAt?: Timestamp;              // When the link was created
  linkedByUid?: string;              // Manager who created the link

  // Historical record of which allocation vehicle fulfilled a SECURED order.
  // Set when the order is secured (the live vehicle_links slot is still freed);
  // preserves "who got which car" after the deal closes. Read-only in the UI.
  securedVehicleInfo?: string;

  // When the order was secured and where the car is (Rob, 2026-11-28: "GOT CAR
  // MEANS ITS SECURED - EITHER INCOMING OR GROUND"). Manager-written: set on
  // secure, cleared on unsecure. Orders secured before 2026-11-28 have neither.
  securedAt?: Timestamp;
  securedCarLocation?: SecuredCarLocation;

  // Dealer Exchange additional fields (optional, for DX pipeline tracking)
  dxDealerName?: string;             // Trading dealer name
  dxExpectedArrival?: string;        // Expected arrival date

  // Unsecured reminder automation (server-written after email sends)
  lastUnsecuredReminderAt?: Timestamp;
  unsecuredReminderCount?: number;
  unsecuredReminderLastEmail?: string;
  unsecuredReminderMuted?: boolean;

  // Manager notification automation (server-written after email sends)
  newOrderNotificationSentAt?: Timestamp;
  newOrderNotificationRecipientEmails?: string[];
  newOrderNotificationMuted?: boolean;
  newOrderNotificationQueuedAt?: Timestamp;
  newOrderNotificationQueueId?: string;
  newOrderNotificationQueuedRecipientEmails?: string[];
  newOrderNotificationLastFailureAt?: Timestamp;
  newOrderNotificationLastFailure?: string;
  newOrderNotificationLastFailureRecipients?: string[];
}

export interface AppUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  isManager: boolean;
  /** Whether the user account is active (not disabled). Defaults to true if not set. */
  isActive?: boolean;
  /** Timestamp when the user was disabled (if applicable) */
  disabledAt?: Timestamp;
  /** UID of the manager who disabled this user (if applicable) */
  disabledBy?: string;
  /** Timestamp when the user document was created */
  createdAt?: Timestamp;
  /** Timestamp when the user document was last updated */
  updatedAt?: Timestamp;
}

export type OrderNoteRole = "user" | "manager" | "admin";

export interface OrderNote {
  id: string;
  text: string;
  createdAt?: Timestamp;
  createdByUid?: string;
  createdByName?: string;
  createdByEmail?: string;
  createdByRole?: OrderNoteRole;
}
