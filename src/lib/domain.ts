const DAY_MS = 24 * 60 * 60 * 1000;

export type OrderState =
  | "pending"
  | "cancelled"
  | "paid"
  | "provisioning"
  | "provisioned"
  | "provisioning_failed"
  | "refunded";

const ORDER_TRANSITIONS: Record<OrderState, readonly OrderState[]> = {
  pending: ["cancelled", "paid"],
  cancelled: [],
  paid: ["provisioning", "provisioning_failed"],
  provisioning: ["provisioned", "provisioning_failed"],
  provisioned: ["refunded"],
  provisioning_failed: ["provisioning"],
  refunded: [],
};

export function addExactDays(start: Date, days: number): Date {
  if (!Number.isInteger(days) || days <= 0) {
    throw new RangeError("Duration must be a positive whole number of days");
  }
  return new Date(start.getTime() + days * DAY_MS);
}

export function renewalWindow(currentExpiry: Date | null, now: Date, durationDays: number) {
  const startsAt = currentExpiry && currentExpiry.getTime() > now.getTime() ? currentExpiry : now;
  return { startsAt: new Date(startsAt), expiresAt: addExactDays(startsAt, durationDays) };
}

export function isEntitlementExpired(expiresAt: Date, now = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

export function shouldRevokeEntitlement(
  status: "provisioning" | "active" | "expired" | "support_required" | "revoked",
  expiresAt: Date,
  now = new Date(),
): boolean {
  return status === "expired" && isEntitlementExpired(expiresAt, now);
}

export function canTransitionOrder(from: OrderState, to: OrderState): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

export function transitionOrder(from: OrderState, to: OrderState): OrderState {
  if (!canTransitionOrder(from, to)) {
    throw new Error(`Invalid order transition: ${from} -> ${to}`);
  }
  return to;
}
