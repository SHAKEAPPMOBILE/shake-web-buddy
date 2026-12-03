import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, User, Trash2, Images, Camera, ChevronLeft, Ticket, ScanLine } from "lucide-react";
import { PlanOptionsMenu } from "@/components/PlanOptionsMenu";
import { TicketSheet } from "@/components/TicketSheet";
import { TicketScannerSheet } from "@/components/TicketScannerSheet";
import type { SharePlan } from "@/lib/planShare";
import { LocationBubble } from "@/components/LocationBubble";
import { getCurrentLatLng, encodeLocation } from "@/lib/location";
import { NO_BACKGROUND_ID, getBackgroundStyle, resolvePlanBackground } from "@/data/planBackgrounds";
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from "react";
import { useMessageReactionsForTable } from "@/hooks/useMessageReactionsForTable";
import { useMessageReactionBarState } from "@/hooks/useMessageReactionBarState";
import { MessageBubbleReactions } from "@/components/chat/MessageBubbleReactions";
import { aggregateReactionsByMessage, sortedReactionEntries } from "@/lib/eventChatReactions";
import { format } from "date-fns";
import { parseDbDate } from "@/lib/date-utils";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/lib/app-toast";
import { playNotificationSound } from "@/lib/notification-sound";
import { UserProfileDialog } from "@/components/UserProfileDialog";
import { PlanParticipantsDialog } from "@/components/PlanParticipantsDialog";
import { useUserProfiles } from "@/hooks/useUserProfiles";
import { useActivityVenue } from "@/contexts/VenueContext";
import { usePushNotifications } from "@/hooks/usePushNotifications";
import { useTextMessageLimit } from "@/hooks/useTextMessageLimit";
import { PremiumDialog } from "@/components/PremiumDialog";
import { LoadingSpinner } from "../LoadingSpinner";
import { getActivityEmoji, getActivityLabel } from "@/data/activityTypes";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { AlertTriangle } from "lucide-react";
import { useChatFloating } from "@/hooks/useChatFloating";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { useCollapseHeaderWhileTyping } from "@/hooks/useCollapseHeaderWhileTyping";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { EventChatGiphyPickerModal } from "@/components/eventChat/EventChatGiphyPickerModal";
import { MinimalBackButton } from "@/components/MinimalBackButton";
import { InlineChatGif } from "@/components/chat/InlineChatGif";
import { getNationalityFlag } from "@/data/countryCodes";
import { uploadChatMedia, getMediaMessageType, CHAT_MEDIA_MAX_SIZE_MB, ContentBlockedError } from "@/lib/chatMediaUpload";
import { cn, getPriceValue } from "@/lib/utils";
import { useChatKeyboardScroll } from "@/hooks/useChatKeyboardScroll";
import { useFloatingBubbles, isDenseText, estimateTextHeight } from "@/hooks/useFloatingBubbles";

interface PlanMessage {
  id: string;
  activity_id: string;
  user_id: string;
  message: string;
  message_type?: string | null;
  created_at: string;
}

interface Activity {
  id: string;
  user_id: string;
  activity_type: string;
  city: string;
  scheduled_for: string;
  note?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  promo_video_url?: string | null;
  promo_image_url?: string | null;
  promo_image_urls?: string[] | null;
  price_amount?: string | null;
  is_quick_post?: boolean | null;
  background_id?: string | null;
  is_auto_generated?: boolean | null;
}

interface PlanGroupChatViewProps {
  activity: Activity;
  onBack: () => void;
  attendeeCount?: number;
}

// Curtain snap positions — three states
type SnapState = 'collapsed' | 'partial' | 'full';
const SNAP_HEIGHTS: Record<SnapState, number> = { collapsed: 88, partial: 320, full: 460 };
const SNAP_THRESHOLD = 60;

