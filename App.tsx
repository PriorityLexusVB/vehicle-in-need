import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Routes, Route, useLocation, useSearchParams, Navigate } from "react-router-dom";
import { onAuthStateChanged, signOut } from "firebase/auth";
import {
  collection,
  query,
  orderBy,
  where,
  onSnapshot,
  doc,
  getDoc,
  setDoc,
  addDoc,
  serverTimestamp,
  updateDoc,
  deleteField,
  writeBatch,
  Timestamp,
  FirestoreError,
  QuerySnapshot,
  DocumentData,
} from "firebase/firestore";
import { db, auth } from "./services/firebase";
import { Order, OrderStatus, AppUser, type SecuredCarLocation } from "./types";
import {
  USERS_COLLECTION,
  isSecuredStatus,
  isActiveStatus,
} from "./constants";
import Header from "./components/Header";
import OrderForm from "./components/OrderForm";
import OrderList from "./components/OrderList";
import Login from "./components/Login";
import LoadingSpinner from "./components/LoadingSpinner";
import SettingsPage from "./components/SettingsPage";
import DashboardStats from "./components/DashboardStats";
import ProtectedRoute from "./components/ProtectedRoute";
import ZeroManagerWarning from "./components/ZeroManagerWarning";
import CSVUpload from "./components/CSVUpload";
import AllocationBoard from "./components/AllocationBoard";
import DealerExchange from "./components/DealerExchange";
import { CSVOrderData } from "./src/utils/csvParser";
// canvas-confetti is dynamically imported at the usage site to avoid bundling in the main chunk
import { PlusIcon } from "./components/icons/PlusIcon";
import { CloseIcon } from "./components/icons/CloseIcon";
import { UploadIcon } from "./components/icons/UploadIcon";
import { useRegisterSW } from "virtual:pwa-register/react";
import { subscribeLatestAllocationSnapshot } from "./services/allocationService";
import { AllocationSnapshot } from "./src/utils/allocationTypes";
import { summarizeGotCar, summarizeOpenOrders } from "./src/utils/carStatus";
import { buildLatestModelNumberTotals } from "./src/utils/allocationModelNumberTotals";
import { computeOrderMatchSummaries, OrderMatchSummary } from "./src/utils/orderMatchSummary";
import { CURRENT_DX_SOURCE, fetchDxSheetWithMetadata } from "./src/utils/dxSheetParser";
import { currentFileDxTrades } from "./src/utils/dxCurrentFileScope";
import { getLegacyDxDestination } from "./src/utils/dxNavigation";
import {
  beginDxRefresh,
  completeDxRefresh,
  createDxFeedState,
  failDxRefresh,
  resetDxFeed,
} from "./src/utils/dxFeedState";
import {
  deleteOrderAndReleaseVehicle,
  releaseVehicleAndUpdateOrderStatus,
  updateSecuredCarLocation,
} from "./services/orderLinkingService";
import { useVehicleLinks } from "./services/useVehicleLinks";


// Type guard to verify if an error is a FirestoreError.
// Checks for FirestoreError-specific properties to distinguish from generic errors.
const isFirestoreError = (error: unknown): error is FirestoreError => {
  if (typeof error !== "object" || error === null) return false;
  const err = error as Record<string, unknown>;
  // FirestoreError has code (string), message (string), and name properties
  return (
    typeof err.code === "string" &&
    typeof err.message === "string" &&
    typeof err.name === "string"
  );
};

// Helper function to map Firestore QuerySnapshot documents to Order objects.
// Defined outside component to avoid recreation on every render.
const mapDocsToOrders = (
  querySnapshot: QuerySnapshot<DocumentData>,
): Order[] => {
  return querySnapshot.docs.map(
    (docSnapshot) =>
      ({
        ...docSnapshot.data(),
        id: docSnapshot.id,
      }) as Order,
  );
};

