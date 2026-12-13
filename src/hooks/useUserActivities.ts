import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/app-toast";
import { membershipAllows } from "@/lib/membership";
import { checkWomenOnlyGate, checkFriendsOnlyGate } from "@/lib/planAudience";

export interface UserActivity {
  id: string;
  user_id: string;
  activity_type: string;
  city: string;
  scheduled_for: string;
  created_at: string;
  updated_at: string;
  is_active: boolean;
  note?: string | null;
  price_amount?: string | null;
  price_tiers?: { label: string; amount: number }[] | null;
  capacity?: number | null;
  venue_name?: string | null;
  venue_address?: string | null;
  venue_lat?: number | null;
  venue_lng?: number | null;
  promo_video_url?: string | null;
  promo_image_url?: string | null;
  promo_image_urls?: string[] | null;
  promo_video_thumbnail_url?: string | null;
  description?: string | null;
  creator_name?: string;
  creator_avatar?: string;
  participant_count?: number;
  audience?: string;
}

export type PlanRecurrence = "weekly" | "biweekly" | "monthly";
export interface PlanTicketRecurrence {
  requiresTicket?: boolean;
  recurrence?: PlanRecurrence | null;
  /** Extra pictures after the cover (promoImageUrl). Only kept when the plan has a cover photo. */
  imageUrls?: string[];
}

// The creator's own time zone, so a recurring 7pm plan stays at 7pm across daylight saving.
const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

// Dynamic limits - set by database function based on signup date
const DEFAULT_FIRST_MONTH_LIMIT = 10; // First 30 days after signup
const DEFAULT_REGULAR_LIMIT = 10; // After first month
const SIX_HOURS_MS = 6 * 60 * 60 * 1000; // 6 hours in milliseconds

