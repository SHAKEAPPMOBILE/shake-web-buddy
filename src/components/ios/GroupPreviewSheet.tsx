import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MapPin, Users, X, CalendarDays } from "lucide-react";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { useTranslation } from "react-i18next";
import { supabase } from "@/integrations/supabase/client";
import { useVenueContext } from "@/contexts/VenueContext";
import { joinCutoffIso } from "@/data/activityTypes";

type Person = { user_id: string; name: string | null; avatar_url: string | null };

/**
 * A peek at a Dinner/Brunch before joining: when, where and who is in. Faces and first names only, nothing here opens a
 * profile (that is for people who are in the plan).
 */
export function GroupPreviewSheet({ activityType, city, title, dateLabel, icon, actionLabel, actionDisabled, onAction, onClose }: {
  activityType: string;
  city: string;
  title: string;
  dateLabel: string | null;
  icon: React.ReactNode;
  actionLabel: string;
  actionDisabled?: boolean;
  onAction: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { getVenueForActivity } = useVenueContext();
  const venue = getVenueForActivity(city, activityType);
  const [people, setPeople] = useState<Person[]>([]);
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    let gone = false;
    void (async () => {
      const { data: joins } = await supabase.from("activity_joins").select("user_id")
        .eq("activity_type", activityType).eq("city", city).gt("expires_at", joinCutoffIso(activityType)).limit(50);
      const ids = Array.from(new Set((joins ?? []).map((j) => j.user_id).filter(Boolean))) as string[];
      if (gone) return;
      setCount(ids.length);
      if (!ids.length) return;
      const { data: profiles } = await supabase.from("profiles").select("user_id, name, avatar_url").in("user_id", ids.slice(0, 8));
      if (!gone) setPeople((profiles ?? []) as Person[]);
    })();
    return () => { gone = true; };
  }, [activityType, city]);

  const openMap = () => {
    if (!venue) return;
    const q = venue.latitude && venue.longitude ? `${venue.latitude},${venue.longitude}` : encodeURIComponent(`${venue.name} ${city}`);
    const url = `https://www.google.com/maps/search/?api=1&query=${q}`;
    if (Capacitor.isNativePlatform()) void Browser.open({ url });
    else window.open(url, "_blank", "noopener,noreferrer");
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex flex-col justify-end">
      <button className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" aria-label={t("common.close", "Close")} onClick={onClose} />
      <div className="relative mx-auto w-full max-w-md rounded-t-[28px] bg-white px-5 pt-5 shadow-2xl animate-in slide-in-from-bottom-4 duration-200"
        style={{ paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)" }}>
        <button onClick={onClose} aria-label={t("common.close", "Close")} className="absolute right-4 top-4 rounded-full p-1.5 text-gray-500 active:bg-gray-100"><X className="h-5 w-5" /></button>
        <div className="flex items-center gap-3 pr-10">
          <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full bg-gray-50 shadow-md">{icon}</div>
          <div className="min-w-0">
            <h2 className="truncate text-xl font-bold text-gray-900">{title}</h2>
            <p className="truncate text-sm text-gray-500">{city}</p>
          </div>
        </div>

        <div className="mt-4 space-y-3 text-[15px] text-gray-900">
          {dateLabel && <p className="flex items-center gap-3"><CalendarDays className="h-5 w-5 shrink-0 text-gray-400" />{dateLabel}</p>}
          {venue ? (
            <button onClick={openMap} className="flex w-full items-start gap-3 text-left active:opacity-70">
              <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-gray-400" />
              <span className="min-w-0">
                <span className="block font-semibold underline decoration-gray-300 underline-offset-2">{venue.name}</span>
                <span className="block text-sm text-gray-500">{venue.address}</span>
              </span>
            </button>
          ) : (
            <p className="flex items-center gap-3 text-gray-500"><MapPin className="h-5 w-5 shrink-0 text-gray-400" />{t("plans.placeInChat", "The group picks the place in the chat")}</p>
          )}
          <p className="flex items-center gap-3">
            <Users className="h-5 w-5 shrink-0 text-gray-400" />
            {count === null ? "…" : count === 0 ? t("plans.beFirst", "No one yet. Be the first!") : t("plans.goingCount", "{{num}} going", { num: count })}
          </p>
        </div>

        {people.length > 0 && (
          <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
            {people.map((p) => (
              <div key={p.user_id} className="flex w-14 shrink-0 flex-col items-center gap-1">
                {p.avatar_url
                  ? <img src={p.avatar_url} alt="" className="h-12 w-12 rounded-full object-cover" />
                  : <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gray-100 text-lg font-bold text-gray-500">{(p.name || "?").charAt(0).toUpperCase()}</div>}
                <span className="w-full truncate text-center text-xs text-gray-500">{(p.name || "").split(" ")[0]}</span>
              </div>
            ))}
          </div>
        )}

        <button
          onClick={() => { onAction(); onClose(); }}
          disabled={actionDisabled}
          className="mt-4 h-12 w-full rounded-full bg-black text-base font-bold text-white active:scale-[0.98] disabled:opacity-60"
        >{actionLabel}</button>
      </div>
    </div>,
    document.body,
  );
}
