import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEventAlerts } from "@/hooks/useEventAlerts";
import { AlertsPaywall } from "@/components/AlertsPaywall";
import { alertsBillingHere, loadAlertsProduct } from "@/lib/alertsSubscription";
import { toast } from "@/lib/app-toast";

function Switch({ on, onClick, disabled }: { on: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onClick}
      disabled={disabled}
      className={cn("relative w-11 h-6 rounded-full transition-colors shrink-0 disabled:opacity-50", on ? "bg-emerald-500" : "bg-gray-300")}
    >
      <span className={cn("absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform", on && "translate-x-5")} />
    </button>
  );
}

/** Profile > Event alerts: a push for trending events they'll like, and a weekly email. */
export function EventAlerts() {
  const { t } = useTranslation();
  const { prefs, loading, saving, save, canSetCity, needsPurchase, subscribed, refreshSubscription } = useEventAlerts();
  const [paywall, setPaywall] = useState(false);
  const [subscribedSheet, setSubscribedSheet] = useState(false);
  const [pushBlocked, setPushBlocked] = useState(false);
  // The price shown on the Subscribe card comes from Apple (so it is always the real, current one); until it loads, a price-free line.
  const [livePrice, setLivePrice] = useState<string | null>(null);
  useEffect(() => {
    if (!alertsBillingHere()) return;
    let alive = true;
    loadAlertsProduct().then((r) => { if (alive && "product" in r) setLivePrice(r.product.priceString); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    PushNotifications.checkPermissions().then((r) => setPushBlocked(r.receive === "denied")).catch(() => {});
  }, [prefs?.enabled]);

  if (loading || !prefs) return <div className="flex justify-center py-3"><Loader2 className="w-4 h-4 animate-spin text-gray-400" /></div>;

  const change = async (c: Parameters<typeof save>[0]) => {
    if (!canSetCity) { toast.error(t("alerts.needCity", "Pick your city first")); return false; }
    const ok = await save(c);
    if (!ok) toast.error(t("alerts.saveFailed", "Could not save. Try again."));
    return ok;
  };

  // Not subscribed and turning on: the paywall. Already subscribed (iPhone): a sheet asks to confirm turning the alerts on or off
  // (nothing changes until Confirm). Where there is no billing, the switch just works.
  const toggle = async () => {
    if (!prefs.enabled && needsPurchase) { setPaywall(true); return; }
    if (subscribed && Capacitor.getPlatform() === "ios") { setSubscribedSheet(true); return; }
    await change({ enabled: !prefs.enabled });
  };
  const confirmToggle = async () => {
    const ok = await change({ enabled: !prefs.enabled });
    if (ok) setSubscribedSheet(false);
  };

  return (
    <div className="space-y-4">
      <p className="text-xs text-gray-500">
        {t("alerts.intro", "Get real-time alerts when new events matching your preferences arrive. No need to waste time searching for what's happening in your city.")}
      </p>
      {/* The subscription is easy to find: a button, not only a switch. */}
      {needsPurchase && (
        <button
          type="button"
          onClick={() => setPaywall(true)}
          className="w-full rounded-2xl bg-gray-900 px-4 py-3.5 text-left text-white transition-transform active:scale-[0.99]"
        >
          <p className="text-base font-semibold">{t("alerts.subscribeCard", "Subscribe to SHAKE Alerts")}</p>
          <p className="mt-0.5 text-xs text-white/70">{livePrice ? t("alerts.priceHintLive", "First month free, then {{price}} a month", { price: livePrice }) : t("alerts.priceHint", "First month free, then billed monthly")}</p>
        </button>
      )}
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-gray-900">{t("alerts.enable", "Event alerts")}</p>
          {!needsPurchase && (
            <p className={prefs.enabled ? "text-xs text-emerald-600 font-medium" : "text-xs text-gray-500 font-medium"}>
              {!prefs.enabled
                ? t("alerts.off", "Off")
                : subscribed && Capacitor.getPlatform() === "ios" ? t("alerts.subscribed", "Subscribed") : t("alerts.free", "Free for now")}
            </p>
          )}
        </div>
        <Switch on={prefs.enabled} disabled={saving} onClick={toggle} />
      </div>
      <AlertsPaywall mode="subscribed" turningOn={!prefs.enabled} confirming={saving} onConfirm={confirmToggle} open={subscribedSheet} onOpenChange={setSubscribedSheet} onSubscribed={() => {}} />
      <AlertsPaywall open={paywall} onOpenChange={setPaywall} onSubscribed={() => { void refreshSubscription(); void change({ enabled: true }); }} />
      {pushBlocked && prefs.enabled && <p className="text-xs text-amber-600">{t("alerts.pushBlocked", "Turn on notifications for SHAKE in your phone's Settings to get the push alerts.")}</p>}
    </div>
  );
}