export function useUserActivities(city: string) {
  const { user, isPremium } = useAuth();
  const [activities, setActivities] = useState<UserActivity[]>([]);
  const [myActivities, setMyActivities] = useState<UserActivity[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activitiesThisMonth, setActivitiesThisMonth] = useState(0);
  // Set right after a successful createActivity() insert so callers (e.g.
  // ProposePlanPage) can route straight to the new plan without changing
  // createActivity's existing boolean return contract used elsewhere. A ref
  // (not state) so it's readable synchronously right after the `await
  // createActivity(...)` resolves, instead of lagging a render behind.
  const lastCreatedActivityIdRef = useRef<string | null>(null);
  const [maxActivitiesLimit, setMaxActivitiesLimit] = useState(DEFAULT_REGULAR_LIMIT);
  const [hasFetched, setHasFetched] = useState(false);

  // Fetch all active activities for the city
  const fetchActivities = useCallback(async () => {
    if (!city) return;

    // Show activities from the past week (so anyone can join for 1 week after creation)
    const oneWeekAgo = new Date();
    oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);
    oneWeekAgo.setHours(0, 0, 0, 0);
    
    const { data, error } = await supabase
      .from("user_activities")
      .select("*")
      .eq("city", city)
      .eq("is_active", true)
      .gte("scheduled_for", oneWeekAgo.toISOString())
      .order("scheduled_for", { ascending: true });

    if (error) {
      console.error("Error fetching activities:", error);
      return;
    }

    // Fetch creator profiles and participant counts
    const activitiesWithDetails = await Promise.all(
      (data || []).map(async (activity) => {
        // Get creator profile
        const { data: profile } = await supabase
          .from("profiles")
          .select("name, avatar_url")
          .eq("user_id", activity.user_id)
          .maybeSingle();

        // Get participant count
        const { count } = await supabase
          .from("activity_joins")
          .select("*", { count: "exact", head: true })
          .eq("activity_id", activity.id);

        return {
          ...activity,
          creator_name: profile?.name || "Anonymous",
          creator_avatar: profile?.avatar_url,
          participant_count: (count || 0) + 1, // +1 for creator
        };
      })
    );

    setActivities(activitiesWithDetails);
  }, [city]);

  // Fetch user's own activities
  const fetchMyActivities = useCallback(async () => {
    if (!user) return;

    const { data, error } = await supabase
      .from("user_activities")
      .select("*")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .order("scheduled_for", { ascending: true });

    if (error) {
      console.error("Error fetching my activities:", error);
      return;
    }

    setMyActivities(data || []);
  }, [user]);

  // Check how many activities user has created in the last 90 days that count toward the limit
  // Activities only count if they've been online for 6+ hours before being deleted
  const fetchMonthlyCount = useCallback(async () => {
    if (!user) return;

    const ninetyDaysAgo = new Date();
    ninetyDaysAgo.setDate(ninetyDaysAgo.getDate() - 90);
    ninetyDaysAgo.setHours(0, 0, 0, 0);

    // Get all activities created in the last 90 days (both active and deleted/inactive)
    const { data, error } = await supabase
      .from("user_activities")
      .select("id, created_at, is_active")
      .eq("user_id", user.id)
      .is("external_url", null)
      .gte("created_at", ninetyDaysAgo.toISOString());

    if (error) {
      console.error("Error fetching monthly count:", error);
      return;
    }

    // Count activities that are either:
    // 1. Still active (is_active = true), OR
    // 2. Were online for at least 6 hours (created more than 6 hours ago)
    const now = Date.now();
    const countedActivities = (data || []).filter(activity => {
      if (activity.is_active) return true; // Active activities always count
      
      // For inactive/deleted activities, check if they were online for 6+ hours
      const createdAt = new Date(activity.created_at).getTime();
      const wasOnlineFor6Hours = (now - createdAt) >= SIX_HOURS_MS;
      return wasOnlineFor6Hours;
    });

    setActivitiesThisMonth(countedActivities.length);
  }, [user]);

  // Fetch the user's activity limit based on signup date
  const fetchActivityLimit = useCallback(async () => {
    if (!user) return;

    // Call the database function to get the dynamic limit
    const { data, error } = await supabase.rpc('get_user_activity_limit', {
      target_user_id: user.id
    });

    if (error) {
      console.error("Error fetching activity limit:", error);
      return;
    }

    // Premium users get a very high number, others get their actual limit
    if (data && data < 999999) {
      setMaxActivitiesLimit(data);
    }
  }, [user]);

  // Create a new activity
  const createActivity = async (
    activityType: string,
    scheduledFor: Date,
    note?: string,
    cityOverride?: string,
    priceAmount?: string,
    expiresAt?: Date,
    promoVideoUrl?: string,
    audience?: "everyone" | "women_only" | "friends_only",
    priceTiers?: { label: string; amount: number }[],
    capacity?: number,
    venue?: { name?: string; address?: string; lat?: number; lng?: number },
    promoImageUrl?: string,
    description?: string,
    promoVideoThumbnailUrl?: string,
    isQuickPost?: boolean,
    extras?: PlanTicketRecurrence
  ): Promise<boolean> => {
    const targetCity = cityOverride || city;
    if (!user) {
      toast.error("Please sign in to create an activity");
      return false;
    }

    if (!(await membershipAllows())) return false;

    // CREATE PATH — plan limit check. Only applies when creating a new plan.
    console.log('[PlanLimit] createActivity — plan limit check', {
      activitiesThisMonth,
      maxActivitiesLimit,
      isPremium,
      remaining: maxActivitiesLimit - activitiesThisMonth,
      willBlock: !isPremium && activitiesThisMonth >= maxActivitiesLimit,
    });

    // Premium users have unlimited activities
    if (!isPremium && activitiesThisMonth >= maxActivitiesLimit) {
      console.log('[PlanLimit] Plan limit reached — blocking plan creation');
      toast.error(`You can only create ${maxActivitiesLimit} activities per month`);
      return false;
    }

    setIsLoading(true);

    // Check for an existing CUSTOM plan on the same day (one custom plan per day limit).
    // Excludes is_auto_generated rows — those are just the overflow-group bookkeeping
    // row created under the joiner's user_id when they join a standard Brunch/Dinner
    // slot (see findOrCreateOpenGroup in activityGroups.ts), not a plan the user
    // actually created. Without this filter, joining Brunch or Dinner would silently
    // block creating any other plan that same day.
    // Quick posts ("Post like this") are exempt on both sides of this check: they're
    // meant to be posted as often as the user likes, so creating one never counts
    // against this limit, and an earlier quick post never blocks a later one (or any
    // other plan) from being created the same day.
    // Use local date components to avoid UTC timezone issues (e.g. UTC-6 users)
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const startOfDay = new Date(scheduledFor.getFullYear(), scheduledFor.getMonth(), scheduledFor.getDate(), 0, 0, 0);
    const endOfDay = new Date(scheduledFor.getFullYear(), scheduledFor.getMonth(), scheduledFor.getDate(), 23, 59, 59);

    if (!isQuickPost) {
      const { data: existingActivity } = await supabase
        .from("user_activities")
        .select("id")
        .eq("user_id", user.id)
        .eq("is_active", true)
        .not("is_auto_generated", "is", true)
        .not("is_quick_post", "is", true)
        .is("external_url", null)
        .gte("scheduled_for", startOfToday.toISOString())
        .gte("scheduled_for", startOfDay.toISOString())
        .lte("scheduled_for", endOfDay.toISOString())
        .maybeSingle();

      if (existingActivity) {
        setIsLoading(false);
        return false;
      }
    }

    const { data: newActivity, error } = await supabase.from("user_activities").insert({
      user_id: user.id,
      activity_type: activityType,
      city: targetCity,
      scheduled_for: scheduledFor.toISOString(),
      note: note?.trim() || null,
      price_amount: priceAmount || null,
      promo_video_url: promoVideoUrl || null,
      promo_image_url: promoImageUrl || null,
      promo_image_urls: promoImageUrl && extras?.imageUrls?.length ? extras.imageUrls.slice(0, 11) : [],
      promo_video_thumbnail_url: promoVideoThumbnailUrl || null,
      description: description?.trim() || null,
      audience: audience || "everyone",
      price_tiers: priceTiers && priceTiers.length > 0 ? priceTiers : null,
      capacity: capacity && capacity > 0 ? capacity : null,
      venue_name: venue?.name?.trim() || null,
      venue_address: venue?.address?.trim() || null,
      venue_lat: venue?.lat ?? null,
      venue_lng: venue?.lng ?? null,
      is_quick_post: isQuickPost ?? false,
      requires_ticket: extras?.requiresTicket ?? false,
      recurrence: extras?.recurrence ?? null,
      recurrence_tz: extras?.recurrence ? localTimeZone() : null,
    }).select().maybeSingle();
    if (error || !newActivity) {
      console.error("Error creating activity:", error);
      if (error?.message.includes("row-level security")) {
        toast.error(`You've reached your limit of ${maxActivitiesLimit} activities this month`);
      } else {
        toast.error("Failed to create activity");
      }
      setIsLoading(false);
      return false;
    }

    // Also add creator to activity_joins so they appear in Plans list
    await supabase.from("activity_joins").upsert({
      user_id: user.id,
      activity_id: newActivity.id,
      activity_type: activityType,
      city: targetCity,
      ...(expiresAt ? { expires_at: expiresAt.toISOString() } : {}),
    }, { onConflict: 'user_id,activity_type,city' });

    // Send daily city SMS for first plan of the day (fire and forget)
    const userName = user.user_metadata?.name || user.email?.split('@')[0] || "Someone";
    supabase.functions.invoke('send-daily-city-sms', {
      body: {
        notificationType: 'first_plan',
        city: targetCity,
        triggerUserName: userName,
        activityType,
      }
    }).then(({ data, error }) => {
      if (error) {
        console.error("Failed to send daily city SMS for new plan:", error);
      } else {
        console.log("Daily city SMS for new plan result:", data);
      }
    });

    lastCreatedActivityIdRef.current = newActivity.id;
    await Promise.all([fetchActivities(), fetchMyActivities(), fetchMonthlyCount()]);
    setIsLoading(false);
    return true;
  };

  // Update an activity
  const updateActivity = async (
    activityId: string,
    updates: {
      activity_type?: string;
      scheduled_for?: Date;
      note?: string;
      description?: string | null;
      price_amount?: string | null;
      price_tiers?: { label: string; amount: number }[] | null;
      capacity?: number | null;
      audience?: "everyone" | "women_only" | "friends_only";
      requires_ticket?: boolean;
      recurrence?: PlanRecurrence | null;
      venue?: { name?: string; address?: string; lat?: number; lng?: number } | null;
      // A plan has one hero media item — omit to leave it untouched,
      // "none" clears it, otherwise it's replaced outright.
      media?:
        | { type: "video"; url: string; thumbnailUrl: string | null }
        | { type: "image"; url: string; extraUrls?: string[] }
        | { type: "none" };
    }
  ): Promise<boolean> => {
    if (!user) return false;

    setIsLoading(true);

    const updateData: Record<string, unknown> = {};
    if (updates.activity_type) updateData.activity_type = updates.activity_type;
    if (updates.scheduled_for) updateData.scheduled_for = updates.scheduled_for.toISOString();
    if (updates.note !== undefined) updateData.note = updates.note.trim() || null;
    if (updates.description !== undefined) updateData.description = updates.description?.trim() || null;
    if (updates.price_amount !== undefined) updateData.price_amount = updates.price_amount || null;
    if (updates.price_tiers !== undefined) updateData.price_tiers = updates.price_tiers && updates.price_tiers.length > 0 ? updates.price_tiers : null;
    if (updates.capacity !== undefined) updateData.capacity = updates.capacity && updates.capacity > 0 ? updates.capacity : null;
    if (updates.audience) updateData.audience = updates.audience;
    if (updates.requires_ticket !== undefined) updateData.requires_ticket = updates.requires_ticket;
    if (updates.recurrence !== undefined) {
      updateData.recurrence = updates.recurrence;
      updateData.recurrence_tz = updates.recurrence ? localTimeZone() : null;
    }
    if (updates.venue !== undefined) {
      updateData.venue_name = updates.venue?.name?.trim() || null;
      updateData.venue_address = updates.venue?.address?.trim() || null;
      updateData.venue_lat = updates.venue?.lat ?? null;
      updateData.venue_lng = updates.venue?.lng ?? null;
    }
    if (updates.media) {
      if (updates.media.type === "video") {
        updateData.promo_video_url = updates.media.url;
        updateData.promo_video_thumbnail_url = updates.media.thumbnailUrl;
        updateData.promo_image_url = null;
        updateData.promo_image_urls = [];
      } else if (updates.media.type === "image") {
        updateData.promo_image_url = updates.media.url;
        updateData.promo_image_urls = (updates.media.extraUrls ?? []).slice(0, 11);
        updateData.promo_video_url = null;
        updateData.promo_video_thumbnail_url = null;
      } else {
        updateData.promo_video_url = null;
        updateData.promo_video_thumbnail_url = null;
        updateData.promo_image_url = null;
        updateData.promo_image_urls = [];
      }
    }

    const { error } = await supabase
      .from("user_activities")
      .update(updateData)
      .eq("id", activityId)
      .eq("user_id", user.id);

    if (error) {
      console.error("Error updating activity:", error);
      toast.error("Failed to update activity");
      setIsLoading(false);
      return false;
    }

    toast.success("Activity updated!");
    await Promise.all([fetchActivities(), fetchMyActivities()]);
    setIsLoading(false);
    return true;
  };

  // Delete/cancel an activity
  const deleteActivity = async (activityId: string): Promise<boolean> => {
    if (!user) return false;

    setIsLoading(true);

    const { error } = await supabase
      .from("user_activities")
      .delete()
      .eq("id", activityId)
      .eq("user_id", user.id);

    if (error) {
      console.error("Error deleting activity:", error);
      toast.error("Failed to delete activity");
      setIsLoading(false);
      return false;
    }

    toast.success("Activity cancelled");
    await Promise.all([fetchActivities(), fetchMyActivities(), fetchMonthlyCount()]);
    setIsLoading(false);
    return true;
  };

  // Join an activity
  const joinActivity = async (
    activityId: string,
    isPremium: boolean
  ): Promise<{ success: boolean; requiresPremium?: boolean; requiresPayment?: boolean; priceAmount?: string }> => {
    if (!user) {
      toast.error("Please sign in to join an activity");
      return { success: false };
    }

    // Check if already joined
    const { data: existing } = await supabase
      .from("activity_joins")
      .select("id")
      .eq("activity_id", activityId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (existing) {
      toast.info("You've already joined this activity!");
      return { success: false };
    }

    // Fetch activity details directly from database (not from local state which is city-filtered)
    const { data: activity, error: fetchError } = await supabase
      .from("user_activities")
      .select("*")
      .eq("id", activityId)
      .eq("is_active", true)
      .maybeSingle();

    if (fetchError || !activity) {
      console.error("Error fetching activity:", fetchError);
      toast.error("Activity not found");
      return { success: false };
    }

    if (!(await checkWomenOnlyGate((activity as any).audience, user.id))) {
      return { success: false };
    }

    if (!(await checkFriendsOnlyGate((activity as any).audience, (activity as any).user_id, user.id))) {
      return { success: false };
    }

    // Block join if user already has any join for the same activity_type in a different city
    const { data: crossCityJoin } = await supabase
      .from("activity_joins")
      .select("id, city")
      .eq("user_id", user.id)
      .eq("activity_type", activity.activity_type)
      .neq("city", activity.city)
      .maybeSingle();

    if (crossCityJoin) {
      toast.error(`You're already joined ${activity.activity_type} in ${(crossCityJoin as { id: string; city: string }).city}. Leave that first to join here.`);
      return { success: false };
    }

    // Check if activity has a price - require payment first
    // Don't allow join for paid activities - redirect to payment instead
    if (activity.price_amount && activity.user_id !== user.id) {
      return { 
        success: false, 
        requiresPayment: true, 
        priceAmount: activity.price_amount 
      };
    }

    // Cross-city join is premium.
    if (activity.city !== city && !isPremium) {
      return { success: false, requiresPremium: true };
    }

    if (!(await membershipAllows())) return { success: false };

    // Delete any existing row for this exact user+activity before inserting fresh
    const { error: deleteError } = await supabase
      .from("activity_joins")
      .delete()
      .eq("user_id", user.id)
      .eq("activity_type", activity.activity_type)
      .eq("city", activity.city);

    if (deleteError) {
      console.error("Error deleting existing activity join:", deleteError);
    }

    const { error } = await supabase.from("activity_joins").insert({
      user_id: user.id,
      activity_id: activityId,
      activity_type: activity.activity_type,
      city: activity.city,
    });

    if (error) {
      console.error("Error joining activity:", error);
      if (error.message?.includes("WOMEN_ONLY_PLAN")) {
        toast.error("Hold on Tiger, this plan is only for women");
      } else if (error.message?.includes("FRIENDS_ONLY_PLAN")) {
        toast.error("This plan is only for the creator's friends");
      } else {
        toast.error("Failed to join activity");
      }
      return { success: false };
    }

    // Get user's name for SMS notification
    const { data: profile } = await supabase
      .from("profiles")
      .select("name")
      .eq("user_id", user.id)
      .maybeSingle();

    // Send SMS notification to activity creator
    try {
      await supabase.functions.invoke("send-plan-sms", {
        body: {
          notificationType: "plan_join",
          activityId: activityId,
          senderName: profile?.name || "Someone",
        },
      });
    } catch (smsError) {
      console.error("Failed to send SMS notification:", smsError);
      // Don't fail the join if SMS fails
    }

    toast.success("You've joined the activity!");
    await fetchActivities();
    return { success: true };
  };


  // Leave an activity
  const leaveActivity = async (activityId: string): Promise<boolean> => {
    if (!user) return false;

    const { error } = await supabase
      .from("activity_joins")
      .delete()
      .eq("activity_id", activityId)
      .eq("user_id", user.id);

    if (error) {
      console.error("Error leaving activity:", error);
      toast.error("Failed to leave activity");
      return false;
    }

    toast.success("You've left the activity");
    await fetchActivities();
    return true;
  };

  // Check if user has joined a specific activity
  const hasJoinedActivity = useCallback(async (activityId: string): Promise<boolean> => {
    if (!user) return false;

    const { data } = await supabase
      .from("activity_joins")
      .select("id")
      .eq("activity_id", activityId)
      .eq("user_id", user.id)
      .maybeSingle();

    return !!data;
  }, [user]);

  // Subscribe to realtime updates
  useEffect(() => {
    if (!city) return;

    const loadData = async () => {
      setIsLoading(true);
      await Promise.all([fetchActivities(), fetchMyActivities(), fetchMonthlyCount(), fetchActivityLimit()]);
      setIsLoading(false);
      setHasFetched(true);
    };

    loadData();

    const channel = supabase
      .channel(`user-activities-${city}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "user_activities",
          filter: `city=eq.${city}`,
        },
        () => {
          fetchActivities();
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "activity_joins",
        },
        () => {
          fetchActivities();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [city, user?.id, fetchActivities, fetchMyActivities, fetchMonthlyCount, fetchActivityLimit]);

  return {
    activities,
    myActivities,
    isLoading,
    activitiesThisMonth,
    remainingActivities: isPremium ? Infinity : Math.max(0, maxActivitiesLimit - activitiesThisMonth),
    maxActivitiesLimit,
    lastCreatedActivityIdRef,
    createActivity,
    updateActivity,
    deleteActivity,
    joinActivity,
    leaveActivity,
    hasJoinedActivity,
    fetchActivities,
    fetchMyActivities,
  };
}
