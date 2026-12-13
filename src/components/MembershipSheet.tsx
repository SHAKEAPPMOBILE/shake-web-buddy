import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Browser } from "@capacitor/browser";
import { Check, Heart, Loader2, LockOpen } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/app-toast";
import {
  MEMBERSHIP_EVENT, getMembership, loadMembershipProduct, purchaseMembership, restoreMembership,
  type Membership, type MembershipProduct,
} from "@/lib/membership";

const RAINBOW = "conic-gradient(from 210deg, #f97316, #eab308, #22c55e, #3b82f6, #8b5cf6, #ec4899, #f43f5e, #f97316)";

/** The gentle ask: what it costs, why, what stays free, and a plain "Not now". */
export function MembershipCard({ membership, price, busy, onSubscribe, onClose, onRestore }: {
  membership: Membership | null; price: string; busy: boolean;
  onSubscribe: () => void; onClose: () => void; onRestore: () => void;
}) {
  const { t, i18n } = useTranslation();
  const due = !membership || membership.due;
  const date = membership ? new Date(membership.freeUntil).toLocaleDateString(i18n.language, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "";
  const link = (path: string) => void Browser.open({ url: `https://www.shakeapp.today${path}` });
  return (
    <div className="w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-t-[28px] bg-white px-6 pt-7 text-center shadow-2xl sm:rounded-[28px]" style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)" }}>
      <div className="relative mx-auto mb-4 h-20 w-20">
        <div aria-hidden="true" className="absolute -inset-2 rounded-full opacity-35 blur-md" style={{ background: RAINBOW }} />
        <div className="relative flex h-20 w-20 items-center justify-center rounded-full" style={{ background: RAINBOW }}>
          <Heart className="h-9 w-9 fill-white text-white" />
        </div>
      </div>
      <h2 className="text-xl font-bold text-gray-900">
        {due ? t("membership.titleDue", "Your free time was on us") : t("membership.titleFree", "Free until {{date}}", { date })}
      </h2>
      <p className="mx-auto mt-2 max-w-xs text-sm leading-relaxed text-gray-600">
        {due
          ? t("membership.body", "SHAKE is {{price}} a month. It pays for the servers that keep your plans and chats running.", { price })
          : t("membership.bodyFree", "After that SHAKE is {{price}} a month. It pays for the servers that keep your plans and chats running.", { price })}
      </p>
      <ul className="mx-auto mt-4 max-w-xs space-y-2 text-left text-sm text-gray-900">
        <li className="flex items-center gap-2.5"><Check className="h-4 w-4 shrink-0 text-green-500" />{t("membership.join", "Join Dinners, Brunches and plans")}</li>
        <li className="flex items-center gap-2.5"><Check className="h-4 w-4 shrink-0 text-green-500" />{t("membership.create", "Make your own plans")}</li>
        <li className="flex items-center gap-2.5 text-gray-500"><LockOpen className="h-4 w-4 shrink-0" />{t("membership.free", "Browsing and your chats stay free")}</li>
      </ul>
      {membership?.member ? (
        <p className="mt-5 rounded-full bg-green-50 py-3.5 text-sm font-semibold text-green-700">{t("membership.rowActive", "Active. Thank you.")}</p>
      ) : (
        <button type="button" onClick={onSubscribe} disabled={busy} className="mt-5 w-full rounded-full bg-gray-900 py-3.5 font-semibold text-white transition-transform active:scale-[0.99] disabled:opacity-60">
          {busy ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : t("membership.cta", "Keep SHAKE for {{price}}/month", { price })}
        </button>
      )}
      <button type="button" onClick={onClose} className="w-full py-3 text-sm font-medium text-gray-500">{t("membership.notNow", "Not now")}</button>
      <p className="text-[11px] leading-snug text-gray-400">
        {t("membership.terms", "Auto-renewing monthly subscription. Payment is charged to your Apple ID and renews each month at {{price}} unless you cancel at least 24 hours before the period ends. Manage it in your Apple ID settings.", { price })}
      </p>
      <div className="mt-2 flex items-center justify-center gap-4 text-xs text-gray-500">
        <button type="button" onClick={onRestore} disabled={busy} className="underline">{t("membership.restore", "Restore")}</button>
        <button type="button" onClick={() => link("/terms-of-service")} className="underline">{t("membership.termsLink", "Terms of Use")}</button>
        <button type="button" onClick={() => link("/privacy-policy")} className="underline">{t("membership.privacyLink", "Privacy Policy")}</button>
      </div>
    </div>
  );
}

/** Mounted once. Opens when openMembershipSheet() is called (see lib/membership). */
export function MembershipSheet() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [membership, setMembership] = useState<Membership | null>(null);
  const [product, setProduct] = useState<MembershipProduct | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const show = () => {
      void Promise.all([getMembership(true), loadMembershipProduct()]).then(([m, p]) => {
        if (!p) return; // nothing to sell: say nothing
        setMembership(m); setProduct(p); setOpen(true);
      });
    };
    window.addEventListener(MEMBERSHIP_EVENT, show);
    return () => window.removeEventListener(MEMBERSHIP_EVENT, show);
  }, []);

  if (!open || !product || !user?.id) return null;
  const close = () => setOpen(false);
  const thanks = () => { toast.success(t("membership.thanks", "Thank you. You're a member.")); close(); };

  const subscribe = async () => {
    setBusy(true);
    const r = await purchaseMembership(product, user.id);
    setBusy(false);
    if (r.ok) thanks();
    else if (!r.cancelled) toast.error(t("membership.failed", "The purchase did not go through. You have not been charged."));
  };
  const restore = async () => {
    setBusy(true);
    const ok = await restoreMembership(user.id);
    setBusy(false);
    if (ok) thanks();
    else toast.info(t("membership.nothing", "No active membership found."));
  };

  return createPortal(
    // above the plan preview sheet (z-120), which can be what was tapped; pointer-events-auto because an open dialog disables them on body
    <div className="pointer-events-auto fixed inset-0 z-[200] flex items-end justify-center bg-black/45 sm:items-center" onClick={close} role="dialog" aria-modal="true">
      <div className="flex w-full justify-center" onClick={(e) => e.stopPropagation()}>
        <MembershipCard membership={membership} price={product.priceString} busy={busy} onSubscribe={() => void subscribe()} onClose={close} onRestore={() => void restore()} />
      </div>
    </div>,
    document.body,
  );
}