export function PlanGroupChatView({
  activity,
  onBack,
  attendeeCount = 0,
}: PlanGroupChatViewProps) {
  const { t } = useTranslation();
  // A plan made from an event found on the web (Meetup, Luma, Eventbrite…) is not ours: this chat does not get anyone in.
  const { data: webInfo } = useQuery({
    queryKey: ["web-event-chat", activity.id],
    enabled: /^[0-9a-f-]{36}$/i.test(activity.id),
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase as any).from("user_activities").select("is_web_event, external_url").eq("id", activity.id).maybeSingle();
      return { web: !!data?.is_web_event, url: (data?.external_url as string | null) ?? null };
    },
  });
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState<PlanMessage[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [showParticipantsDialog, setShowParticipantsDialog] = useState(false);
  const [participants, setParticipants] = useState<{
    user_id: string;
    name: string | null;
    avatar_url: string | null;
    nationality: string | null;
    occupation: string | null;
  }[]>([]);
  const [selectedUserProfile, setSelectedUserProfile] = useState<{
    userId: string;
    userName: string | null;
    avatarUrl: string | null;
  } | null>(null);
  const [showPremiumDialog, setShowPremiumDialog] = useState(false);
  const [giphyPickerOpen, setGiphyPickerOpen] = useState(false);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  // Local override so picking a new background reflects immediately without
  // waiting on a refetch of the `activity` prop passed down from PlansTab.
  const [localBackgroundId, setLocalBackgroundId] = useState<string | null>(activity.background_id ?? null);
  useEffect(() => { setLocalBackgroundId(activity.background_id ?? null); }, [activity.id, activity.background_id]);

  // Curtain drag state
  const [snapState, setSnapState] = useState<SnapState>('partial');
  const [isDragging, setIsDragging] = useState(false);
  const [dragDelta, setDragDelta] = useState(0);
  const isDraggingHeader = useRef(false);
  const dragStartY = useRef(0);
  const dragDeltaRef = useRef(0);

  const { canSendText, addCharacters } = useTextMessageLimit();
  const chatTankRef = useRef<HTMLDivElement>(null);
  const mediaFileInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingMedia, setIsUploadingMedia] = useState(false);
  const { user, isPremium } = useAuth();

  // Floating "aquarium" bubbles — see useFloatingBubbles for the full
  // rationale/behavior. floatItems must stay chronologically ordered
  // (oldest first), matching `messages`.
  const [floatingText, setFloatingText] = useChatFloating();
  const floatItems = useMemo(() => messages.map((msg) => {
    const isMedia = (msg.message_type === "gif" || msg.message_type === "image" || msg.message_type === "video") && /^https?:\/\//i.test(msg.message);
    const dense = !isMedia && isDenseText(msg.message);
    return {
      id: msg.id,
      isMedia,
      // Long text and media sit in an ordered column; only short pills float loose.
      isStatic: !floatingText || dense || isMedia,
      alignRight: msg.user_id === user?.id,
      estHeight: isMedia ? 200 : dense ? estimateTextHeight(msg.message) : undefined,
    };
  }), [messages, user?.id, floatingText]);
  const { canvasHeight, isPinned, getBubbleProps, getClickHandler, calmDown } = useFloatingBubbles(floatItems, chatTankRef);
  useStickToBottom(chatTankRef, canvasHeight);
  const headerTyping = useCollapseHeaderWhileTyping(snapState, setSnapState, 'collapsed');

  const messageIds = useMemo(() => messages.map((m) => m.id), [messages]);
  const reactionsEnabled = Boolean(user && activity.id);
  const { rows: reactionRows, toggleReaction } = useMessageReactionsForTable({
    table: "plan_message_reactions",
    realtimeChannelId: `plan-msg-reactions:${activity.id}`,
    messageIds,
    userId: user?.id,
    enabled: reactionsEnabled,
  });
  const reactionsByMessage = useMemo(
    () => aggregateReactionsByMessage(reactionRows, user?.id),
    [reactionRows, user?.id]
  );
  const { reactionBarMessageId, mobileReactionBarRef, onMessagePointerDown, onMessagePointerEnd } =
    useMessageReactionBarState(reactionsEnabled);
  const { location, mapsUrl } = useActivityVenue(activity.city, activity.activity_type);

  const chatSuggestions = useMemo(() => [
    t('chat.suggestions.whatTime', 'What time works best?'),
    t('chat.suggestions.whereMeet', 'Where should we meet?'),
    t('chat.suggestions.countMeIn', 'Count me in!'),
    t('chat.suggestions.seeYouThere', 'See you there! 👋'),
    t('chat.suggestions.runningLate', "I'm running late!"),
    t('chat.suggestions.onMyWay', 'On my way! 🏃'),
  ], [t]);

  // Co-hosts — shown as small avatars next to the creator's in the header.
  const [cohostUserIds, setCohostUserIds] = useState<string[]>([]);
  useEffect(() => {
    if (!activity.id) return;
    let cancelled = false;
    supabase
      .from("plan_cohosts")
      .select("user_id")
      .eq("activity_id", activity.id)
      .eq("status", "active")
      .then(({ data }) => {
        if (cancelled) return;
        setCohostUserIds((data ?? []).map((r: any) => r.user_id).filter(Boolean));
      });
    return () => { cancelled = true; };
  }, [activity.id]);

  // Tickets: when the host asked for them, attendees get a QR ticket here and the host a scanner.
  const [requiresTicket, setRequiresTicket] = useState(false);
  const [showTicket, setShowTicket] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  useEffect(() => {
    if (!activity.id) return;
    let cancelled = false;
    supabase
      .from("user_activities")
      .select("requires_ticket")
      .eq("id", activity.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setRequiresTicket(Boolean((data as { requires_ticket?: boolean } | null)?.requires_ticket));
      });
    return () => { cancelled = true; };
  }, [activity.id]);

  // Get unique user IDs from messages
  const userIds = useMemo(() => {
    const ids = [...new Set(messages.map((msg) => msg.user_id))];
    if (!ids.includes(activity.user_id)) ids.push(activity.user_id);
    cohostUserIds.forEach((id) => { if (!ids.includes(id)) ids.push(id); });
    return ids;
  }, [messages, activity.user_id, cohostUserIds]);

  const { profiles } = useUserProfiles(userIds);

  // Fetch messages
  useEffect(() => {
    if (!activity.id) return;

    const fetchMessages = async () => {
      const { data, error } = await supabase
        .from("plan_messages")
        .select("*")
        .eq("activity_id", activity.id)
        .order("created_at", { ascending: true });

      if (error) { console.error("Error fetching plan messages:", error); return; }
      setMessages(data || []);

      if (user?.id) {
        await supabase.from("activity_read_status").upsert({
          user_id: user.id,
          activity_type: activity.id,
          city: "plan",
          last_read_at: new Date().toISOString(),
        }, { onConflict: "user_id,activity_type,city" });
      }
    };

    fetchMessages();

    const channel = supabase
      .channel(`plan-messages-${activity.id}`)
      .on("postgres_changes", {
        event: "INSERT", schema: "public", table: "plan_messages",
        filter: `activity_id=eq.${activity.id}`,
      }, (payload) => {
        const newMessage = payload.new as PlanMessage;
        setMessages((prev) => [...prev, newMessage]);
        if (newMessage.user_id !== user?.id) playNotificationSound();
        if (user?.id) {
          supabase.from("activity_read_status").upsert({
            user_id: user.id, activity_type: activity.id, city: "plan",
            last_read_at: new Date().toISOString(),
          }, { onConflict: "user_id,activity_type,city" });
        }
      })
      .on("postgres_changes", {
        event: "DELETE", schema: "public", table: "plan_messages",
      }, (payload) => {
        setMessages((prev) => prev.filter((m) => m.id !== payload.old.id));
      })
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [activity.id, user?.id]);

  // Fetch participants with nationality + occupation
  useEffect(() => {
    if (!activity.id) return;

    const fetchParticipants = async () => {
      const { data: ownerProfile } = await supabase
        .from("profiles")
        .select("user_id, name, avatar_url, nationality, occupation")
        .eq("user_id", activity.user_id)
        .maybeSingle();

      const { data: joins } = await supabase
        .from("activity_joins")
        .select("user_id")
        .eq("activity_id", activity.id);

      const joinedIds = (joins || []).map((j) => j.user_id).filter((id) => id !== activity.user_id);
      let joinedProfiles: typeof participants = [];

      if (joinedIds.length > 0) {
        const { data: profilesData } = await supabase
          .from("profiles")
          .select("user_id, name, avatar_url, nationality, occupation")
          .in("user_id", joinedIds);
        joinedProfiles = (profilesData || []).map((p) => ({
          user_id: p.user_id,
          name: p.name ?? null,
          avatar_url: p.avatar_url ?? null,
          nationality: p.nationality ?? null,
          occupation: p.occupation ?? null,
        }));
      }

      const all: typeof participants = [];
      if (ownerProfile) {
        all.push({
          user_id: ownerProfile.user_id,
          name: ownerProfile.name ?? null,
          avatar_url: ownerProfile.avatar_url ?? null,
          nationality: ownerProfile.nationality ?? null,
          occupation: ownerProfile.occupation ?? null,
        });
      }
      all.push(...joinedProfiles);
      setParticipants(all);
    };

    fetchParticipants();
  }, [activity.id, activity.user_id]);

  // Scroll to bottom when new messages arrive. Bubbles are absolutely
  // positioned (floating), so messagesEndRef/scrollIntoView doesn't reach
  // the real bottom of the tank — drive scrollTop on the tank directly.
  const scrollToBottom = useCallback(() => {
    const tank = chatTankRef.current;
    if (tank) tank.scrollTo({ top: tank.scrollHeight, behavior: "smooth" });
  }, []);

  useLayoutEffect(() => {
    const id = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(id);
  }, [messages, scrollToBottom]);

  // Re-scroll after the on-screen keyboard finishes animating open/closed.
  useChatKeyboardScroll(scrollToBottom);

  // ── Curtain drag handlers ──────────────────────────────────────────────────

  const resolveSnap = (prev: SnapState, delta: number): SnapState => {
    if (delta < -SNAP_THRESHOLD) {
      if (prev === 'full') return 'partial';
      if (prev === 'partial') return 'collapsed';
    }
    if (delta > SNAP_THRESHOLD) {
      if (prev === 'collapsed') return 'partial';
      if (prev === 'partial') return 'full';
    }
    return prev;
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    isDraggingHeader.current = true;
    setIsDragging(true);
    dragStartY.current = e.touches[0].clientY;
    dragDeltaRef.current = 0;
    setDragDelta(0);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isDraggingHeader.current) return;
    const delta = e.touches[0].clientY - dragStartY.current;
    dragDeltaRef.current = delta;
    setDragDelta(delta);
  };

  const handleTouchEnd = () => {
    if (!isDraggingHeader.current) return;
    isDraggingHeader.current = false;
    setIsDragging(false);
    const delta = dragDeltaRef.current;
    setSnapState(prev => resolveSnap(prev, delta));
    setDragDelta(0);
    dragDeltaRef.current = 0;
  };

  const handleHeaderMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingHeader.current = true;
    setIsDragging(true);
    dragStartY.current = e.clientY;
    dragDeltaRef.current = 0;
    setDragDelta(0);

    const onMouseMove = (me: MouseEvent) => {
      if (!isDraggingHeader.current) return;
      const delta = me.clientY - dragStartY.current;
      dragDeltaRef.current = delta;
      setDragDelta(delta);
    };

    const onMouseUp = () => {
      isDraggingHeader.current = false;
      setIsDragging(false);
      const delta = dragDeltaRef.current;
      setSnapState(prev => resolveSnap(prev, delta));
      setDragDelta(0);
      dragDeltaRef.current = 0;
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  // ── Plan action handlers ───────────────────────────────────────────────────

  const handleSendMessage = async () => {
    if (!message.trim() || !user || isSending) return;

    if (!isPremium && !canSendText) {
      setShowPremiumDialog(true);
      toast.error("You've reached the 100K character limit. Upgrade to Super-Human for unlimited messaging!");
      return;
    }

    setIsSending(true);
    try {
      const { error } = await supabase.from("plan_messages").insert({
        activity_id: activity.id,
        user_id: user.id,
        message: message.trim(),
      });
      if (error) throw error;
      addCharacters(message.trim().length);
      setMessage("");
    } catch (error) {
      console.error("Error sending message:", error);
      toast.error("Failed to send message");
    } finally {
      setIsSending(false);
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    const { error } = await supabase.from("plan_messages").delete().eq("id", messageId);
    if (error) toast.error("Failed to delete message");
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSendMessage(); }
  };

  const handleGifSelect = async (url: string) => {
    if (!user || isSending) return;
    const trimmed = url.trim();
    if (!/^https?:\/\//i.test(trimmed)) return;

    if (!isPremium && !canSendText) {
      setShowPremiumDialog(true);
      toast.error("You've reached the 100K character limit. Upgrade to Super-Human for unlimited messaging!");
      throw new Error("Character limit reached");
    }

    setIsSending(true);
    try {
      const { error } = await supabase.from("plan_messages").insert({
        activity_id: activity.id, user_id: user.id, message: trimmed, message_type: "gif",
      });
      if (error) throw error;
    } catch (error) {
      console.error("Error sending GIF:", error);
      toast.error("Failed to send GIF");
      throw error;
    } finally {
      setIsSending(false);
    }
  };

  const handleMediaFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    if (e.target) e.target.value = "";

    if (file.size > CHAT_MEDIA_MAX_SIZE_MB * 1024 * 1024) {
      toast.error(`File too large. Maximum size is ${CHAT_MEDIA_MAX_SIZE_MB}MB.`);
      return;
    }

    const mediaType = getMediaMessageType(file);
    setIsUploadingMedia(true);
    try {
      const publicUrl = await uploadChatMedia(file, user.id);
      const { error } = await supabase.from("plan_messages").insert({
        activity_id: activity.id,
        user_id: user.id,
        message: publicUrl,
        message_type: mediaType,
      });
      if (error) throw error;
    } catch (err) {
      console.error("Error uploading media:", err);
      toast.error(err instanceof ContentBlockedError ? err.reason : "Failed to send media");
    } finally {
      setIsUploadingMedia(false);
    }
  }, [user, activity.id]);

  // Standing Dinner/Brunch slots have a user_id too (whoever's join happened
  // to spin that slot up), but that's not a real creator — Edit/Background/
  // Delete should only ever show for a plan the user actually made.
  const isCreator = user?.id === activity.user_id && !activity.is_auto_generated;

  const sharingLocationRef = useRef(false);
  const handleShareLocation = useCallback(async () => {
    if (!user) return;
    if (sharingLocationRef.current) return; // ignore double taps
    sharingLocationRef.current = true;
    try {
      const pos = await getCurrentLatLng();
      const { error } = await supabase.from("plan_messages").insert({
        activity_id: activity.id, user_id: user.id, message: encodeLocation(pos), message_type: "location",
      });
      if (error) throw error;
    } catch (err) {
      console.error("Share location failed:", err);
      toast.error("Couldn't get your location. Check location permission and try again.");
    } finally {
      sharingLocationRef.current = false;
    }
  }, [user, activity.id]);

  const creatorProfile = profiles[activity.user_id];
  // The host and any active co-host can scan tickets at the door (the server checks the same thing).
  const canScanTickets = isCreator || (!!user && cohostUserIds.includes(user.id));
  const sharePlan: SharePlan = {
    id: activity.id,
    activity_type: activity.activity_type,
    city: activity.city,
    scheduled_for: activity.scheduled_for,
    note: activity.note,
    creator_name: creatorProfile?.name || undefined,
    creator_avatar: creatorProfile?.avatar_url || undefined,
    background_id: localBackgroundId,
  };

  const planDateLabel = (() => {
    const d = activity.scheduled_for ? parseDbDate(activity.scheduled_for) : null;
    if (!d || isNaN(d.getTime())) return null;
    const today = new Date();
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
    const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
    if (d.toDateString() === today.toDateString()) return t('common.today', 'Today');
    if (d.toDateString() === yesterday.toDateString()) return t('common.yesterday', 'Yesterday');
    if (d.toDateString() === tomorrow.toDateString()) return t('common.tomorrow', 'Tomorrow');
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  })();

  const planEmoji = getActivityEmoji(activity.activity_type);
  const planTitle = activity.note
    ? activity.note
    : activity.is_quick_post
    ? ""
    : getActivityLabel(activity.activity_type) || t('plans.untitledPlan', 'Untitled Plan');

  // Curtain live height
  const baseHeight = SNAP_HEIGHTS[snapState];
  const liveHeaderHeight = isDragging
    ? Math.max(SNAP_HEIGHTS.collapsed, Math.min(SNAP_HEIGHTS.full, baseHeight + dragDelta))
    : baseHeight;

  // Exclude the plan creator from the avatar/occupation pills
  const otherParticipants = participants.filter(p => p.user_id !== activity.user_id);

  // Header background: a chosen preset replaces the default purple gradient,
  // full width, regardless of promo media — the header only ever shows a
  // small 64px avatar/video circle on top of it either way, so there's no
  // full-bleed photo for a split to protect.
  const selectedBackground = resolvePlanBackground(localBackgroundId, Boolean(activity.promo_video_url || activity.promo_image_url));
  const whiteHeader = localBackgroundId === NO_BACKGROUND_ID;
  const DEFAULT_HEADER_GRADIENT = "linear-gradient(135deg, #0ea5e9 0%, #2563eb 35%, #14b8a6 70%, #22c55e 100%)";
  const headerBackgroundStyle = selectedBackground
    ? getBackgroundStyle(selectedBackground)
    : whiteHeader
    ? { background: "#FFFFFF" }
    : { background: DEFAULT_HEADER_GRADIENT };

  // Illustration presets are white-background line art — the white/frosted
  // text and pills below were designed against a colorful gradient and go
  // near-invisible on white, so flip everything to dark when one's active.
  const isLightHeaderBackground = Boolean(selectedBackground?.image) || whiteHeader;
  const headerTextClass = isLightHeaderBackground ? "text-black" : "text-white";
  const headerTextMutedClass = isLightHeaderBackground ? "text-black/70" : "text-white/90";
  const headerTextFaintClass = isLightHeaderBackground ? "text-black/60" : "text-white/70";
  const headerIconClass = isLightHeaderBackground ? "text-black/70 hover:text-black" : "text-white/80 hover:text-white";
  const headerAvatarRingClass = isLightHeaderBackground ? "bg-black/5 border-black/15" : "bg-white/20 border-white/30";
  const headerAvatarFallbackClass = isLightHeaderBackground ? "bg-black/5" : "bg-white/20";
  const headerAvatarIconClass = isLightHeaderBackground ? "text-black/50" : "text-white/70";
  // Frosted pill style shared by the avatar + occupation pills
  const headerPillStyle: React.CSSProperties = isLightHeaderBackground
    ? { background: 'rgba(0,0,0,0.06)', border: '1px solid rgba(0,0,0,0.12)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderRadius: 999 }
    : { background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.3)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderRadius: 999 };
  const headerMenuTriggerClass = isLightHeaderBackground ? "p-2 rounded-full hover:bg-black/10 transition-colors" : "p-2 rounded-full hover:bg-white/20 transition-colors";
  const headerMenuIconClass = isLightHeaderBackground ? "w-5 h-5 text-black/70" : "w-5 h-5 text-white/80";

  return (
    <div className="fixed inset-0 flex flex-col bg-[hsl(50,40%,92%)] z-50 pt-[env(safe-area-inset-top)]">

      {/* ── COLLAPSIBLE HEADER CURTAIN ────────────────────────────────────── */}
      <div
        className="relative z-30 shrink-0 overflow-hidden"
        style={{
          height: liveHeaderHeight,
          transition: isDragging ? 'none' : 'height 0.3s ease',
          ...headerBackgroundStyle,
        }}
      >
        {/* Full expanded content — fades out when collapsed */}
        <div
          style={{
            opacity: snapState === 'collapsed' ? 0 : 1,
            transition: 'opacity 0.2s ease',
            pointerEvents: snapState === 'collapsed' ? 'none' : 'auto',
          }}
        >
          {/* Back + menu — absolutely pinned so they don't participate in flow */}
          <div className="absolute top-0 left-0 right-0 flex items-center justify-between px-4 py-4 z-10">
            <MinimalBackButton
              onClick={onBack}
              className={cn("shrink-0", headerIconClass)}
              aria-label={t('common.back', 'Back')}
              iconClassName="w-6 h-6"
            />
            <div className="flex items-center gap-1">
              {requiresTicket && canScanTickets && (
                <button
                  type="button"
                  onClick={() => setShowScanner(true)}
                  aria-label={t('ticket.scan.title', 'Scan tickets')}
                  className={headerMenuTriggerClass}
                >
                  <ScanLine className={headerMenuIconClass} />
                </button>
              )}
              {requiresTicket && !isCreator && (
                <button
                  type="button"
                  onClick={() => setShowTicket(true)}
                  aria-label={t('ticket.title', 'Your ticket')}
                  className={headerMenuTriggerClass}
                >
                  <Ticket className={headerMenuIconClass} />
                </button>
              )}
              <PlanOptionsMenu
                activity={activity}
                isCreator={isCreator}
                otherParticipantsCount={otherParticipants.length}
                isPaidPlan={getPriceValue(activity.price_amount) > 0}
                onDeleted={onBack}
                onLeft={onBack}
                onBackgroundChange={setLocalBackgroundId}
                onShareLocation={handleShareLocation}
                floatingText={floatingText}
                onToggleFloatingText={() => setFloatingText(!floatingText)}
                triggerClassName={headerMenuTriggerClass}
                iconClassName={headerMenuIconClass}
              />
            </div>
          </div>

          {/* Content column — normal flow, top to bottom, no overlap */}
          <div className="flex flex-col items-center px-4 pb-4" style={{ paddingTop: 64 }}>
            {/* 1. Creator video / avatar / emoji, plus co-host avatars */}
            <div className="flex items-center justify-center">
              <button
                type="button"
                onClick={() => {
                  if (activity.promo_video_url) { setVideoFullscreen(true); return; }
                  setSelectedUserProfile({
                    userId: activity.user_id,
                    userName: creatorProfile?.name || null,
                    avatarUrl: creatorProfile?.avatar_url || null,
                  });
                }}
                className={cn("w-16 h-16 rounded-full border overflow-hidden flex items-center justify-center shadow-sm focus:outline-none shrink-0", headerAvatarRingClass)}
              >
                {activity.promo_video_url ? (
                  <video
                    src={activity.promo_video_url}
                    autoPlay
                    muted
                    loop
                    playsInline
                    className="w-full h-full object-cover"
                  />
                ) : creatorProfile?.avatar_url ? (
                  <Avatar className="w-full h-full rounded-full">
                    <AvatarImage src={getDisplayAvatarUrl(creatorProfile.avatar_url)} alt={creatorProfile?.name || "Creator"} className="object-cover" />
                    <AvatarFallback className={cn("flex items-center justify-center", headerAvatarFallbackClass)}>
                      <span className="text-4xl">{planEmoji}</span>
                    </AvatarFallback>
                  </Avatar>
                ) : (
                  <span className="text-4xl">{planEmoji}</span>
                )}
              </button>
              {cohostUserIds.slice(0, 5).map((cohostId) => {
                const cohostProfile = profiles[cohostId];
                return (
                  <button
                    key={cohostId}
                    type="button"
                    onClick={() => setSelectedUserProfile({
                      userId: cohostId,
                      userName: cohostProfile?.name || null,
                      avatarUrl: cohostProfile?.avatar_url || null,
                    })}
                    className={cn("w-10 h-10 rounded-full border overflow-hidden flex items-center justify-center shadow-sm focus:outline-none shrink-0", headerAvatarRingClass)}
                    style={{ marginLeft: -12 }}
                  >
                    {cohostProfile?.avatar_url ? (
                      <img
                        src={getDisplayAvatarUrl(cohostProfile.avatar_url)}
                        alt={cohostProfile?.name || "Co-host"}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className={cn("text-base font-bold", headerTextClass)}>
                        {(cohostProfile?.name || "?").charAt(0).toUpperCase()}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* 2. Plan title */}
            <h1 className={cn("text-base font-bold text-center leading-tight mt-2", headerTextClass)}>{planTitle}</h1>

            {/* 3. Date label */}
            {planDateLabel && <p className={cn("text-sm font-semibold mt-1", headerTextMutedClass)}>{planDateLabel}</p>}

            {/* 4. Avatar pill */}
            <div className="flex justify-center w-full mt-4">
              {otherParticipants.length === 0 ? (
                <div style={{ ...headerPillStyle, padding: '10px 20px' }}>
                  <p className={cn("text-xs", headerTextFaintClass)}>You're the first one here!</p>
                </div>
              ) : (
                <button
                  onClick={() => setShowParticipantsDialog(true)}
                  className="flex items-center gap-2"
                  style={{ ...headerPillStyle, padding: '10px 20px' }}
                >
                  {otherParticipants.map((p) => (
                    <Avatar key={p.user_id} className={cn("w-8 h-8 rounded-full border shrink-0", headerAvatarRingClass)}>
                      <AvatarImage src={getDisplayAvatarUrl(p.avatar_url)} alt={p.name || t('chat.shaker', 'Shaker')} className="object-cover" />
                      <AvatarFallback className={cn("flex items-center justify-center", headerAvatarFallbackClass)}>
                        <User className={cn("w-3.5 h-3.5", headerAvatarIconClass)} />
                      </AvatarFallback>
                    </Avatar>
                  ))}
                </button>
              )}
            </div>

            {/* 5. Occupation pill — clipped by overflow:hidden in PARTIAL, visible in FULL */}
            {otherParticipants.some(p => p.occupation || p.nationality) && (
              <div className="flex justify-center w-full mt-3">
                <div
                  className="flex flex-col gap-1"
                  style={{ ...headerPillStyle, padding: '10px 20px' }}
                >
                  {otherParticipants
                    .filter(p => p.occupation || p.nationality)
                    .map((p) => (
                      <p key={p.user_id} className={cn("text-xs leading-snug text-center whitespace-nowrap", headerTextMutedClass)}>
                        {p.name || 'Shaker'}
                        {p.nationality ? ` ${getNationalityFlag(p.nationality)}` : ''}
                        {p.occupation ? ` · ${p.occupation}` : ''}
                      </p>
                    ))
                  }
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Collapsed thin bar — shown when header is collapsed */}
        <div
          className="absolute inset-0 flex items-center justify-between px-4"
          style={{
            opacity: snapState === 'collapsed' ? 1 : 0,
            transition: 'opacity 0.2s ease',
            pointerEvents: snapState === 'collapsed' ? 'auto' : 'none',
          }}
        >
          <MinimalBackButton
            onClick={onBack}
            className={cn("shrink-0", headerIconClass)}
            aria-label="Back"
            iconClassName="w-5 h-5"
          />
          <span className={cn("flex items-center gap-1.5 text-sm font-bold", headerTextClass)}>
            <span className="text-base">{planEmoji}</span>
            {planTitle}
          </span>
          <PlanOptionsMenu
            activity={activity}
            isCreator={isCreator}
            otherParticipantsCount={otherParticipants.length}
            isPaidPlan={getPriceValue(activity.price_amount) > 0}
            onDeleted={onBack}
            onLeft={onBack}
            onBackgroundChange={setLocalBackgroundId}
            onShareLocation={handleShareLocation}
            floatingText={floatingText}
            onToggleFloatingText={() => setFloatingText(!floatingText)}
            triggerClassName={headerMenuTriggerClass}
            iconClassName={headerMenuIconClass}
          />
        </div>
      </div>

      {/* ── DRAG HANDLE PILL ─────────────────────────────────────────────────── */}
      <div
        className="flex items-center justify-center bg-[hsl(50,40%,92%)] shrink-0 select-none"
        style={{ height: 28, cursor: isDragging ? 'grabbing' : 'grab' }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleHeaderMouseDown}
      >
        <div className="h-1 w-10 rounded-full bg-gray-400/50" />
      </div>

      {/* ── CHAT MESSAGES — floats and bounces until tapped, which pins it in
           place and reveals who sent it + when. Scroll up for the rest of
           the conversation, still floating higher up in the tank. ── */}
      {webInfo?.web && (
        <div className="relative z-20 mx-3 mt-2 shrink-0 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="min-w-0 flex-1 text-xs leading-snug">
              <p>{t("chat.webEventNotice", "Joining this group chat does not guarantee access to the event. If the event needs an official ticket or a guest list, check the event's official link.")}</p>
              {webInfo.url && (
                <button
                  type="button"
                  onClick={() => { if (Capacitor.isNativePlatform()) void Browser.open({ url: webInfo.url! }); else window.open(webInfo.url!, "_blank", "noopener,noreferrer"); }}
                  className="mt-1.5 font-semibold underline"
                >
                  {t("chat.webEventLink", "Open the official event page")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="relative flex-1 min-h-0 overflow-x-hidden overflow-y-auto px-4 pb-24 pt-2" ref={chatTankRef}>
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground/50">
            <p className="text-center text-sm">
              {t('chat.startPlanning', 'Start planning!')}<br />
              {t('chat.coordinateWithOthers', 'Coordinate with others joining this plan.')}
            </p>
          </div>
        ) : (
          <div
            className="relative"
            style={{ height: canvasHeight }}
            onClick={(e) => { if (e.target === e.currentTarget) calmDown(); }}
          >
          {messages.map((msg) => {
            const isOwnMessage = msg.user_id === user?.id;
            const profile = profiles[msg.user_id];
            const displayName = isOwnMessage ? t('chat.you', 'You') : profile?.name || t('chat.shaker', 'Shaker');
            const avatarUrl = profile?.avatar_url;
            const msgReactions = reactionsByMessage[msg.id];
            const reactionChips = msgReactions ? sortedReactionEntries(msgReactions) : [];
            const isLocation = msg.message_type === "location";
            const isGif = (msg.message_type ?? "text") === "gif" && /^https?:\/\//i.test(msg.message);
            const isImage = msg.message_type === "image" && /^https?:\/\//i.test(msg.message);
            const isVideo = msg.message_type === "video" && /^https?:\/\//i.test(msg.message);
            const pinned = isPinned(msg.id);
            const { style: floatStyle, ...floatProps } = getBubbleProps(msg.id);

            return (
              <div
                key={msg.id}
                {...floatProps}
                className={`group flex items-end gap-3 ${isOwnMessage ? "flex-row-reverse" : ""}`}
                style={{ ...floatStyle, zIndex: pinned ? 10 : 1 }}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (!isOwnMessage) {
                      setSelectedUserProfile({ userId: msg.user_id, userName: profile?.name || null, avatarUrl: profile?.avatar_url || null });
                    }
                  }}
                  className="w-8 h-8 shrink-0 rounded-full overflow-hidden border border-border"
                  disabled={isOwnMessage}
                >
                  <Avatar className="w-full h-full rounded-full bg-muted">
                    <AvatarImage src={getDisplayAvatarUrl(avatarUrl)} alt={displayName} className="object-cover" />
                    <AvatarFallback className="bg-muted flex items-center justify-center">
                      <User className="w-4 h-4 text-muted-foreground" />
                    </AvatarFallback>
                  </Avatar>
                </button>
                <div className={`w-fit min-w-0 max-w-[min(70vw,300px)] ${isGif || isImage || isVideo || isLocation ? "shrink-0 overflow-visible" : ""} ${isOwnMessage ? "text-right" : "text-left"}`}>
                  <MessageBubbleReactions
                    variant="light"
                    isOwn={isOwnMessage}
                    messageId={msg.id}
                    enabled={reactionsEnabled}
                    reactionBarMessageId={reactionBarMessageId}
                    mobileReactionBarRef={mobileReactionBarRef}
                    reactionChips={reactionChips}
                    onToggleReaction={toggleReaction}
                    onPointerDown={onMessagePointerDown(msg.id)}
                    onPointerUp={onMessagePointerEnd}
                    onPointerCancel={onMessagePointerEnd}
                    onPointerLeave={onMessagePointerEnd}
                    onClick={() => {
                      // A long-press that opened the reaction bar still fires a
                      // trailing click when the finger lifts — reactionBarMessageId
                      // is set (synchronously, during the hold) before that click
                      // fires, so this reliably tells the two gestures apart
                      // without needing to touch the shared reaction-bar hook.
                      if (reactionBarMessageId === msg.id) return;
                      getClickHandler(msg.id)();
                    }}
                    header={
                      pinned ? (
                        <div className={`flex items-baseline gap-2 ${isOwnMessage ? "justify-end" : "justify-start"}`}>
                          <button
                            type="button"
                            className={`font-semibold text-sm text-black ${!isOwnMessage ? "hover:underline cursor-pointer" : ""}`}
                            onClick={(e) => {
                              if (!isOwnMessage) {
                                e.stopPropagation();
                                setSelectedUserProfile({ userId: msg.user_id, userName: profile?.name || null, avatarUrl: profile?.avatar_url || null });
                              }
                            }}
                            disabled={isOwnMessage}
                          >
                            {displayName}
                          </button>
                          <span className="text-xs text-muted-foreground">
                            {format(new Date(msg.created_at), "h:mm a")}
                          </span>
                        </div>
                      ) : undefined
                    }
                  >
                    <div className={`flex items-center gap-1 ${isOwnMessage ? "flex-row-reverse" : ""}`}>
                      {isLocation ? (
                        <LocationBubble message={msg.message} />
                      ) : isGif ? (
                        <InlineChatGif
                          src={msg.message}
                          variant="light"
                          onLoad={scrollToBottom}
                        />
                      ) : isImage ? (
                        <img
                          src={msg.message}
                          alt="shared image"
                          className="rounded-2xl max-w-[260px] w-full object-cover"
                          onLoad={scrollToBottom}
                        />
                      ) : isVideo ? (
                        <video
                          src={msg.message}
                          controls
                          playsInline
                          preload="metadata"
                          className="rounded-2xl max-w-[260px] w-full bg-black/30"
                          onLoadedMetadata={scrollToBottom}
                        />
                      ) : (
                        <div
                          className="text-sm px-3 py-2 inline-block"
                          style={isOwnMessage ? {
                            background: "rgba(139, 92, 246, 0.55)",
                            backdropFilter: "blur(12px)",
                            WebkitBackdropFilter: "blur(12px)",
                            border: "1px solid rgba(255,255,255,0.3)",
                            borderRadius: "18px 18px 4px 18px",
                            color: "white",
                          } : {
                            background: "rgba(0,0,0,0.06)",
                            border: "1px solid rgba(0,0,0,0.08)",
                            borderRadius: "18px 18px 18px 4px",
                            color: "#111",
                          }}
                        >
                          <span>{msg.message}</span>
                        </div>
                      )}
                      {isOwnMessage && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleDeleteMessage(msg.id); }}
                          className="opacity-0 group-hover:opacity-100 p-1 text-muted-foreground hover:text-destructive transition-all"
                          title="Delete message"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </MessageBubbleReactions>
                </div>
              </div>
            );
          })}
          </div>
        )}
      </div>

      {/* Quick suggestions */}
      {user && !message.trim() && (
        <div className="px-4 pb-2 overflow-x-auto scrollbar-hide">
          <div className="flex gap-2 w-max">
            {chatSuggestions.map((suggestion) => (
              <button
                key={suggestion}
                onClick={() => setMessage(suggestion)}
                className="text-xs px-3 py-1.5 rounded-full bg-blue-500/10 text-blue-600 hover:bg-blue-500/20 transition-colors border border-blue-500/20 whitespace-nowrap shrink-0"
              >
                {suggestion}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Hidden file input for media upload */}
      <input
        ref={mediaFileInputRef}
        type="file"
        accept="video/*,image/*"
        className="hidden"
        onChange={handleMediaFileSelect}
      />

      {/* Input area */}
      <div className="p-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 h-9 w-9 text-black/60 hover:text-black hover:bg-black/5"
            onClick={() => setGiphyPickerOpen(true)}
            disabled={!user || isSending || isUploadingMedia || giphyPickerOpen}
            aria-label="GIFs"
            title="GIFs"
          >
            <Images className="w-5 h-5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="shrink-0 h-9 w-9 text-black/60 hover:text-black hover:bg-black/5"
            onClick={() => mediaFileInputRef.current?.click()}
            disabled={!user || isSending || isUploadingMedia || giphyPickerOpen}
            aria-label="Attach photo or video"
            title="Photo/Video"
          >
            {isUploadingMedia ? <LoadingSpinner size="sm" /> : <Camera className="w-5 h-5" />}
          </Button>
          <Input
            placeholder={user ? (canSendText ? t('chat.typeMessage', 'Type a message...') : t('chat.characterLimitReached', 'Character limit reached')) : t('chat.signInToChat', 'Sign in to chat')}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyPress={handleKeyPress}
            onFocus={headerTyping.onFocus}
            onBlur={headerTyping.onBlur}
            disabled={!user || (!isPremium && !canSendText) || giphyPickerOpen || isUploadingMedia}
            className="flex-1 bg-blue-500/10 border-blue-500/30 focus-visible:ring-blue-500/50 text-black placeholder:text-black/50"
          />
          <Button onClick={handleSendMessage} disabled={!message.trim() || isSending || isUploadingMedia || !user || giphyPickerOpen} variant="shake">
            {isSending ? <LoadingSpinner size="sm" /> : <Send className="w-4 h-4" />}
          </Button>
        </div>
      </div>

      {user ? (
        <EventChatGiphyPickerModal
          open={giphyPickerOpen}
          onOpenChange={setGiphyPickerOpen}
          onGifSelect={handleGifSelect}
        />
      ) : null}

      {selectedUserProfile && (
        <UserProfileDialog
          open={!!selectedUserProfile}
          onOpenChange={() => setSelectedUserProfile(null)}
          userId={selectedUserProfile.userId}
          userName={selectedUserProfile.userName}
          avatarUrl={selectedUserProfile.avatarUrl}
        />
      )}

      <PlanParticipantsDialog
        open={showParticipantsDialog}
        onOpenChange={setShowParticipantsDialog}
        activity={activity}
        onViewProfile={(userId, userName, avatarUrl) => {
          setShowParticipantsDialog(false);
          setSelectedUserProfile({ userId, userName, avatarUrl });
        }}
      />

      <PremiumDialog open={showPremiumDialog} onOpenChange={setShowPremiumDialog} />
      {showTicket && <TicketSheet plan={sharePlan} onClose={() => setShowTicket(false)} />}
      {showScanner && <TicketScannerSheet plan={sharePlan} onClose={() => setShowScanner(false)} />}

      {/* Fullscreen video overlay */}
      {videoFullscreen && activity.promo_video_url && (
        <div
          className="fixed inset-0 z-[60] bg-black flex items-center justify-center"
          onClick={() => setVideoFullscreen(false)}
        >
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); setVideoFullscreen(false); }}
            className="absolute left-4 flex items-center justify-center w-10 h-10 rounded-full bg-white/20 text-white"
            style={{ top: "calc(env(safe-area-inset-top, 0px) + 1rem)" }}
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
          <video
            src={activity.promo_video_url}
            autoPlay
            loop
            playsInline
            controls
            onClick={(e) => e.stopPropagation()}
            className="w-full h-full object-contain"
          />
        </div>
      )}
    </div>
  );
}
