import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { format } from "date-fns";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { Share } from "@capacitor/share";
import { ArrowUpRight, CalendarDays, Loader2, MapPin, MessageCircle, Share2, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/app-toast";
import { webEventUids, pickWebEventPlan } from "@/lib/webEvents";
import { ShareEventSheet } from "@/components/ShareEventSheet";
import type { SharePlan } from "@/lib/planShare";
import type { DiscoveredEvent } from "@/hooks/useDiscoverEvents";
import { membershipAllows } from "@/lib/membership";

const openExternal = (url: string) => {
  if (Capacitor.isNativePlatform()) void Browser.open({ url });
  else window.open(url, "_blank", "noopener");
};

/**
 * An event ONE found on the web, opened as a SHAKE card instead of sending the person to the organizer's site:
 * the picture and details, JOIN (the shared SHAKE plan, same as in Discover), send it to a friend, and the organizer's own
 * page only as a small extra for tickets.
 */
export function AgentEventSheet({ eventId, onClose, onCloseAgent }: { eventId: string; onClose: () => void; onCloseAgent: () => void }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [joining, setJoining] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const { data: event, isLoading } = useQuery({
    queryKey: ["agent-event", eventId],
    staleTime: 60 * 1000,
    queryFn: async (): Promise<DiscoveredEvent | null> => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any).from("discovered_events").select("*").eq("id", eventId).maybeSingle();
      return (data as DiscoveredEvent | null) ?? null;
    },
  });

  // The shared SHAKE plan for this event, if somebody already joined (that is what gets shared and opened in the app).
  const joinKey = ["web-event-joined", user?.id, event?.url, event?.starts_at];
  const { data: joinInfo } = useQuery({
    queryKey: joinKey,
    enabled: !!user?.id && !!event,
    staleTime: 60 * 1000,
    queryFn: async (): Promise<{ plan: (SharePlan & { id: string }) | null; joined: boolean }> => {
      const keys = await webEventUids(event!.url, event!.starts_at);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: found } = await (supabase as any).from("user_activities").select("*").in("external_uid", [keys.current, keys.legacy]).eq("is_web_event", true);
      const row = pickWebEventPlan((found ?? []) as { id: string; external_uid: string; scheduled_for: string | null }[], keys, event!.starts_at) as unknown as (SharePlan & { id: string }) | null;
      if (!row?.id) return { plan: null, joined: false };
      const { count } = await supabase.from("activity_joins").select("*", { count: "exact", head: true }).eq("activity_id", row.id).eq("user_id", user!.id);
      return { plan: { ...row, creator_name: "SHAKE Events" }, joined: (count ?? 0) > 0 };
    },
  });
  const joined = !!joinInfo?.joined;

  const join = async () => {
    if (!event || joining || joined) return;
    if (!(await membershipAllows())) return;
    setJoining(true);
    try {
      const { data, error } = await supabase.functions.invoke("join-web-event", { body: { event_id: event.id } });
      if (error || !data?.ok) throw error ?? new Error(data?.error ?? "failed");
      await queryClient.invalidateQueries({ queryKey: joinKey });
      toast.success(data.already ? t("plans.alreadyJoined", "You already joined this one") : t("discover.joinedToast", "You joined! Tap CHAT to meet the others going."));
    } catch {
      toast.error(t("discover.joinFailed", "Couldn't join right now. Try again."));
    } finally {
      setJoining(false);
    }
  };

  const send = async () => {
    if (!event) return;
    // A SHAKE plan exists for it: the same share sheet as any plan (WhatsApp, copy link, more). Otherwise the details go out as text.
    if (joinInfo?.plan) { setShareOpen(true); return; }
    const text = `${event.title} · ${format(new Date(event.starts_at), "EEE, d MMM · h:mm a")}${event.venue ? ` · ${event.venue}` : ""}`;
    try {
      if (Capacitor.isNativePlatform()) await Share.share({ title: event.title, text, url: event.url, dialogTitle: event.title });
      else if (navigator.share) await navigator.share({ title: event.title, text, url: event.url });
      else { await navigator.clipboard.writeText(`${text}\n${event.url}`); toast.success(t("agent.copied", "Copied, send it to a friend")); }
    } catch { /* closed the share sheet */ }
  };

  const openPlan = () => {
    if (!joinInfo?.plan) return;
    onClose();
    onCloseAgent();
    navigate(`/invite/${encodeURIComponent(joinInfo.plan.id)}`);
  };

  const when = event ? format(new Date(event.starts_at), "EEE, d MMM · h:mm a") : "";
  const where = event ? [event.venue, event.city].filter(Boolean).join(" · ") : "";

  return createPortal(
    <div className="fixed inset-0 z-[120] flex flex-col justify-end" role="dialog" aria-label={event?.title ?? "Event"}>
      <button className="absolute inset-0 bg-black/45" aria-label="Close" onClick={onClose} />
      <div className="relative max-h-[88vh] overflow-y-auto rounded-t-3xl bg-white pb-[calc(env(safe-area-inset-bottom,0px)+16px)] shadow-2xl">
        {isLoading || !event ? (
          <div className="flex h-56 items-center justify-center text-gray-500">{isLoading ? <Loader2 className="h-6 w-6 animate-spin" /> : t("agent.eventGone", "That event isn't around anymore.")}</div>
        ) : (
          <>
            {event.image_url ? (
              <img src={event.image_url} alt="" referrerPolicy="no-referrer" className="h-52 w-full rounded-t-3xl object-cover" />
            ) : (
              <div className="flex h-40 w-full items-center justify-center rounded-t-3xl bg-gradient-to-br from-sky-200 via-violet-200 to-pink-200 text-6xl">🎟️</div>
            )}
            <button onClick={onClose} aria-label="Close" className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white active:scale-90"><X className="h-5 w-5" /></button>
            <div className="px-5 pt-4">
              <h2 className="text-xl font-bold leading-tight text-gray-900">{event.title}</h2>
              <div className="mt-2 flex items-center gap-1.5 text-sm text-gray-700"><CalendarDays className="h-4 w-4" />{when}</div>
              {where && <div className="mt-1 flex items-center gap-1.5 text-sm text-gray-700"><MapPin className="h-4 w-4 shrink-0" /><span>{where}</span></div>}
              {event.description && <p className="mt-3 line-clamp-6 text-sm leading-relaxed text-gray-600" lang={i18n.language}>{event.description}</p>}

              <div className="mt-5 flex gap-2">
                {joined ? (
                  <button onClick={openPlan} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-black text-[15px] font-semibold text-white active:scale-95">
                    <MessageCircle className="h-5 w-5" />{t("agent.seePlan", "See it in SHAKE")}
                  </button>
                ) : (
                  <button onClick={join} disabled={joining} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-black text-[15px] font-semibold text-white active:scale-95 disabled:opacity-60">
                    {joining ? <Loader2 className="h-5 w-5 animate-spin" /> : t("plans.joinBtn", "JOIN")}
                  </button>
                )}
                <button onClick={send} aria-label={t("agent.sendFriend", "Send to a friend")} className="flex h-12 items-center justify-center gap-2 rounded-full bg-shake-yellow px-5 text-[15px] font-semibold text-gray-900 active:scale-95">
                  <Share2 className="h-5 w-5" />{t("agent.sendFriend", "Send to a friend")}
                </button>
              </div>
              <button onClick={() => openExternal(event.url)} className="mx-auto mt-3 flex items-center gap-1 text-xs font-medium text-gray-500 underline-offset-2 active:opacity-60">
                {t("agent.organizerPage", "Organizer's page and tickets")}<ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </>
        )}
      </div>
      {shareOpen && joinInfo?.plan && <ShareEventSheet plan={joinInfo.plan} onClose={() => setShareOpen(false)} />}
    </div>,
    document.body,
  );
}
