// The $0.99/month SHAKE membership. The dates live in the database (get_my_membership); the app only asks where it
// can actually sell the subscription (iPhone for now), and never blocks anyone when something fails.
import { Purchases } from "@revenuecat/purchases-capacitor";
import { Capacitor } from "@capacitor/core";
import { supabase } from "@/integrations/supabase/client";
import { identifyRevenueCatUser, initializeRevenueCat, isNativePlatform, isRevenueCatReady } from "@/lib/revenuecat";

export const MEMBER_PRODUCT_ID = "shake_member_monthly";
export const MEMBERSHIP_EVENT = "shake:membership";

export const membershipBillingHere = () => isNativePlatform() && Capacitor.getPlatform() === "ios";

export interface Membership { freeUntil: string; member: boolean; due: boolean }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface MembershipProduct { priceString: string; raw: any }

const withTimeout = <T,>(p: PromiseLike<T>, ms: number): Promise<T | null> =>
  Promise.race([Promise.resolve(p), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

let cached: { userId: string; at: number; value: Membership } | null = null;

export async function getMembership(fresh = false): Promise<Membership | null> {
  const { data } = await supabase.auth.getSession();
  const userId = data.session?.user?.id;
  if (!userId) return null;
  if (!fresh && cached?.userId === userId && Date.now() - cached.at < 5 * 60_000) return cached.value;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res: any = await withTimeout((supabase as any).rpc("get_my_membership"), 4000);
  const row = res?.data?.[0];
  if (!row) return null;
  const value = { freeUntil: row.free_until as string, member: !!row.member, due: !!row.due };
  cached = { userId, at: Date.now(), value };
  return value;
}

async function ready(): Promise<boolean> {
  if (!isRevenueCatReady()) await initializeRevenueCat();
  return isRevenueCatReady();
}

/** Null when the App Store does not return the subscription (not created or not approved yet). */
export async function loadMembershipProduct(): Promise<MembershipProduct | null> {
  if (!membershipBillingHere() || !(await ready())) return null;
  try {
    const res = await withTimeout(Purchases.getProducts({ productIdentifiers: [MEMBER_PRODUCT_ID] }), 6000);
    const p = res?.products?.find((x) => x.identifier === MEMBER_PRODUCT_ID);
    return p ? { priceString: p.priceString, raw: p } : null;
  } catch { return null; }
}

/** The App Store's own answer, for the minutes between paying and the webhook reaching us. */
async function storeSaysMember(userId: string): Promise<boolean> {
  try {
    if (!(await ready())) return false;
    await identifyRevenueCatUser(userId);
    const { customerInfo } = await Purchases.getCustomerInfo();
    return !!customerInfo.activeSubscriptions?.includes(MEMBER_PRODUCT_ID);
  } catch { return false; }
}

/**
 * Call before joining or making a plan. False means the membership sheet was opened instead.
 * Fails open: no billing here, no answer from the server, no product in the store → the person carries on.
 */
export async function membershipAllows(): Promise<boolean> {
  if (!membershipBillingHere()) return true;
  try {
    const m = await getMembership();
    if (!m?.due) return true;
    const { data } = await supabase.auth.getSession();
    if (data.session?.user?.id && (await storeSaysMember(data.session.user.id))) return true;
    const product = await loadMembershipProduct();
    if (!product) return true;
    openMembershipSheet();
    return false;
  } catch { return true; }
}

export const openMembershipSheet = () => window.dispatchEvent(new CustomEvent(MEMBERSHIP_EVENT));

export async function purchaseMembership(product: MembershipProduct, userId: string): Promise<{ ok: boolean; cancelled?: boolean }> {
  try {
    await identifyRevenueCatUser(userId); // the webhook matches the payment to this account
    const { customerInfo } = await Purchases.purchaseStoreProduct({ product: product.raw });
    const ok = !!customerInfo.activeSubscriptions?.includes(MEMBER_PRODUCT_ID);
    if (ok) cached = null;
    return { ok };
  } catch (e) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const err = e as any;
    return { ok: false, cancelled: !!err?.userCancelled || String(err?.readableErrorCode ?? err?.code ?? "").toLowerCase().includes("cancel") };
  }
}

export async function restoreMembership(userId: string): Promise<boolean> {
  try {
    if (!(await ready())) return false;
    await identifyRevenueCatUser(userId);
    await Purchases.restorePurchases();
    cached = null;
    return await storeSaysMember(userId);
  } catch { return false; }
}
