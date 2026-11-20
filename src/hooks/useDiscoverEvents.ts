import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { SHAKE_CITIES } from "@/data/cities";

/** A public event found on the web that matches the person's interests (lives for a week). */
export interface DiscoveredEvent {
  id: string;
  title: string;
  description: string | null;
  venue: string | null;
  address: string | null;
  city: string;
  category: string | null;
  starts_at: string;
  url: string;
  image_url: string | null;
  expires_at: string;
  /** A top pick (shown by default); false = part of the wider pool the type filter reveals. */
  featured?: boolean;
}

export interface DiscoverRun {
  city: string;
  ran_at: string;
  expires_at: string;
  found: number;
}

export type DiscoverState = "idle" | "searching" | "error" | "busy";

// These two tables are newer than the generated Supabase types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

/** The "Find on the web" list: what was found this week, and the search that finds it. */
export function useDiscoverEvents(enabled: boolean, city: string | null) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [state, setState] = useState<DiscoverState>("idle");
  const queryKey = ["discovered-events", user?.id, city];

  const { data, isLoading } = useQuery({
    queryKey,
    enabled: enabled && !!user?.id,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const nowIso = new Date().toISOString();
      const [{ data: events }, { data: run }] = await Promise.all([
        db.from("discovered_events")
          .select("id, title, description, venue, address, city, category, starts_at, url, image_url, expires_at, featured")
          .gte("expires_at", nowIso)
          .gte("starts_at", nowIso)
          .order("starts_at", { ascending: true }),
        db.from("discover_runs").select("city, ran_at, expires_at, found").maybeSingle(),
      ]);
      const liveRun = run && new Date(run.expires_at).getTime() > Date.now() && run.found >= 0 ? (run as DiscoverRun) : null;
      // A list belongs to the city it was made for; in another city it is not shown.
      const sameCity = !!city && liveRun?.city === city;
      return { events: sameCity ? ((events ?? []) as DiscoveredEvent[]).filter((e) => e.city === city) : [], run: sameCity ? liveRun : null };
    },
  });

  const search = useCallback(async (refresh = false) => {
    if (!city || state === "searching") return;
    setState("searching");
    const known = SHAKE_CITIES.find((c) => c.name === city);
    try {
      const { data: res, error } = await supabase.functions.invoke("discover-events", {
        body: { city, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, refresh, lat: known?.lat, lng: known?.lng },
      });
      if (error || !res?.ok) throw error ?? new Error("failed");
      await queryClient.invalidateQueries({ queryKey });
      setState(res.status === "busy" ? "busy" : "idle");
    } catch {
      setState("error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [city, state, queryClient, user?.id]);

  return { events: data?.events ?? [], run: data?.run ?? null, loading: isLoading, state, search };
}
