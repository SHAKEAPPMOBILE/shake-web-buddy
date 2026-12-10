import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { getActivityById, getActivityDay, getNextOccurrenceDate } from "@/data/activityTypes";
import { ShakeMascot } from "./ShakeMascot";

// nearby_invites is newer than the generated Supabase types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

interface Invite { id: string; inviter_id: string; activity_type: string; city: string; created_at: string }
interface Inviter { name: string; avatar: string | null }

interface Props {
  onJoinGroup: (activity: { id: string; label: string; emoji: string }, city?: string) => void | Promise<void>;
}

/**
 * The card someone sees when a member asked people nearby to join a Dinner / Brunch group: a push brings them to the app,
 * this shows what it is and joins in one tap. Checked on open, on coming back to the app, and every minute while it is open.
 */
export function NearbyInviteHost({ onJoinGroup }: Props) {
  const { user } = useAuth();
  const { t, i18n } = useTranslation();
  const [invite, setInvite] = useState<Invite | null>(null);
  const [inviter, setInviter] = useState<Inviter | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useRef<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const { data } = await db.from("nearby_invites")
      .select("id, inviter_id, activity_type, city, created_at")
      .eq("invitee_id", user.id).is("dismissed_at", null).is("joined_at", null).gte("created_at", since)
      .order("created_at", { ascending: false }).limit(1);
    const next: Invite | undefined = data?.[0];
    if (!next || next.id === shown.current) return;
    shown.current = next.id;
    const { data: p } = await supabase.from("profiles").select("name, avatar_url").eq("user_id", next.inviter_id).maybeSingle();
    setInviter({ name: String(p?.name ?? "").split(" ")[0] || t("agent.someone", "Someone"), avatar: p?.avatar_url ?? null });
    setInvite(next);
    db.from("nearby_invites").update({ seen_at: new Date().toISOString() }).eq("id", next.id).then(() => {});
  }, [user, t]);

  useEffect(() => {
    if (!user) return;
    const first = window.setTimeout(load, 2500);
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") load(); }, 60000);
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { window.clearTimeout(first); window.clearInterval(poll); document.removeEventListener("visibilitychange", onVis); };
  }, [user, load]);

  if (!invite || !inviter) return null;
  const def = getActivityById(invite.activity_type);
  const label = def?.label ?? invite.activity_type;
  const emoji = def?.emoji ?? "🎉";
  const day = getActivityDay(invite.activity_type);
  const when = (() => {
    try { return getNextOccurrenceDate(invite.activity_type).toLocaleString(i18n.language, { weekday: "long", hour: "numeric", minute: "2-digit" }); } catch { return day ?? ""; }
  })();

  const close = async (patch: Record<string, string>) => {
    await db.from("nearby_invites").update(patch).eq("id", invite.id);
    setInvite(null);
  };
  const join = async () => {
    if (!def) return;
    setBusy(true);
    Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
    await close({ joined_at: new Date().toISOString() });
    await onJoinGroup({ id: def.id, label: def.label, emoji: def.emoji }, invite.city);
    setBusy(false);
  };
  const stopAll = async () => {
    await db.from("profiles_private").update({ nearby_invites_enabled: false }).eq("user_id", user!.id);
    await close({ dismissed_at: new Date().toISOString() });
  };

  return (
    <div className="fixed inset-0 z-[85] flex items-end justify-center bg-black/30 px-4 backdrop-blur-[2px]" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 20px)" }}>
      <div className="w-full max-w-sm overflow-hidden rounded-[28px] bg-white shadow-2xl">
        <div className="relative flex items-center gap-3 bg-gradient-to-br from-sky-100 via-violet-100 to-pink-100 px-5 py-5">
          <ShakeMascot size={54} mood="happy" />
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-wide text-violet-600">{t("agent.nearbyKicker", "Someone nearby is going")}</div>
            <div className="text-lg font-extrabold leading-tight text-gray-900">{emoji} {label} · {invite.city}</div>
          </div>
        </div>
        <div className="space-y-3 px-5 py-4">
          <div className="flex items-center gap-3">
            {inviter.avatar ? <img src={inviter.avatar} alt="" className="h-11 w-11 rounded-full object-cover" /> : <div className="flex h-11 w-11 items-center justify-center rounded-full bg-gray-200 text-lg">🙂</div>}
            <p className="text-[15px] leading-snug text-gray-800">
              {t("agent.nearbyBody", "{{name}} is going and thought you'd like to join. {{when}}.", { name: inviter.name, when })}
            </p>
          </div>
          <button onClick={join} disabled={busy} className="w-full rounded-full bg-shake-yellow py-3.5 text-base font-bold text-gray-900 shadow active:scale-[.98] disabled:opacity-60">
            {t("agent.nearbyJoin", "Join {{name}}", { name: label })}
          </button>
          <button onClick={() => close({ dismissed_at: new Date().toISOString() })} className="w-full py-1 text-sm font-medium text-gray-500">{t("agent.noThanks", "Not now")}</button>
          <button onClick={stopAll} className="mx-auto block text-xs text-gray-400 underline">{t("agent.stopInvites", "Stop invites from people nearby")}</button>
        </div>
      </div>
    </div>
  );
}
