import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useCity } from "@/contexts/CityContext";
import { SHAKE_CITIES } from "@/data/cities";
import { alertsBillingHere, alertsPlatform, hasAlertsSubscription } from "@/lib/alertsSubscription";

export interface AlertPrefs {
  enabled: boolean;
  push: boolean;
  email: boolean;
  city: string | null;
}

// alert_prefs and the send-event-alerts function come from migrations 20261108150000 and 20261108160000.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const table = () => (supabase as any).from("alert_prefs");

/** The person's event-alert settings: a push for trending events they'll like, and a weekly email. Free for now. */
export function useEventAlerts() {
  const { user } = useAuth();
  const { selectedCity } = useCity();
  const [prefs, setPrefs] = useState<AlertPrefs | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Subscribed to SHAKE Alerts? (Billing exists on iPhone only for now; elsewhere alerts are free.) null = still checking.
  const [subscribed, setSubscribed] = useState<boolean | null>(alertsBillingHere() ? null : true);

  const refreshSubscription = useCallback(async () => {
    if (!alertsBillingHere() || !user?.id) { setSubscribed(true); return; }
    if (await hasAlertsSubscription()) { setSubscribed(true); return; }
    const { data } = await (supabase as any).from("alert_subscriptions").select("active, expires_at").eq("user_id", user.id).maybeSingle(); // eslint-disable-line @typescript-eslint/no-explicit-any
    setSubscribed(!!data?.active && !!data?.expires_at && new Date(data.expires_at) > new Date());
  }, [user?.id]);
  useEffect(() => { void refreshSubscription(); }, [refreshSubscription]);

  useEffect(() => {
    if (!user?.id) { setLoading(false); return; }
    let alive = true;
    table().select("enabled, push, email, city").eq("user_id", user.id).maybeSingle().then(({ data }: { data: AlertPrefs | null }) => {
      if (!alive) return;
      setPrefs(data ?? { enabled: false, push: true, email: true, city: null });
      setLoading(false);
    });
    return () => { alive = false; };
  }, [user?.id]);

  const where = useCallback(() => {
    const known = SHAKE_CITIES.find((c) => c.name === selectedCity);
    return known
      ? { city: known.name, lat: known.lat, lng: known.lng, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }
      : null;
  }, [selectedCity]);

  /** Saves any change; the city (and where it is) always follows the city the person has selected. */
  const save = useCallback(async (change: Partial<Pick<AlertPrefs, "enabled" | "push" | "email">>) => {
    if (!user?.id) return false;
    const next = { ...(prefs ?? { enabled: false, push: true, email: true, city: null }), ...change };
    const w = where();
    setSaving(true);
    const { error } = await table().upsert(
      { user_id: user.id, enabled: next.enabled, push: next.push, email: next.email, platform: alertsPlatform(), ...(w ?? {}), updated_at: new Date().toISOString() },
      { onConflict: "user_id" },
    );
    setSaving(false);
    if (error) return false;
    setPrefs({ ...next, city: w?.city ?? next.city });
    return true;
  }, [user?.id, prefs, where]);

  // Moved to another city while alerts are on: keep the alerts in the city they are in now.
  useEffect(() => {
    if (prefs?.enabled && selectedCity && prefs.city && prefs.city !== selectedCity && where()) void save({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCity, prefs?.enabled]);

  return { prefs, loading, saving, save, canSetCity: !!where(), subscribed, needsPurchase: alertsBillingHere() && subscribed === false, refreshSubscription };
}
