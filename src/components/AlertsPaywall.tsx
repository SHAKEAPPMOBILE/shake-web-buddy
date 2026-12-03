import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Browser } from "@capacitor/browser";
import { AlarmClock, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/app-toast";
import { loadAlertsProduct, purchaseAlerts, restoreAlerts, type AlertsProduct, getAlertsSubscriptionInfo, type AlertsSubInfo } from "@/lib/alertsSubscription";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the subscription is active (bought or restored). */
  onSubscribed: () => void;
  /** Used only to render the paywall for the App Store review screenshot. */
  previewProduct?: AlertsProduct;
  /** "subscribed": the person already has SHAKE Alerts; the sheet confirms it and lists what they get (no purchase). */
  mode?: "subscribe" | "subscribed";
  /** In "subscribed" mode: the change being confirmed — true = turning the alerts on, false = turning them off. */
  turningOn?: boolean;
  /** In "subscribed" mode: the person confirmed the change. */
  onConfirm?: () => void | Promise<void>;
  /** In "subscribed" mode: the confirm button is working. */
  confirming?: boolean;
}

/** SHAKE Alerts paywall: what you get, the price, the free month, and Apple's required subscription terms. */
export function AlertsPaywall({ open, onOpenChange, onSubscribed, previewProduct, mode = "subscribe", turningOn = true, onConfirm, confirming = false }: Props) {
  const subscribed = mode === "subscribed";
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [product, setProduct] = useState<AlertsProduct | null>(previewProduct ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0); // bumped by "Try again"
  // Already subscribed: show the free month / renewal date and the price, since no Apple sheet appears in this case.
  const [subInfo, setSubInfo] = useState<AlertsSubInfo | null>(null);
  const [subPrice, setSubPrice] = useState("");
  useEffect(() => {
    if (!open || !subscribed) return;
    let alive = true;
    getAlertsSubscriptionInfo().then((i) => { if (alive) setSubInfo(i); });
    loadAlertsProduct().then((r) => { if (alive && "product" in r) setSubPrice(r.product.priceString); });
    return () => { alive = false; };
  }, [open, subscribed]);
  const subDate = subInfo?.expires ? new Date(subInfo.expires).toLocaleDateString(i18n.language, { day: "numeric", month: "short", year: "numeric" }) : "";

  useEffect(() => {
    if (!open || previewProduct || subscribed) return;
    let alive = true;
    setLoading(true); setProblem(null); setProduct(null);
    loadAlertsProduct().then((r) => {
      if (!alive) return;
      setLoading(false);
      if ("product" in r) setProduct(r.product);
      else setProblem(r.reason === "error" ? `${r.reason}: ${r.detail ?? ""}` : r.reason);
    });
    return () => { alive = false; };
  }, [open, attempt]);

  const start = async () => {
    if (!product || !user?.id || busy) return;
    setBusy(true);
    const r = await purchaseAlerts(product, user.id);
    setBusy(false);
    if (r.ok) { toast.success(t("alertsPaywall.thanks", "You're subscribed. Alerts are on.")); onOpenChange(false); onSubscribed(); }
    else if (!(r as { cancelled: boolean }).cancelled) { toast.error(t("alertsPaywall.failed", "The purchase did not go through. You have not been charged.")); setProblem(`purchase: ${(r as { detail?: string }).detail ?? ""}`); }
  };

  const restore = async () => {
    if (!user?.id || busy) return;
    setBusy(true);
    const ok = await restoreAlerts(user.id);
    setBusy(false);
    if (ok) { toast.success(t("alertsPaywall.restored", "Subscription restored.")); onOpenChange(false); onSubscribed(); }
    else toast.info(t("alertsPaywall.nothingToRestore", "No active subscription found to restore."));
  };

  const open_ = (path: string) => void Browser.open({ url: `https://www.shakeapp.today${path}` });
  const price = product?.priceString ?? "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <div className="relative mx-auto mb-1 flex h-16 w-16 items-center justify-center rounded-[18px]" style={{ background: "#8B5CF6" }}>
            <AlarmClock className="h-9 w-9 text-white" />
            {/* Turning the alerts off: a red cross over the clock */}
            {subscribed && !turningOn && (
              <svg className="absolute h-14 w-14" viewBox="0 0 56 56" aria-hidden="true">
                <line x1="11" y1="11" x2="45" y2="45" stroke="white" strokeWidth="9" strokeLinecap="round" />
                <line x1="11" y1="11" x2="45" y2="45" stroke="#ef4444" strokeWidth="5" strokeLinecap="round" />
              </svg>
            )}
          </div>
          <DialogTitle className="text-center text-2xl text-gray-900">
            {!subscribed
              ? t("alertsPaywall.title", "SHAKE Alerts")
              : turningOn
                ? t("alertsPaywall.confirmOnTitle", "Turn on SHAKE Alerts")
                : t("alertsPaywall.confirmOffTitle", "Turn off SHAKE Alerts?")}
          </DialogTitle>
          {subscribed && subDate && (
            <p className="rounded-xl bg-gray-100 px-3 py-2 text-center text-sm font-medium text-gray-900">
              {subInfo?.trial && subPrice
                ? t("alertsPaywall.trialEnds", "Your free month ends {{date}}, then {{price}} a month.", { date: subDate, price: subPrice })
                : subInfo?.willRenew && subPrice
                  ? t("alertsPaywall.renews", "Renews {{date}} at {{price}} a month.", { date: subDate, price: subPrice })
                  : t("alertsPaywall.endsOn", "Your subscription ends {{date}}.", { date: subDate })}
            </p>
          )}
          {subscribed && (
            <p className="text-center text-sm text-gray-600">
              {turningOn
                ? t("alertsPaywall.confirmOnSub", "You're subscribed. Confirm to start getting alerts.")
                : t("alertsPaywall.confirmOffSub", "You'll stop getting alerts. You stay subscribed until you cancel it in your Apple ID settings.")}
            </p>
          )}
        </DialogHeader>

        {/* What an alert looks like */}
        <div className="rounded-2xl bg-gray-100 p-3">
          <p className="mb-2 text-center text-[11px] font-medium uppercase tracking-wide text-gray-500">{t("alertsPaywall.example", "What an alert looks like")}</p>
          <div className="flex items-start gap-2.5 rounded-2xl bg-white/95 p-3 shadow-sm">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ background: "#8B5CF6" }}><AlarmClock className="h-5 w-5 text-white" /></div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-xs font-semibold text-gray-900">SHAKE</p>
                <p className="text-[11px] text-gray-400">{t("alertsPaywall.now", "now")}</p>
              </div>
              <p className="text-sm font-semibold leading-snug text-gray-900">{t("alertsPaywall.mockTitle", "🔥 Trending in your city")}</p>
              <p className="text-sm leading-snug text-gray-600">{t("alertsPaywall.mockBody", "Jazz & Soul night · tonight 9 PM. Matches your interests.")}</p>
            </div>
          </div>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold text-gray-900">{!subscribed ? t("alertsPaywall.whatYouGet", "What you get with SHAKE Alerts") : turningOn ? t("alertsPaywall.included", "What you get") : t("alertsPaywall.youllStop", "What you'll stop getting")}</p>
          <ul className="space-y-2 text-sm text-gray-700">
            <li>🔔 {t("alertsPaywall.b1", "A push when something trending that matches your interests is on in your city")}</li>
            <li>✉️ {t("alertsPaywall.b2", "A weekly email of events picked for you")}</li>
            <li>🌍 {t("alertsPaywall.b4", "Events found on Luma, Meetup, Eventbrite and Ticketmaster, matched to what you're into")}</li>
            <li>🪩 {t("alertsPaywall.b3", "Never miss what's worth going to")}</li>
          </ul>
        </div>

        {subscribed ? (
          <div className="space-y-2">
            <button type="button" onClick={() => void onConfirm?.()} disabled={confirming} className="w-full py-3.5 rounded-full bg-gray-900 text-white font-semibold active:scale-[0.99] transition-transform disabled:opacity-60">
              {confirming ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : t("alertsPaywall.confirm", "Confirm")}
            </button>
            <button type="button" onClick={() => onOpenChange(false)} disabled={confirming} className="w-full py-2.5 rounded-full border border-gray-200 text-sm font-medium text-gray-700">
              {t("planMenu.cancel", "Cancel")}
            </button>
            <button type="button" onClick={() => void Browser.open({ url: "https://apps.apple.com/account/subscriptions" })} className="w-full text-center text-xs text-gray-500 underline">
              {t("alertsPaywall.manage", "Manage subscription")}
            </button>
          </div>
        ) : null}

        {subscribed ? null : loading ? (
          <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-gray-400" /></div>
        ) : product ? (
          <div className="space-y-3">
            <div className="rounded-2xl bg-gray-50 border border-gray-200 p-4 text-center">
              {product.freeMonth && <p className="text-base font-bold text-gray-900">{t("alertsPaywall.firstMonthFree", "First month free")}</p>}
              <p className="text-sm text-gray-600">
                {product.freeMonth
                  ? t("alertsPaywall.thenPrice", "then {{price}} per month", { price })
                  : t("alertsPaywall.pricePerMonth", "{{price}} per month", { price })}
              </p>
            </div>
            <button type="button" onClick={start} disabled={busy} className="w-full py-3.5 rounded-full text-white font-semibold transition-transform active:scale-[0.99] animate-gradient-shift disabled:opacity-60">
              {busy ? <Loader2 className="w-5 h-5 animate-spin mx-auto" /> : product.freeMonth ? t("alertsPaywall.start", "Start your free month") : t("alertsPaywall.subscribe", "Subscribe")}
            </button>
          </div>
        ) : (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">
            <p>{t("alertsPaywall.unavailable", "The subscription isn't available right now. Please try again in a little while.")}</p>
            {problem && <p className="mt-2 text-[11px] text-amber-700/70 break-words">{problem}</p>}
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="mt-3 w-full rounded-full border border-amber-300 bg-white py-2.5 text-sm font-semibold text-amber-900 active:scale-[0.99]">
              {t("alertsPaywall.retry", "Try again")}
            </button>
          </div>
        )}

        {!subscribed && <p className="text-[11px] leading-snug text-gray-500">
          {t("alertsPaywall.terms", "SHAKE Alerts is an auto-renewing monthly subscription. {{trial}}Payment is charged to your Apple ID account at confirmation of purchase and renews automatically each month at {{price}} unless you cancel at least 24 hours before the end of the current period. Manage or cancel any time in your Apple ID account settings (Settings > your name > Subscriptions).", { trial: product?.freeMonth ? t("alertsPaywall.trialSentence", "Your first month is free; you will be charged only if you do not cancel before it ends. ") : "", price: price || "—" })}
        </p>}
        <div className="flex items-center justify-center gap-4 text-xs text-gray-600">
          {!subscribed && <button type="button" onClick={restore} disabled={busy} className="underline">{t("alertsPaywall.restore", "Restore purchases")}</button>}
          <button type="button" onClick={() => open_("/terms-of-service")} className="underline">{t("alertsPaywall.termsLink", "Terms of Use")}</button>
          <button type="button" onClick={() => open_("/privacy-policy")} className="underline">{t("alertsPaywall.privacyLink", "Privacy Policy")}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