const App: React.FC = () => {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const highlightedOrderId = searchParams.get("highlight");
  const [orders, setOrders] = useState<Order[]>([]);
  const [user, setUser] = useState<AppUser | null>(null);
  const [allUsers, setAllUsers] = useState<AppUser[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isOrderFormVisible, setIsOrderFormVisible] = useState(false);
  const [isCSVUploadVisible, setIsCSVUploadVisible] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [allocationSnapshot, setAllocationSnapshot] = useState<AllocationSnapshot | null>(null);
  const [allocationSnapshotStatus, setAllocationSnapshotStatus] = useState<"loading" | "ready" | "missing" | "error">("loading");
  const [dxFeed, setDxFeed] = useState(() =>
    createDxFeedState(),
  );
  const dxRefreshRequestId = useRef(0);
  const [stats, setStats] = useState({
    totalActive: 0,
    awaitingAction: 0,
    securedLast30Days: 0,
  });
  const { linksByVehicleId, loading: linksLoading, error: linksError } = useVehicleLinks(Boolean(user));

  const refreshDx = useCallback(async () => {
    const requestId = ++dxRefreshRequestId.current;
    const attemptedAt = new Date();
    setDxFeed((previous) => {
      return beginDxRefresh(previous, attemptedAt);
    });

    const controller = new AbortController();
    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, 10_000);
    try {
      const result = await fetchDxSheetWithMetadata(CURRENT_DX_SOURCE, { signal: controller.signal });
      if (requestId !== dxRefreshRequestId.current) return;
      const completedAt = new Date();
      setDxFeed((previous) => completeDxRefresh(
        previous,
        currentFileDxTrades(result.trades),
        completedAt,
        result.rejectedRows,
      ));
    } catch (error) {
      if (requestId !== dxRefreshRequestId.current) return;
      const message = didTimeout
        ? "Dealer Exchange source timed out after 10 seconds."
        : error instanceof Error
        ? error.message
        : "Unable to load the Dealer Exchange source.";
      setDxFeed((previous) => failDxRefresh(previous, message, new Date()));
    } finally {
      clearTimeout(timeoutId);
    }
  }, []);

  // Track if we've already shown the fallback warning
  const fallbackWarningShown = useRef(false);

  // Service Worker registration with update notification
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegistered() {
      // registered
    },
    onRegisterError(error) {
      console.error("SW registration error", error);
    },
  });

  // Version is logged by diagnostics module in main.tsx
  useEffect(() => {
    // noop — version info available via logBundleInfo() in src/diagnostics.ts
  }, []);

  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, async (authUser) => {
      try {
        // Only process users with valid Priority Automotive email addresses
        if (authUser && authUser.email?.endsWith("@priorityautomotive.com")) {
          // At this point, authUser.email is guaranteed to be a non-null string
          // because the optional chaining + endsWith check ensures it
          const userEmail = authUser.email; // Type narrowing for clarity
          const userDocRef = doc(db, USERS_COLLECTION, authUser.uid);

          let userDoc;
          try {
            userDoc = await getDoc(userDocRef);
          } catch (firestoreError) {
            console.error(
              "%c❌ Firestore Error - Failed to fetch user document",
              "color: #ef4444; font-weight: bold;",
              firestoreError,
            );
            // Create a minimal user object from auth data only - always set isManager to false
            // since we can't verify their status. They can still use non-manager features.
            const fallbackUser: AppUser = {
              uid: authUser.uid,
              email: userEmail,
              displayName: authUser.displayName,
              isManager: false,
            };
            setUser(fallbackUser);
            setIsLoading(false);
            return;
          }

          let appUser: AppUser;

          if (!userDoc.exists()) {
            // NEW USER: First-time login - always create with isManager: false.
            // This is required by Firestore security rules which prevent self-escalation.
            // Users must be promoted to manager by an existing manager via the Settings page
            // or by running the set-manager-custom-claims.mjs admin script.
            // Create user document with isManager: false (required by security rules)
            const newUserDoc = {
              uid: authUser.uid,
              email: userEmail,
              displayName: authUser.displayName,
              isManager: false,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };

            appUser = {
              uid: authUser.uid,
              email: userEmail,
              displayName: authUser.displayName,
              isManager: false,
            };

            try {
              await setDoc(userDocRef, newUserDoc);
            } catch (firestoreError) {
              console.error(
                "%c❌ Firestore Error - Failed to create user document",
                "color: #ef4444; font-weight: bold;",
                firestoreError,
              );
              // Continue with the in-memory user object - they can still use non-manager features
              console.warn("Proceeding with in-memory user object");
            }
          } else {
            // EXISTING USER: Firestore is the single source of truth for the manager role.
            // Changes made via Settings page will persist because we read from Firestore.
            const existingData = userDoc.data();
            let isManager = existingData.isManager;

            // One-time migration for older user documents that might not have the isManager field.
            // Checking for non-boolean handles undefined, null, and any incorrectly stored values.
            // NOTE: We can only set isManager to false here due to security rules.
            // Manager promotion must be done by an existing manager via Settings or admin scripts.
            if (typeof isManager !== "boolean") {
              isManager = false;
            }

            // Update displayName if it changed and set updatedAt timestamp
            const updates: Record<string, unknown> = {
              updatedAt: serverTimestamp(),
            };

            // Update displayName if it changed from Firebase Auth
            if (existingData.displayName !== authUser.displayName) {
              updates.displayName = authUser.displayName;
            }

            try {
              await updateDoc(userDocRef, updates);
            } catch (firestoreError) {
              // This is non-critical - user can still use the app
              // Log detailed info to help diagnose permission issues
              console.warn(
                "%c⚠️ Could not update user document timestamp",
                "color: #f59e0b; font-weight: bold;",
              );
              console.warn("Error details:", firestoreError);
              console.warn("Update attempted:", JSON.stringify(updates));
              console.warn("User document fields:", Object.keys(existingData));
              console.warn("User isManager:", isManager);
              console.warn(
                "If this is a permission error, ensure Firestore rules are deployed:",
                "firebase deploy --only firestore:rules",
              );
              console.warn(
                "For managers, sync custom claims:",
                "npm run seed:managers:apply -- --emails " + userEmail,
              );
            }

            appUser = {
              uid: authUser.uid,
              email: userEmail,
              displayName: authUser.displayName,
              isManager: isManager, // This value came from Firestore, ensuring Settings changes persist.
            };
          }

          setUser(appUser);
        } else {
          if (authUser) {
            // Domain restriction: Only @priorityautomotive.com emails are allowed.
            await signOut(auth);
            alert(
              "Access denied. Please use a '@priorityautomotive.com' email address.",
            );
          }
          setUser(null);
        }
      } catch (error) {
        console.error(
          "%c❌ Critical Auth Error",
          "color: #ef4444; font-weight: bold;",
          error,
        );
        // On critical error, sign out and show error
        setUser(null);
        alert(
          "An unexpected error occurred during sign-in. Please try again or contact support if this persists.",
        );
      } finally {
        setIsLoading(false);
      }
    });

    return () => unsubscribeAuth();
  }, []);

  // Helper function to process orders data, update stats, and clear permission errors.
  // This is used both for successful data loads and as part of the error recovery mechanism.
  // Also resets fallbackWarningShown so users are notified if permissions fail again.
  const processOrdersData = useCallback((ordersData: Order[]) => {
    setOrders(ordersData);
    // Clear any previous permission errors when data loads successfully
    setPermissionError(null);
    // Reset fallback warning so user is notified if permissions fail again
    fallbackWarningShown.current = false;

    // Calculate stats using isSecuredStatus and isActiveStatus for consistency
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const newStats = ordersData.reduce(
      (acc, order) => {
        // Count active orders (not secured)
        if (isActiveStatus(order.status)) {
          acc.totalActive++;
        }
        // Count orders awaiting action (Factory Order, Locate, Dealer Exchange)
        if (
          [
            OrderStatus.FactoryOrder,
            OrderStatus.Locate,
            OrderStatus.DealerExchange,
          ].includes(order.status)
        ) {
          acc.awaitingAction++;
        }
        // Count secured orders in last 30 days (includes legacy Received/Delivered)
        const createdAtDate = (order.createdAt as Timestamp)?.toDate();
        if (
          isSecuredStatus(order.status) &&
          createdAtDate &&
          createdAtDate > thirtyDaysAgo
        ) {
          acc.securedLast30Days++;
        }
        return acc;
      },
      {
        totalActive: 0,
        awaitingAction: 0,
        securedLast30Days: 0,
      },
    );
    setStats(newStats);
  }, []);

  useEffect(() => {
    if (!user) {
      // If user is not logged in, reset state
      Promise.resolve().then(() => {
        setOrders([]);
        setAllUsers([]);
        setPermissionError(null);
        // Clear manager-only allocation/DX state so it can't leak into a
        // rep's surfaces after a same-session account switch.
        setAllocationSnapshot(null);
        dxRefreshRequestId.current += 1;
        setDxFeed(resetDxFeed());
        setStats({
          totalActive: 0,
          awaitingAction: 0,
          securedLast30Days: 0,
        });
      });
      // Reset fallback warning when user logs out
      fallbackWarningShown.current = false;
      return;
    }

    let unsubscribeOrders: (() => void) | undefined;
    let unsubscribeOrdersFallback: (() => void) | undefined;
    let unsubscribeUsers: (() => void) | undefined;

    // Determine the appropriate query based on user role
    // For managers: First try to fetch ALL orders
    // For non-managers: Only fetch their own orders
    const isManagerQuery = user.isManager;

    // Query for user's own orders (used as fallback for managers or primary for non-managers)
    const userOwnOrdersQuery = query(
      collection(db, "orders"),
      where("createdByUid", "==", user.uid),
      orderBy("createdAt", "desc"),
    );

    // Query for all orders (manager-only)
    const allOrdersQuery = query(
      collection(db, "orders"),
      orderBy("createdAt", "desc"),
    );

    // Helper to log permission error details for debugging
    const logPermissionErrorDetails = (queryType: "manager" | "user") => {
      console.error(
        "%c🔐 Permission Error Details",
        "color: #f59e0b; font-weight: bold;",
      );
      if (import.meta.env.DEV) {
        console.error("User UID:", user.uid);
        console.error("User email:", user.email);
      }
      console.error("User isManager (app state):", user.isManager);
      console.error("Query type attempted:", queryType);
    };

    // Helper to set up fallback listener for manager's own orders.
    // Called when a manager query fails due to missing custom claims.
    const setupManagerFallback = () => {
      // Unsubscribe from manager query before setting up fallback to prevent race conditions
      unsubscribeOrders?.();

      console.warn(
        "%c⚠️ Manager permissions issue - falling back to user's own orders",
        "color: #f59e0b; font-weight: bold;",
      );
      console.info(
        "To resolve: Run the set-manager-custom-claims.mjs script to sync custom claims",
      );

      // Show user-facing warning only once per session
      if (!fallbackWarningShown.current) {
        fallbackWarningShown.current = true;
        setPermissionError(
          "Unable to load all orders. Showing only your orders. Please contact an administrator to update your permissions.",
        );
      }

      // Set up fallback listener for user's own orders
      unsubscribeOrdersFallback = onSnapshot(
        userOwnOrdersQuery,
        (querySnapshot) => {
          const ordersData = mapDocsToOrders(querySnapshot);
          processOrdersData(ordersData);
        },
        (fallbackError) => {
          console.error(
            "%c❌ Critical: Fallback orders query also failed",
            "color: #ef4444; font-weight: bold;",
            fallbackError,
          );
          setPermissionError(
            "Unable to load orders. Please try refreshing the page or contact support.",
          );
        },
      );
    };

    // Error handler for orders query.
    // Handles different error scenarios:
    // - permission-denied for managers: Falls back to user's own orders (likely missing custom claims)
    // - permission-denied for non-managers: Shows permission error message
    // - Other errors (network, etc.): Shows generic error message
    const handleOrdersError = (
      error: unknown,
      queryType: "manager" | "user",
    ) => {
      // Log error details for debugging
      console.error(
        `%c❌ Error fetching orders (${queryType} query)`,
        "color: #ef4444; font-weight: bold;",
      );

      // Verify error is a FirestoreError before accessing its properties
      if (!isFirestoreError(error)) {
        console.error("Unexpected error type:", error);
        setPermissionError(
          "An unexpected error occurred. Please try refreshing the page.",
        );
        return;
      }

      console.error("Error code:", error.code);
      console.error("Error message:", error.message);

      if (error.code === "permission-denied") {
        logPermissionErrorDetails(queryType);

        // For managers with Firestore isManager=true but missing custom claims,
        // fall back to querying only their own orders instead of failing completely
        if (queryType === "manager" && user.isManager) {
          setupManagerFallback();
        } else {
          // Non-manager permission error or other permission issues
          setPermissionError(
            "Unable to load orders due to a permissions error. Please try refreshing the page or contact support.",
          );
        }
      } else {
        // Network or other non-permission errors
        setPermissionError(
          "Unable to load orders. Please check your internet connection and try again.",
        );
      }
    };

    // Set up the primary orders listener
    if (isManagerQuery) {
      // Manager: Try to fetch all orders first
      unsubscribeOrders = onSnapshot(
        allOrdersQuery,
        (querySnapshot) => {
          const ordersData = mapDocsToOrders(querySnapshot);
          processOrdersData(ordersData);
        },
        (error) => handleOrdersError(error, "manager"),
      );
    } else {
      // Non-manager: Only fetch their own orders
      unsubscribeOrders = onSnapshot(
        userOwnOrdersQuery,
        (querySnapshot) => {
          const ordersData = mapDocsToOrders(querySnapshot);
          processOrdersData(ordersData);
        },
        (error) => handleOrdersError(error, "user"),
      );
    }

    // Fetch all users (only for managers)
    if (user.isManager) {
      const usersQuery = query(
        collection(db, USERS_COLLECTION),
        orderBy("displayName", "asc"),
      );
      unsubscribeUsers = onSnapshot(
        usersQuery,
        (querySnapshot) => {
          const usersData: AppUser[] = querySnapshot.docs.map(
            (docSnapshot) => docSnapshot.data() as AppUser,
          );
          setAllUsers(usersData);
        },
        (error) => {
          // Verify error is a FirestoreError before accessing its properties
          if (!isFirestoreError(error)) {
            console.error("Unexpected error type:", error);
            return;
          }

          console.error(
            "%c❌ Error fetching users from Firestore",
            "color: #ef4444; font-weight: bold;",
          );
          console.error("Error code:", error.code);
          console.error("Error message:", error.message);

          if (error.code === "permission-denied") {
            console.error(
              "%c🔐 Users Permission Error - Manager may need custom claims",
              "color: #f59e0b; font-weight: bold;",
            );
            // Don't show a separate error - the orders error message is enough
            // Just log for debugging
          }
        },
      );
    }

    // Subscribe to allocation snapshot for match badges on dashboard cards (managers only)
    let unsubscribeAllocation: (() => void) | undefined;
    if (user.isManager) {
      setAllocationSnapshotStatus("loading");
      unsubscribeAllocation = subscribeLatestAllocationSnapshot(
        (snapshot) => {
          setAllocationSnapshot(snapshot);
          setAllocationSnapshotStatus(snapshot ? "ready" : "missing");
        },
        () => {
          setAllocationSnapshot(null);
          setAllocationSnapshotStatus("error");
        },
      );
      void refreshDx();
    } else {
      // Non-manager (incl. a manager→rep same-session switch): clear any
      // allocation/DX state left over from a prior manager session so the
      // order-card availability chip / match badges never render manager-only
      // allocation data on a rep's cards.
      setAllocationSnapshot(null);
      setAllocationSnapshotStatus("missing");
      dxRefreshRequestId.current += 1;
      setDxFeed(resetDxFeed());
    }

    return () => {
      unsubscribeOrders?.();
      unsubscribeOrdersFallback?.();
      unsubscribeUsers?.();
      unsubscribeAllocation?.();
      dxRefreshRequestId.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- processOrdersData is stable (useCallback with []), mapDocsToOrders/isFirestoreError are module-level functions
  }, [user, refreshDx]);

  const handleAddOrder = useCallback(
    async (newOrder: Omit<Order, "id">): Promise<boolean> => {
      // Validate user is authenticated and has required fields
      if (!user?.uid || !user?.email) {
        console.error(
          "Cannot create order: User not authenticated or missing required fields",
          {
            hasUser: !!user,
            hasUid: !!user?.uid,
            hasEmail: !!user?.email,
          },
        );
        alert(
          "Cannot create order: You must be logged in. Please refresh the page and try again.",
        );
        return false;
      }

      // Additional check: Ensure Firebase auth current user matches our user state
      const currentAuthUser = auth.currentUser;
      if (!currentAuthUser) {
        console.error("Cannot create order: Firebase auth.currentUser is null");
        alert("Authentication error: Please refresh the page and try again.");
        return false;
      }

      // Verify the auth user email matches our app user email
      if (currentAuthUser.email !== user.email) {
        console.error("Cannot create order: Auth email mismatch", {
          authEmail: currentAuthUser.email,
          appEmail: user.email,
        });
        alert(
          "Authentication sync error: Please refresh the page and try again.",
        );
        return false;
      }

      try {
        const orderPayload = { ...newOrder };
        Object.keys(orderPayload).forEach((key) => {
          if (orderPayload[key as keyof typeof orderPayload] === undefined) {
            delete orderPayload[key as keyof typeof orderPayload];
          }
        });

        // Prepare the final document to be written to Firestore
        const finalOrder = {
          ...orderPayload,
          createdAt: serverTimestamp(),
          createdByUid: user.uid,
          createdByEmail: user.email,
        };

        // Debug: Log the exact payload being sent (development only to avoid production overhead)
        if (import.meta.env.DEV) {
          console.log(
            "%c📝 Creating Order - Payload Details",
            "color: #3b82f6; font-weight: bold;",
          );
          console.log("User authenticated:", !!user.uid);
          console.log("Email present:", !!user.email);
          console.log("Auth current user synced:", !!currentAuthUser.uid);
          console.log("Email match:", currentAuthUser.email === user.email);
          console.log("Order Status:", orderPayload.status);
          console.log("Payload has createdAt:", "createdAt" in finalOrder);
          console.log("Payload keys (count):", Object.keys(finalOrder).length);
          console.log("Full payload (createdAt will be server timestamp):", {
            ...finalOrder,
            createdAt: "[SERVER_TIMESTAMP]",
          });
        }

        await addDoc(collection(db, "orders"), finalOrder);

        if (import.meta.env.DEV) {
          console.log(
            "%c✅ Order created successfully",
            "color: #10b981; font-weight: bold;",
          );
        }
        return true;
      } catch (error) {
        console.error("Error adding order: ", error);

        // Provide more specific error messages based on the error
        if (error instanceof Error) {
          if (error.message.includes("Missing or insufficient permissions")) {
            alert(
              "Failed to add order: Permission denied. Please ensure you're logged in and try again.",
            );
          } else {
            // Log full error for debugging but show generic message to user
            console.error("Detailed error:", error.message);
            alert(
              "Failed to add order. Please try again or contact support if the issue persists.",
            );
          }
        } else {
          alert("Failed to add order. Please try again.");
        }
        return false;
      }
    },
    [user],
  );

  const handleAddOrderAndCloseForm = useCallback(
    async (newOrder: Omit<Order, "id">): Promise<boolean> => {
      const success = await handleAddOrder(newOrder);
      if (success) {
        setIsOrderFormVisible(false);
      }
      return success;
    },
    [handleAddOrder],
  );

  const handleCSVUpload = useCallback(
    async (
      csvOrders: CSVOrderData[],
    ): Promise<{ success: number; failed: number }> => {
      // Validate user is authenticated and has required fields
      if (!user?.uid || !user?.email) {
        console.error("Cannot upload CSV: User not authenticated");
        throw new Error("User not authenticated");
      }

      // Additional check: Ensure Firebase auth current user matches our user state
      const currentAuthUser = auth.currentUser;
      if (!currentAuthUser || currentAuthUser.email !== user.email) {
        console.error("Cannot upload CSV: Auth state mismatch");
        throw new Error("Authentication error");
      }

      let success = 0;
      let failed = 0;

      if (import.meta.env.DEV) {
        console.log(
          "%c📤 CSV Upload - Starting bulk import",
          "color: #3b82f6; font-weight: bold;",
        );
        console.log("Orders to import:", csvOrders.length);
      }

      // Build order payloads
      const ordersRef = collection(db, "orders");
      const payloads = csvOrders.map((csvOrder) => {
        const orderPayload: Record<string, unknown> = {
          salesperson: csvOrder.salesperson,
          manager: csvOrder.manager,
          date: csvOrder.date,
          customerName: csvOrder.customerName,
          dealNumber: csvOrder.dealNumber,
          year: csvOrder.year,
          model: csvOrder.model,
          modelNumber: csvOrder.modelNumber,
          exteriorColor1: csvOrder.exteriorColor1,
          interiorColor1: csvOrder.interiorColor1,
          msrp: csvOrder.msrp,
          depositAmount: csvOrder.depositAmount,
          status: csvOrder.status,
          options: csvOrder.options,
          notes: csvOrder.notes,
          createdAt: serverTimestamp(),
          createdByUid: user.uid,
          createdByEmail: user.email,
        };

        // Add optional fields only if they have values
        if (csvOrder.stockNumber)
          orderPayload.stockNumber = csvOrder.stockNumber;
        if (csvOrder.vin) orderPayload.vin = csvOrder.vin;
        if (csvOrder.exteriorColor2)
          orderPayload.exteriorColor2 = csvOrder.exteriorColor2;
        if (csvOrder.exteriorColor3)
          orderPayload.exteriorColor3 = csvOrder.exteriorColor3;
        if (csvOrder.interiorColor2)
          orderPayload.interiorColor2 = csvOrder.interiorColor2;
        if (csvOrder.interiorColor3)
          orderPayload.interiorColor3 = csvOrder.interiorColor3;
        if (csvOrder.sellingPrice !== undefined)
          orderPayload.sellingPrice = csvOrder.sellingPrice;
        if (csvOrder.gross !== undefined)
          orderPayload.gross = csvOrder.gross;

        return orderPayload;
      });

      // Firestore batches support max 500 operations — split if needed
      const BATCH_LIMIT = 500;
      for (let i = 0; i < payloads.length; i += BATCH_LIMIT) {
        const chunk = payloads.slice(i, i + BATCH_LIMIT);
        const batch = writeBatch(db);

        for (const payload of chunk) {
          const newDocRef = doc(ordersRef);
          batch.set(newDocRef, payload);
        }

        try {
          await batch.commit();
          success += chunk.length;
        } catch (error) {
          console.error(
            `Failed to import batch starting at index ${i}:`,
            error,
          );
          failed += chunk.length;
        }
      }

      if (import.meta.env.DEV) {
        console.log(
          "%c✅ CSV Upload Complete",
          "color: #10b981; font-weight: bold;",
        );
        console.log(`Success: ${success}, Failed: ${failed}`);
      }

      return { success, failed };
    },
    [user],
  );

  const handleUpdateOrderStatus = useCallback(
    async (orderId: string, status: OrderStatus, carLocation?: SecuredCarLocation) => {
      if (!user?.isManager) return; // Security check
      try {
        // When securing an order, clean up any vehicle link so the allocation
        // vehicle becomes available again for other customers.
        if (isSecuredStatus(status)) {
          await releaseVehicleAndUpdateOrderStatus(orderId, status, carLocation);
        } else {
          const orderDocRef = doc(db, "orders", orderId);
          // Leaving secured (or moving between open statuses): no secured date or
          // car location may survive on an open order.
          await updateDoc(orderDocRef, {
            status,
            securedAt: deleteField(),
            securedCarLocation: deleteField(),
          });
        }

        // Celebrate when a vehicle is delivered (the big win moment)
        if (status === OrderStatus.Delivered) {
          const { default: confetti } = await import("canvas-confetti");
          confetti({ particleCount: 80, spread: 70, origin: { y: 0.7 } });
        }
      } catch (error) {
        console.error("Error updating order status: ", error);
        alert("Failed to update status. Please try again.");
      }
    },
    [user],
  );

  // Incoming -> on the ground (or back) for an order that is already secured.
  const handleUpdateCarLocation = useCallback(
    async (orderId: string, carLocation: SecuredCarLocation) => {
      if (!user?.isManager) return; // Security check
      try {
        const updated = await updateSecuredCarLocation(orderId, carLocation);
        if (!updated) alert("This order is no longer secured, so where the car is was not changed.");
      } catch (error) {
        console.error("Error updating car location: ", error);
        alert("Failed to update where the car is. Please try again.");
      }
    },
    [user],
  );

  const handleUpdateOrderDetails = useCallback(
    async (
      orderId: string,
      updates: Partial<
        Pick<
          Order,
          | "salesperson"
          | "manager"
          | "date"
          | "customerName"
          | "stockNumber"
          | "dealNumber"
          | "vin"
          | "year"
          | "model"
          | "modelNumber"
          | "exteriorColor1"
          | "exteriorColor2"
          | "exteriorColor3"
          | "interiorColor1"
          | "interiorColor2"
          | "interiorColor3"
          | "msrp"
          | "sellingPrice"
          | "gross"
          | "depositAmount"
          | "options"
          | "notes"
        >
      >,
    ): Promise<boolean> => {
      if (!user?.isManager) return false; // Security check

      // Extra safety: do not allow edits on secured orders.
      const existingOrder = orders.find((o) => o.id === orderId);
      if (existingOrder && isSecuredStatus(existingOrder.status)) {
        alert("This order is secured and cannot be edited.");
        return false;
      }

      try {
        const sanitizedUpdates: Record<string, unknown> = { ...updates };
        Object.keys(sanitizedUpdates).forEach((key) => {
          if (sanitizedUpdates[key] === undefined) {
            delete sanitizedUpdates[key];
          }
        });

        const orderDocRef = doc(db, "orders", orderId);
        await updateDoc(orderDocRef, sanitizedUpdates);
        return true;
      } catch (error) {
        console.error("Error updating order details: ", error);
        alert("Failed to update order. Please try again.");
        return false;
      }
    },
    [user, orders],
  );

  const handleDeleteOrder = useCallback(
    async (orderId: string) => {
      if (!user?.isManager) return; // Security check
      if (
        window.confirm(
          "Are you sure you want to delete this order? This action cannot be undone.",
        )
      ) {
        try {
          await deleteOrderAndReleaseVehicle(orderId);
        } catch (error) {
          console.error("Error deleting order: ", error);
          alert("Failed to delete order. Please try again.");
        }
      }
    },
    [user],
  );

  const handleUpdateUserRole = useCallback(
    async (uid: string, isManager: boolean) => {
      if (!user?.isManager || user.uid === uid) return; // Security check
      // Optimistically update local state after backend function succeeds
      // Called from SettingsPage after successful backend update
      setAllUsers((prev) =>
        prev.map((u) => (u.uid === uid ? { ...u, isManager } : u)),
      );
    },
    [user],
  );

  const handleUserStatusChange = useCallback(
    (uid: string, isActive: boolean) => {
      if (!user?.isManager || user.uid === uid) return; // Security check
      // Update allUsers state to reflect the change
      setAllUsers((prev) =>
        prev.map((u) => (u.uid === uid ? { ...u, isActive } : u)),
      );
    },
    [user],
  );

  const handleLogout = async () => {
    await signOut(auth);
  };

  // Compute allocation + DX match summaries for dashboard order cards
  // Must be above early returns to satisfy rules-of-hooks
  const orderMatchSummaries = useMemo(() => {
    if (orders.length === 0) return new Map<string, OrderMatchSummary>();
    const vehicles = allocationSnapshot?.vehicles ?? [];
    if (vehicles.length === 0 && dxFeed.trades.length === 0) {
      return new Map<string, OrderMatchSummary>();
    }
    return computeOrderMatchSummaries(orders, vehicles, dxFeed.trades);
  }, [orders, allocationSnapshot, dxFeed.trades]);

  // Single source of truth for "is this car claimed?" — the vehicle_links
  // collection ONLY. (Previously this also unioned order.allocatedVehicleId,
  // which let a stale order field with no matching vehicle_links doc falsely
  // mark a car taken and disagree with the allocation board, which always used
  // pure vehicle_links. The "car taken" set now matches the board everywhere.
  // NB: an orphan order's OWN card still shows its stale allocatedVehicleId as
  // "Linked Vehicle" — pre-existing, and clearable via its Unlink button.)
  const linkedVehicleIds = useMemo(
    () => new Set(linksByVehicleId.keys()),
    [linksByVehicleId],
  );

  // Dashboard headline: did we get the car? (got / on the way / still waiting).
  // Did we get the car? Got = secured; open orders split into exchange / waiting.
  const openOrderSummary = useMemo(() => summarizeOpenOrders(orders), [orders]);
  const gotCarSummary = useMemo(() => summarizeGotCar(orders, 30), [orders]);

  const latestModelNumberTotals = useMemo(
    () => linksLoading || linksError
      ? null
      : buildLatestModelNumberTotals(allocationSnapshot, linkedVehicleIds),
    [allocationSnapshot, linkedVehicleIds, linksLoading, linksError],
  );
  const legacyDxDestination = location.pathname === "/allocation"
    ? getLegacyDxDestination(searchParams)
    : null;

  if (isLoading) {
    return <LoadingSpinner />;
  }

  if (!user) {
    return <Login />;
  }

  return (
    <div className="min-h-screen bg-canvas font-sans text-stone-900 min-[1120px]:pl-60">
      {needRefresh && (
        <div className="bg-stone-950 text-white py-3 px-4 flex items-center justify-between shadow-lg">
          <span className="text-sm font-medium">
            A new version is available!
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => updateServiceWorker(true)}
              className="bg-white text-stone-950 px-4 py-1 rounded-md text-sm font-semibold hover:bg-amber-50 transition-colors"
            >
              Reload
            </button>
            <button
              onClick={() => setNeedRefresh(false)}
              className="text-white px-3 py-1 text-sm hover:bg-white/10 rounded-md transition-colors"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      <Header
        user={user}
        totalOrders={stats.totalActive}
        onLogout={handleLogout}
        currentPath={location.pathname}
      />
      <main className="mx-auto max-w-screen-2xl p-4 sm:p-6 lg:p-8">
        <ZeroManagerWarning
          hasManagers={allUsers.some((u) => u.isManager)}
          isCurrentUserManager={user.isManager}
        />
        {permissionError && (
          <div
            role="alert"
            aria-live="polite"
            className="mb-4 p-4 bg-amber-50 border border-amber-300 rounded-lg flex items-start gap-3"
          >
            <svg
              className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
              />
            </svg>
            <div className="flex-1">
              <p className="text-sm text-amber-800">{permissionError}</p>
            </div>
            <button
              onClick={() => setPermissionError(null)}
              className="text-amber-500 hover:text-amber-700 transition-colors"
              aria-label="Dismiss warning"
            >
              <CloseIcon className="w-5 h-5" />
            </button>
          </div>
        )}
        <Routes>
          <Route
            path="/"
            element={
              user.isManager ? (
                <div>
                  <DashboardStats summary={openOrderSummary} gotCar={gotCarSummary} />
                  <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                    <div>
                      <h2 className="text-2xl font-extrabold tracking-tight text-stone-950 sm:text-3xl">
                        All Orders
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        onClick={() => {
                          setIsCSVUploadVisible((prev) => !prev);
                          if (!isCSVUploadVisible) {
                            setIsOrderFormVisible(false);
                          }
                        }}
                        className={`flex min-h-[44px] items-center gap-2 font-semibold py-2.5 px-4 rounded-lg shadow-sm transition-colors duration-200 ${
                          isCSVUploadVisible
                            ? "bg-stone-700 text-white hover:bg-stone-800"
                            : "border border-stone-300 bg-white text-stone-800 hover:bg-stone-50"
                        }`}
                      >
                        {isCSVUploadVisible ? (
                          <>
                            <CloseIcon className="w-5 h-5" />
                            <span>Cancel</span>
                          </>
                        ) : (
                          <>
                            <UploadIcon className="w-5 h-5" />
                            <span>Import CSV</span>
                          </>
                        )}
                      </button>
                      <button
                        onClick={() => {
                          setIsOrderFormVisible((prev) => !prev);
                          if (!isOrderFormVisible) {
                            setIsCSVUploadVisible(false);
                          }
                        }}
                        className={`flex min-h-[44px] items-center gap-2 text-white font-semibold py-2.5 px-5 rounded-lg shadow-sm transition-colors duration-200 ${
                          isOrderFormVisible
                            ? "bg-stone-700 hover:bg-stone-800"
                            : "bg-stone-950 hover:bg-stone-800"
                        }`}
                      >
                        {isOrderFormVisible ? (
                          <>
                            <CloseIcon className="w-5 h-5" />
                            <span>Cancel</span>
                          </>
                        ) : (
                          <>
                            <PlusIcon className="w-5 h-5" />
                            <span>Add New Order</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  {isCSVUploadVisible && (
                    <div className="mb-8 animate-fade-in-down">
                      <CSVUpload
                        onUpload={handleCSVUpload}
                        currentUser={user}
                        onClose={() => setIsCSVUploadVisible(false)}
                      />
                    </div>
                  )}
                  {isOrderFormVisible && (
                    <div className="mb-8 animate-fade-in-down">
                      <OrderForm
                        onAddOrder={handleAddOrderAndCloseForm}
                        currentUser={user}
                      />
                    </div>
                  )}
                  <OrderList
                    orders={orders}
                    onUpdateStatus={handleUpdateOrderStatus}
                    onUpdateCarLocation={handleUpdateCarLocation}
                    onUpdateOrderDetails={handleUpdateOrderDetails}
                    onDeleteOrder={handleDeleteOrder}
                    currentUser={user}
                    highlightedOrderId={highlightedOrderId}
                    orderMatchSummaries={orderMatchSummaries}
                    allocationVehicles={allocationSnapshot?.vehicles ?? []}
                    linkedVehicleIds={linkedVehicleIds}
                    latestModelNumberTotals={latestModelNumberTotals}
                    allocationSnapshotStatus={allocationSnapshotStatus}
                    allocationClaimsStatus={linksLoading ? "loading" : linksError ? "error" : "ready"}
                  />
                </div>
              ) : (
                <Navigate to="/requests" replace />
              )
            }
          />
          <Route
            path="/allocation"
            element={legacyDxDestination ? (
              <Navigate to={legacyDxDestination} replace />
            ) : (
              <AllocationBoard
                currentUser={user}
                sharedSnapshot={allocationSnapshot}
              />
            )}
          />
          <Route
            path="/dealer-exchange"
            element={
              <ProtectedRoute user={user}>
                <DealerExchange dxFeed={dxFeed} onRefreshDx={refreshDx} />
              </ProtectedRoute>
            }
          />
          <Route
            path="/requests"
            element={
              user.isManager ? (
                <Navigate to="/" replace />
              ) : (
                <div>
                  <div className="text-center mb-8">
                    <h2 className="text-2xl font-bold text-stone-800">
                      Submit a New Vehicle Request
                    </h2>
                    <p className="text-stone-500 mt-1">
                      Fill out the form below to create a new pre-order or
                      dealer exchange request.
                    </p>
                  </div>
                  <div className="flex justify-center mb-8">
                    <div className="w-full max-w-3xl">
                      <OrderForm
                        onAddOrder={handleAddOrder}
                        currentUser={user}
                      />
                    </div>
                  </div>
                  <div className="mt-12">
                    <h2 className="text-2xl font-bold text-stone-800 mb-6">
                      Your Orders
                    </h2>
                    <OrderList
                      orders={orders}
                      onUpdateStatus={handleUpdateOrderStatus}
                      onUpdateCarLocation={handleUpdateCarLocation}
                      onUpdateOrderDetails={handleUpdateOrderDetails}
                      onDeleteOrder={handleDeleteOrder}
                      currentUser={user}
                      highlightedOrderId={highlightedOrderId}
                      orderMatchSummaries={orderMatchSummaries}
                      allocationVehicles={allocationSnapshot?.vehicles ?? []}
                      linkedVehicleIds={linkedVehicleIds}
                    />
                  </div>
                </div>
              )
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute user={user}>
                {/* user is guaranteed to be non-null here due to ProtectedRoute guard */}
                <SettingsPage
                  users={allUsers}
                  currentUser={user!}
                  onUpdateUserRole={handleUpdateUserRole}
                  onUserStatusChange={handleUserStatusChange}
                />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
};

export default App;
