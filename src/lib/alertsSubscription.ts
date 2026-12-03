import { Purchases } from "@revenuecat/purchases-capacitor";
import { Capacitor } from "@capacitor/core";
import { identifyRevenueCatUser, initializeRevenueCat, isNativePlatform, isRevenueCatReady } from "@/lib/revenuecat";

/** SHAKE Alerts: monthly subscription, first month free (App Store introductory offer). */
export const ALERTS_PRODUCT_ID = "shake_alerts_monthly";

/** Where billing exists: iPhone only for now. Android and web have none yet, so alerts stay free there. */
export const alertsBillingHere = () => isNativePlatform() && Capacitor.getPlatform() === "ios";

export const alertsPlatform = (): "ios" | "android" | "web" => {
  const p = Capacitor.getPlatform();
  return p === "ios" || p === "android" ? p : "web";
};

export interface AlertsProduct {
  priceString: string;
  /** True when this person is eligible for the free month (it is a first-time subscriber offer). */
  freeMonth: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  raw: any;
}
export type LoadResult = { ok: true; product: AlertsProduct } | { ok: false; reason: "not_ios" | "not_ready" | "no_product" | "error"; detail?: string };

async function ensureReady(): Promise<boolean> {
  if (!isRevenueCatReady()) await initializeRevenueCat();
  return isRevenueCatReady();
}

/** Fetches the subscription from the App Store. If it comes back empty, the reason says why (see the paywall). */
export async function loadAlertsProduct(): Promise<LoadResult> {
  if (!alertsBillingHere()) return { ok: false, reason: "not_ios" };
  try {
    if (!(await ensureReady())) return { ok: false, reason: "not_ready" };
    const { products } = await Purchases.getProducts({ productIdentifiers: [ALERTS_PRODUCT_ID] });
    const p = products?.find((x) => x.identifier === ALERTS_PRODUCT_ID) ?? products?.[0];
    if (!p) return { ok: false, reason: "no_product" };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const intro = (p as any).introPrice;
    return { ok: true, product: { priceString: p.priceString, freeMonth: !!intro && Number(intro.price) === 0, raw: p } };
  } catch (e) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const err = e as any;
    return { ok: false, reason: "error", detail: [err?.readableErrorCode, err?.code, err?.message].filter(Boolean).join(" · ").slice(0, 160) };
  }
}

/** Is there an active alerts subscription on this Apple ID / account? */
export async function hasAlertsSubscription(): Promise<boolean> {
  if (!alertsBillingHere() || !isRevenueCatReady()) return false;
  try {
    const { customerInfo } = await Purchases.getCustomerInfo();
    return customerInfo.activeSubscriptions?.includes(ALERTS_PRODUCT_ID) || !!customerInfo.entitlements?.active?.["Alerts"];
  } catch { return false; }
}

export interface AlertsSubInfo { trial: boolean; expires: string | null; willRenew: boolean }

/** Details of the active alerts subscription (free month or paid, when it ends or renews). Null when there is none. */
export async function getAlertsSubscriptionInfo(): Promise<AlertsSubInfo | null> {
  if (!alertsBillingHere() || !isRevenueCatReady()) return null;
  try {
    const { customerInfo } = await Purchases.getCustomerInfo();
    const e = customerInfo.entitlements?.active?.["Alerts"];
    if (!e) return null;
    return { trial: String(e.periodType).toUpperCase() === "TRIAL", expires: e.expirationDate ?? null, willRenew: !!e.willRenew };
  } catch { return null; }
}

export type PurchaseResult = { ok: true } | { ok: false; cancelled: boolean; detail?: string };

/** Starts the subscription (the App Store sheet shows the free month and the price). */
export async function purchaseAlerts(product: AlertsProduct, userId: string): Promise<PurchaseResult> {
  try {
    await identifyRevenueCatUser(userId); // so the purchase is attributed to this account (the webhook needs it)
    const { customerInfo } = await Purchases.purchaseStoreProduct({ product: product.raw });
    const active = customerInfo.activeSubscriptions?.includes(ALERTS_PRODUCT_ID) || !!customerInfo.entitlements?.active?.["Alerts"];
    return active ? { ok: true } : { ok: false, cancelled: false, detail: "purchase finished but not active" };
  } catch (e) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const err = e as any;
    const cancelled = !!err?.userCancelled || String(err?.readableErrorCode ?? err?.code ?? "").toLowerCase().includes("cancel");
    return { ok: false, cancelled, detail: [err?.readableErrorCode, err?.code, err?.message].filter(Boolean).join(" · ").slice(0, 160) };
  }
}

export async function restoreAlerts(userId: string): Promise<boolean> {
  try {
    if (!(await ensureReady())) return false;
    await identifyRevenueCatUser(userId);
    await Purchases.restorePurchases();
    return await hasAlertsSubscription();
  } catch { return false; }
}
