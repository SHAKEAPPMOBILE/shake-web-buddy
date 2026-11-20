import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { format, formatDistanceToNow } from "date-fns";
import { useNavigate } from "react-router-dom";
import confetti from "canvas-confetti";
import { Browser } from "@capacitor/browser";
import { ArrowLeft, Check, ChevronRight, ExternalLink, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useCity } from "@/contexts/CityContext";
import { toast } from "@/lib/app-toast";

interface Source {
  id: string;
  url: string;
  last_synced_at: string | null;
  last_count: number | null;
  last_status: string | null;
}

/** One event the page lists, as the review step shows it (everything here can be edited before publishing). */
interface Candidate {
  uid: string;
  title: string;
  start: string; // ISO
  venue: string | null;
  address: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
  url: string;
  image: string | null;
  description: string;
  already_on_shake?: boolean;
}
interface Draft extends Candidate { selected: boolean; edited: boolean }
interface Review { url: string; kind: string | null; drafts: Draft[] }

// plan_sources and the sync-event-source function come from migration 20261107120000_event_sources.sql.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sources = () => (supabase as any).from("plan_sources");

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

/** Paste a website or calendar link; SHAKE copies its upcoming events and keeps them in step. */
export function ImportEvents() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { selectedCity } = useCity();
  const navigate = useNavigate();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);        // "new", "publish" or a source id
  const [list, setList] = useState<Source[] | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [openIdx, setOpenIdx] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    const { data } = await sources().select("id, url, last_synced_at, last_count, last_status").order("created_at", { ascending: false });
    setList((data as Source[] | null) ?? []);
  }, [user]);
  useEffect(() => { void load(); }, [load]);

  const errorText = (code: string | undefined) => {
    switch (code) {
      case "no_events": return t("importEvents.errNoEvents", "We couldn't find events on that page. Try your calendar link (a .ics file) instead.");
      case "unreachable": return t("importEvents.errUnreachable", "We couldn't open that address. Check it and try again.");
      case "blocked_url":
      case "bad_url": return t("importEvents.errBadUrl", "That doesn't look like a website address we can read.");
      case "too_many_sources": return t("importEvents.errTooMany", "You've connected the most sites allowed. Remove one first.");
      case "city_required": return t("importEvents.errCity", "Pick your city first, then try again.");
      case "nothing_selected": return t("importEvents.errNothing", "Pick at least one event.");
      default: return t("importEvents.errGeneric", "Something went wrong. Try again in a moment.");
    }
  };

  /** Step 1: read the page and show what it lists. Nothing is saved yet. */
  const preview = async (key: string, body: Record<string, unknown>, onlyNew: boolean) => {
    if (busy) return;
    if (!selectedCity) { setMessage({ kind: "error", text: errorText("city_required") }); return; }
    setBusy(key); setMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke("sync-event-source", { body: { preview: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, ...body } });
      if (error) throw error;
      if (!data?.ok) { setMessage({ kind: "error", text: errorText(data?.error) }); return; }
      let found = (data.events as Candidate[]).filter((e) => !isNaN(new Date(e.start).getTime()));
      if (onlyNew) found = found.filter((e) => !e.already_on_shake);
      if (found.length === 0) { setMessage({ kind: "ok", text: t("importEvents.noNew", "No new events. Everything is already on SHAKE.") }); return; }
      setReview({ url: data.url as string, kind: (data.kind as string) ?? null, drafts: found.map((e) => ({ ...e, selected: !e.already_on_shake, edited: false })) });
      setOpenIdx(null);
    } catch {
      setMessage({ kind: "error", text: errorText(undefined) });
    } finally {
      setBusy(null);
    }
  };

  /** Step 2: publish only what was approved, with the edits made. */
  const publish = async () => {
    if (!review || busy) return;
    const chosen = review.drafts.filter((d) => d.selected);
    if (chosen.length === 0) { setMessage({ kind: "error", text: errorText("nothing_selected") }); return; }
    setBusy("publish"); setMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke("sync-event-source", {
        body: {
          publish: true, url: review.url, kind: review.kind, city: selectedCity ?? "", tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          events: chosen.map(({ selected: _s, edited: _e, already_on_shake: _a, ...e }) => e),
        },
      });
      if (error) throw error;
      if (!data?.ok) { setMessage({ kind: "error", text: errorText(data?.error) }); return; }
      const made = (data.imported ?? 0) + (data.updated ?? 0);
      const text = made === 1
        ? t("importEvents.createdOne", "\"{{title}}\" is on SHAKE!", { title: chosen[0].title.slice(0, 60) })
        : t("importEvents.createdMany", "{{count}} events are on SHAKE!", { count: made });
      confetti({ particleCount: 120, spread: 80, origin: { y: 0.6 }, colors: ["#3b82f6", "#A78BFA", "#C4B5FD", "#FFD700", "#FF69B4"] });
      toast.success(text);
      setMessage({ kind: "ok", text });
      setReview(null); setOpenIdx(null); setUrl("");
      await load();
      // Straight to Plans, on the first new event, with the others a swipe away.
      const firstId = Array.isArray(data.plan_ids) ? (data.plan_ids[0] as string | undefined) : undefined;
      // The first event can be in another city (a band's tour): tell Plans which, so it opens the right tab (City or All cities).
      const earliest = [...chosen].sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())[0];
      if (firstId) navigate("/", { state: { activeTab: "plans", pendingNewPlanId: firstId, pendingNewPlanCity: (earliest?.city || selectedCity) ?? "" } });
    } catch {
      setMessage({ kind: "error", text: errorText(undefined) });
    } finally {
      setBusy(null);
    }
  };

  const connect = () => {
    const value = url.trim();
    if (!value) return;
    void preview("new", { url: value }, false);
  };

  const patch = (i: number, change: Partial<Draft>) =>
    setReview((r) => (r ? { ...r, drafts: r.drafts.map((d, j) => (j === i ? { ...d, ...change } : d)) } : r));

  const remove = async (id: string) => {
    setConfirmRemove(null); setBusy(id);
    // Their upcoming imported events go with it; past ones stay in the history.
    await supabase.from("user_activities").delete().eq("source_id", id).gt("scheduled_for", new Date().toISOString());
    await sources().delete().eq("id", id);
    setBusy(null);
    await load();
  };

  if (review && openIdx !== null) {
    return <EventEditor draft={review.drafts[openIdx]} onChange={(c) => patch(openIdx, { ...c, edited: true })} onToggle={(v) => patch(openIdx, { selected: v })} onBack={() => setOpenIdx(null)} />;
  }
  if (review) {
    const count = review.drafts.filter((d) => d.selected).length;
    const allOn = count === review.drafts.length;
    return (
      <div className="space-y-3">
        <div className="bg-white rounded-2xl border border-gray-100 p-4">
          <p className="text-base font-semibold text-gray-900">{t("importEvents.reviewTitle", "{{count}} events found", { count: review.drafts.length })}</p>
          <p className="mt-1 text-sm text-gray-500">{t("importEvents.reviewSub", "Check each one. Nothing is published until you tap Publish.")}</p>
          <div className="mt-3 flex items-center justify-between text-sm">
            <span className="text-gray-500">{t("importEvents.selectedCount", "{{count}} selected", { count })}</span>
            <button type="button" className="font-medium text-gray-900 underline" onClick={() => setReview({ ...review, drafts: review.drafts.map((d) => ({ ...d, selected: !allOn })) })}>
              {allOn ? t("importEvents.selectNone", "Select none") : t("importEvents.selectAll", "Select all")}
            </button>
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-gray-100 divide-y divide-gray-100">
          {review.drafts.map((d, i) => (
            <div key={d.uid} className="flex items-center gap-3 px-3 py-2.5">
              <button
                type="button"
                role="checkbox"
                aria-checked={d.selected}
                aria-label={t("importEvents.include", "Include this event")}
                onClick={() => patch(i, { selected: !d.selected })}
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${d.selected ? "border-emerald-500 bg-emerald-500" : "border-gray-300 bg-white"}`}
              >
                {d.selected && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
              </button>
              <button type="button" onClick={() => setOpenIdx(i)} className={`flex min-w-0 flex-1 items-center gap-2 text-left active:opacity-60 ${d.selected ? "" : "opacity-50"}`}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-gray-900">{d.title}</p>
                  <p className="truncate text-xs text-gray-500">
                    {format(new Date(d.start), "EEE, d MMM · h:mm a")}{[d.venue, d.city].filter(Boolean).length ? ` · ${[d.venue, d.city].filter(Boolean).join(", ")}` : ""}
                  </p>
                  {(d.edited || d.already_on_shake) && (
                    <p className="mt-0.5 text-[11px] font-medium text-emerald-600">
                      {d.already_on_shake ? t("importEvents.alreadyOn", "Already on SHAKE") : t("importEvents.edited", "Edited")}
                    </p>
                  )}
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
              </button>
            </div>
          ))}
        </div>
        {message && <p className={`text-sm ${message.kind === "ok" ? "text-emerald-600" : "text-red-600"}`} role="status">{message.text}</p>}
        <div className="sticky bottom-2 flex gap-2">
          <button type="button" onClick={() => { setReview(null); setMessage(null); }} disabled={busy !== null} className="rounded-full border border-gray-200 bg-white px-5 py-3 text-sm font-medium text-gray-700 disabled:opacity-40">
            {t("planMenu.cancel", "Cancel")}
          </button>
          <button type="button" onClick={publish} disabled={count === 0 || busy !== null} className="flex flex-1 items-center justify-center gap-2 rounded-full bg-black py-3 text-sm font-semibold text-white disabled:opacity-40">
            {busy === "publish" && <Loader2 className="h-4 w-4 animate-spin" />}
            {t("importEvents.publish", "Publish {{count}} events", { count })}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-gray-100 p-4 space-y-3">
        <p className="text-sm text-gray-600">
          {t("importEvents.intro2", "We read the events on your page. You review each one before anything is published.")}
        </p>
        <input
          id="import-events-url"
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") connect(); }}
          placeholder={t("importEvents.placeholder", "yourwebsite.com/events")}
          className="w-full px-3 py-2.5 text-sm border border-gray-200 rounded-xl bg-white outline-none focus:border-gray-400"
        />
        <button
          type="button"
          onClick={connect}
          disabled={!url.trim() || busy !== null}
          className="w-full py-2.5 rounded-full text-sm font-semibold bg-black text-white disabled:opacity-40 flex items-center justify-center gap-2"
        >
          {busy === "new" && <Loader2 className="w-4 h-4 animate-spin" />}
          {t("importEvents.button", "Import events")}
        </button>
        {message && (
          <p className={`text-sm ${message.kind === "ok" ? "text-emerald-600" : "text-red-600"}`} role="status">{message.text}</p>
        )}
      </div>

      {list && list.length > 0 && (
        <div className="bg-white rounded-2xl border border-gray-100 p-4">
          <p className="text-sm font-semibold text-gray-900 mb-1">{t("importEvents.connected", "Connected sites")}</p>
          <div className="divide-y divide-gray-100">
            {list.map((s) => (
              <div key={s.id} className="py-2.5">
                <div className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">{hostOf(s.url)}</p>
                    <p className="text-xs text-gray-400 truncate">
                      {t("importEvents.eventsCount", "{{count}} events", { count: s.last_count ?? 0 })}
                      {s.last_synced_at ? ` · ${t("importEvents.synced", "synced {{when}}", { when: formatDistanceToNow(new Date(s.last_synced_at), { addSuffix: true }) })}` : ""}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void preview(s.id, { source_id: s.id }, true)}
                    disabled={busy !== null}
                    aria-label={t("importEvents.syncNow", "Sync now")}
                    className="p-2 rounded-full hover:bg-gray-100 text-gray-500 disabled:opacity-40"
                  >
                    {busy === s.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemove(confirmRemove === s.id ? null : s.id)}
                    disabled={busy !== null}
                    aria-label={t("importEvents.remove", "Remove")}
                    className="p-2 rounded-full hover:bg-gray-100 text-gray-500 disabled:opacity-40"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                {confirmRemove === s.id && (
                  <div className="mt-2 flex gap-2">
                    <button type="button" onClick={() => remove(s.id)} className="flex-1 py-2 rounded-full text-xs font-semibold bg-red-500 text-white">
                      {t("importEvents.removeConfirm", "Remove events too?")}
                    </button>
                    <button type="button" onClick={() => setConfirmRemove(null)} className="px-4 py-2 rounded-full text-xs font-medium border border-gray-200 text-gray-700">
                      {t("planMenu.cancel", "Cancel")}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}


/** One event opened in full: every field can be changed, and it can be included or left out. */
function EventEditor({ draft, onChange, onToggle, onBack }: { draft: Draft; onChange: (c: Partial<Draft>) => void; onToggle: (v: boolean) => void; onBack: () => void }) {
  const { t } = useTranslation();
  const start = new Date(draft.start);
  const setStart = (date: string, time: string) => {
    const d = new Date(`${date}T${time || "00:00"}`);
    if (!isNaN(d.getTime())) onChange({ start: d.toISOString() });
  };
  const field = "w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none focus:border-gray-400";
  const label = "mb-1 block text-xs font-medium text-gray-500";
  return (
    <div className="space-y-3">
      <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm font-medium text-gray-700 active:opacity-60">
        <ArrowLeft className="h-4 w-4" /> {t("importEvents.back", "Back to the list")}
      </button>
      <div className="space-y-3 rounded-2xl border border-gray-100 bg-white p-4">
        {draft.image && <img src={draft.image} alt="" className="h-40 w-full rounded-xl object-cover" referrerPolicy="no-referrer" />}
        <div><label className={label}>{t("importEvents.fTitle", "Title")}</label><input className={field} value={draft.title} maxLength={200} onChange={(e) => onChange({ title: e.target.value })} /></div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className={label}>{t("importEvents.fDate", "Date")}</label><input type="date" className={field} value={format(start, "yyyy-MM-dd")} onChange={(e) => setStart(e.target.value, format(start, "HH:mm"))} /></div>
          <div><label className={label}>{t("importEvents.fTime", "Time")}</label><input type="time" className={field} value={format(start, "HH:mm")} onChange={(e) => setStart(format(start, "yyyy-MM-dd"), e.target.value)} /></div>
        </div>
        <div><label className={label}>{t("importEvents.fVenue", "Venue")}</label><input className={field} value={draft.venue ?? ""} maxLength={200} onChange={(e) => onChange({ venue: e.target.value })} /></div>
        <div><label className={label}>{t("importEvents.fAddress", "Address")}</label><input className={field} value={draft.address ?? ""} maxLength={300} onChange={(e) => onChange({ address: e.target.value })} /></div>
        <div><label className={label}>{t("importEvents.fCity", "City")}</label><input className={field} value={draft.city ?? ""} maxLength={80} onChange={(e) => onChange({ city: e.target.value })} /></div>
        <div><label className={label}>{t("importEvents.fDesc", "Description")}</label><textarea rows={4} className={field} value={draft.description} maxLength={2000} onChange={(e) => onChange({ description: e.target.value })} /></div>
        <button type="button" onClick={() => void Browser.open({ url: draft.url })} className="flex items-center gap-1.5 text-sm font-medium text-gray-700 underline">
          <ExternalLink className="h-4 w-4" /> {t("importEvents.openLink", "Open the event page")}
        </button>
      </div>
      <button
        type="button"
        onClick={() => { onToggle(!draft.selected); onBack(); }}
        className={`w-full rounded-full py-3 text-sm font-semibold ${draft.selected ? "border border-gray-300 bg-white text-gray-800" : "bg-black text-white"}`}
      >
        {draft.selected ? t("importEvents.leaveOut", "Leave this event out") : t("importEvents.includeBtn", "Include this event")}
      </button>
      <button type="button" onClick={onBack} className="w-full rounded-full bg-gray-900 py-3 text-sm font-semibold text-white">{t("importEvents.doneBtn", "Done")}</button>
    </div>
  );
}
