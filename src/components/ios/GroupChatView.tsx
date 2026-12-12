import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Send, BellOff, Bell, LogOut, Trash2, Plane, Images, MapPin, Wind } from "lucide-react";
import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from "react";
import { useMessageReactionsForTable } from "@/hooks/useMessageReactionsForTable";
import { useMessageReactionBarState } from "@/hooks/useMessageReactionBarState";
import { MessageBubbleReactions } from "@/components/chat/MessageBubbleReactions";
import { aggregateReactionsByMessage, sortedReactionEntries } from "@/lib/eventChatReactions";
import { MinimalBackButton } from "@/components/MinimalBackButton";
import { format } from "date-fns";
import { parseDbDate } from "@/lib/date-utils";
import { EventCountdown } from "@/components/ios/EventCountdown";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useUserProfiles } from "@/hooks/useUserProfiles";
import { useActivityMute } from "@/hooks/useActivityMute";
import { useActivityJoins } from "@/hooks/useActivityJoins";
import { toast } from "@/lib/app-toast";
import { MAX_GROUP_CAPACITY } from "@/lib/activityGroups";
import { playNotificationSound } from "@/lib/notification-sound";
import { PremiumDialog } from "@/components/PremiumDialog";
import { UserProfileDialog } from "@/components/UserProfileDialog";
import { ParticipantsListDialog } from "@/components/ParticipantsListDialog";
import { useActivityVenue } from "@/contexts/VenueContext";
import { useTextMessageLimit } from "@/hooks/useTextMessageLimit";
import { LoadingSpinner } from "../LoadingSpinner";
import { ACTIVITY_TYPES, getActivityById, getActivityLabel, getChatWindowStart, hasEventEnded } from "@/data/activityTypes";
import { useTranslation } from "react-i18next";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { EventChatGiphyPickerModal } from "@/components/eventChat/EventChatGiphyPickerModal";
import { InlineChatGif } from "@/components/chat/InlineChatGif";
import { getNationalityFlag } from "@/data/countryCodes";
import { useChatKeyboardScroll } from "@/hooks/useChatKeyboardScroll";
import { LocationBubble } from "@/components/LocationBubble";
import { ChatMoreMenu } from "@/components/ChatMoreMenu";
import { useChatFloating } from "@/hooks/useChatFloating";
import { useStickToBottom } from "@/hooks/useStickToBottom";
import { useCollapseHeaderWhileTyping } from "@/hooks/useCollapseHeaderWhileTyping";
import { getCurrentLatLng, encodeLocation } from "@/lib/location";
import { useFloatingBubbles, isDenseText, estimateTextHeight } from "@/hooks/useFloatingBubbles";

interface GroupChatViewProps {
  activityType: string;
  city: string;
  homeCity?: string;
  onBack: () => void;
  attendeeCount?: number;
  eventDate?: string | null;
  activityId?: string | null;
}

interface Message {
  id: string;
  user_id: string;
  activity_type: string;
  city: string;
  message: string;
  message_type?: string | null;
  created_at: string;
}

const defaultSuggestions = [
    "Where should we meet?",
  "Count me in!",
  "See you there! 👋",
  "I'm running late!",
  "On my way! 🏃",
];

const chatSuggestions: Record<string, string[]> = {
  lunch: defaultSuggestions,
  dinner: [
    "What cuisine are we feeling?",
    "Should we make a reservation?",
    "Count me in!",
    "See you there! 👋",
    "I'm running late!",
    "Where should we meet?",
  ],
  drinks: [
    "Who's ready for happy hour? 🍻",
    "What time are we meeting up?",
    "Any bar suggestions?",
    "Count me in!",
    "See you there! 👋",
    "I'm running late!",
    "On my way! 🏃",
  ],
  surf: [
    "What's the wave forecast? 🌊",
    "Which beach are we hitting?",
    "Count me in!",
    "See you there! 👋",
    "On my way! 🏃",
  ],
  run: [
    "What pace are we thinking? 🏃",
    "Where's the starting point?",
    "Count me in!",
    "See you there! 👋",
    "On my way!",
  ],
  "co-working": [
    "Which cafe/space are we at? ☕",
    "What time are we starting?",
    "Count me in!",
    "See you there! 👋",
    "On my way! 💻",
  ],
  sunset: [
    "Best spot for sunset views? 🌅",
    "What time should we meet?",
    "Count me in!",
    "See you there! 👋",
  ],
  dance: [
    "Which club are we hitting? 💃",
    "What time does it start?",
    "Count me in!",
    "See you there! 👋",
  ],
};

// Helper: detect video avatar URLs (status videos stored as mp4/mov/webm or via /videos/ path)
function isVideoUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  return (
    lower.endsWith('.mp4') ||
    lower.endsWith('.mov') ||
    lower.endsWith('.webm') ||
    lower.includes('/videos/') ||
    lower.includes('video')
  );
}

// Avatar that renders a <video> for video status URLs and an <img> with initial fallback otherwise
function ParticipantAvatar({
  avatarUrl,
  name,
  className = "w-8 h-8",
}: {
  avatarUrl: string | null | undefined;
  name: string | null | undefined;
  className?: string;
}) {
  const displayUrl = getDisplayAvatarUrl(avatarUrl);
  const initial = (name || 'S')[0].toUpperCase();
  const containerClass = `${className} rounded-full border border-gray-200 shrink-0 overflow-hidden flex items-center justify-center bg-gray-100`;

  if (displayUrl && isVideoUrl(avatarUrl)) {
    return (
      <div className={containerClass}>
        <video
          src={displayUrl}
          autoPlay
          muted
          loop
          playsInline
          className="w-full h-full object-cover rounded-full"
        />
      </div>
    );
  }

  if (displayUrl) {
    return (
      <div className={containerClass}>
        <img
          src={displayUrl}
          alt={name || 'Shaker'}
          className="w-full h-full object-cover rounded-full"
          onError={(e) => {
            const img = e.currentTarget;
            img.style.display = 'none';
            const parent = img.parentElement;
            if (parent) {
              parent.style.background = '#7c5cfc';
              parent.style.color = 'white';
              parent.style.fontSize = '13px';
              parent.style.fontWeight = '600';
              parent.textContent = initial;
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className={containerClass} style={{ background: '#7c5cfc', color: 'white', fontSize: '13px', fontWeight: '600' }}>
      {initial}
    </div>
  );
}

// Curtain snap positions — three states
type SnapState = 'collapsed' | 'partial' | 'full';
const SNAP_HEIGHTS: Record<SnapState, number> = { collapsed: 88, partial: 380, full: 560 };
const SNAP_THRESHOLD = 40;

export function GroupChatView({
  activityType,
  city,
  homeCity,
  onBack,
  attendeeCount = 0,
  eventDate,
  activityId,
}: GroupChatViewProps) {
  const isCrossCity = homeCity && city !== homeCity;
  const [message, setMessage] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [showPremiumDialog, setShowPremiumDialog] = useState(false);
  const [giphyPickerOpen, setGiphyPickerOpen] = useState(false);
  const [showParticipantsList, setShowParticipantsList] = useState(false);
  const [selectedUserProfile, setSelectedUserProfile] = useState<{
    userId: string;
    userName: string | null;
    avatarUrl: string | null;
  } | null>(null);
  const [participants, setParticipants] = useState<{ user_id: string; name: string | null; avatar_url: string | null; nationality: string | null; occupation: string | null; interests: string[] | null }[]>([]);
  // MAX_GROUP_CAPACITY imported from @/lib/activityGroups
  const chatTankRef = useRef<HTMLDivElement>(null);
  const prevParticipantsRef = useRef<typeof participants>([]);


  // Curtain drag state
  const [snapState, setSnapState] = useState<SnapState>('partial');
  const [isDragging, setIsDragging] = useState(false);
  const [dragDelta, setDragDelta] = useState(0);
  const isDraggingHeader = useRef(false);
  const dragStartY = useRef(0);
  const dragDeltaRef = useRef(0);

  const { user, isPremium } = useAuth();

  // Floating "aquarium" bubbles — see useFloatingBubbles for the full
  // rationale/behavior. floatItems must stay chronologically ordered
  // (oldest first), matching `messages`.
  const [floatingText, setFloatingText] = useChatFloating();
  const floatItems = useMemo(() => messages.map((msg) => {
    const isMedia = msg.message_type === "location" || ((msg.message_type ?? "text") === "gif" && /^https?:\/\//i.test(msg.message));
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
  const { isMuted, toggleMute } = useActivityMute(city, activityType);
  const { leaveActivity } = useActivityJoins(city);
  const { venue: assignedVenue, location, mapsUrl } = useActivityVenue(city, activityType);
  const { t } = useTranslation();
  const floatingMenuItem = { key: "float", label: floatingText ? t('chat.floatingTextOff', 'Turn off floating text') : t('chat.floatingTextOn', 'Turn on floating text'), icon: <Wind className="w-4 h-4" />, onSelect: () => setFloatingText(!floatingText) };

  // Declared early so hooks below can reference them in dep arrays without TDZ
  const title = getActivityLabel(activityType);
  const activityMeta = getActivityById(activityType);

  const { canSendText, addCharacters } = useTextMessageLimit();

  const messageIds = useMemo(() => messages.map((msg) => msg.id), [messages]);
  const reactionsEnabled = Boolean(user && activityType && city);
  const { rows: reactionRows, toggleReaction } = useMessageReactionsForTable({
    table: "activity_message_reactions",
    realtimeChannelId: `activity-msg-reactions:${activityType}:${city}`,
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

  // Get unique user IDs from messages for profile fetching (include current user)
  const userIds = useMemo(() => {
    const ids = new Set(messages.map((msg) => msg.user_id));
    if (user?.id) ids.add(user.id);
    return [...ids];
  }, [messages, user?.id]);

  const { profiles } = useUserProfiles(userIds);

  const [ownProfile, setOwnProfile] = useState<{ name: string | null; avatar_url: string | null } | null>(null);
  useEffect(() => {
    if (!user) return;
    supabase.from("profiles").select("name, avatar_url").eq("user_id", user.id).maybeSingle()
      .then(({ data }) => { if (data) setOwnProfile(data); });
  }, [user]);

  // Fetch participants
  useEffect(() => {
    const fetchParticipants = async () => {
      // Use two separate query paths to avoid Supabase query-builder reassignment
      // issues that corrupt the select list (e.g. activityType value leaking into
      // select columns → 400 "column does not exist").
      let joinRows: { user_id: string }[] = [];

      if (activityId) {
        // Exact group match via activity_id.
        const { data } = await supabase
          .from("activity_joins")
          .select("user_id")
          .eq("activity_id", activityId);
        joinRows = data ?? [];
      } else {
        // Fall back to current-week joins for this activity type + city.
        const weekStart = new Date();
        weekStart.setDate(weekStart.getDate() - weekStart.getDay());
        weekStart.setHours(0, 0, 0, 0);
        const { data } = await supabase
          .from("activity_joins")
          .select("user_id")
          .eq("activity_type", activityType)
          .eq("city", city)
          .gte("created_at", weekStart.toISOString());
        joinRows = data ?? [];
      }

      // If no joins found but the current user IS in this group (they opened the chat),
      // show them as the sole participant rather than "You're the first one here" with 0.
      if (!joinRows.length && user?.id) {
        joinRows = [{ user_id: user.id }];
      }

      const uniqueUserIds = [...new Set(joinRows.map((j) => j.user_id))];

      const { data: profilesData } = await supabase
        .from("profiles")
        .select("user_id, name, avatar_url, nationality, occupation, interests")
        .in("user_id", uniqueUserIds);

      const participantsList = uniqueUserIds.map((userId) => {
        const profile = profilesData?.find((p) => p.user_id === userId);
        return {
          user_id: userId,
          name: profile?.name || null,
          avatar_url: profile?.avatar_url || null,
          nationality: profile?.nationality || null,
          occupation: profile?.occupation || null,
          interests: (profile as any)?.interests ?? null,
        };
      });

      setParticipants(participantsList);
    };

    fetchParticipants();
  }, [activityType, city, activityId]);

  // Notify existing participants when a new person joins
  useEffect(() => {
    const prev = prevParticipantsRef.current;
    if (participants.length > prev.length && prev.length > 0) {
      const prevIds = new Set(prev.map((p) => p.user_id));
      const newParticipant = participants.find((p) => !prevIds.has(p.user_id));
      if (newParticipant) {
        const newName = newParticipant.name || "Someone";
        void Promise.all(
          prev
            .filter((p) => p.user_id !== newParticipant.user_id)
            .map((p) =>
              supabase.functions.invoke("send-push-notification", {
                body: {
                  to_user_id: p.user_id,
                  title: `${newName} joined ${title}! 👋`,
                  body: "Say hi in the chat",
                },
              })
            )
        );
      }
    }
    prevParticipantsRef.current = participants;
  }, [participants, title]);

  // Update time every minute
  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentTime(new Date());
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  // Clear messages when activity type changes
  useEffect(() => {
    setMessages([]);
  }, [activityType, city]);

  // Fetch messages
  useEffect(() => {
    if (!activityType) return;

    const fetchMessages = async () => {
      // Dinner/Brunch/Drinks: everything said since the previous weekly event ended, so yesterday's messages are still
      // here the day of the event. Other chats keep the old "since midnight" rule.
      const windowStart = getChatWindowStart(activityType, eventDate) ?? (() => {
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        return midnight;
      })();

      const { data, error } = await supabase
        .from("activity_messages")
        .select("*")
        .eq("activity_type", activityType)
        .eq("city", city)
        .gte("created_at", windowStart.toISOString())
        .order("created_at", { ascending: true });

      if (error) {
        console.error("Error fetching messages:", error);
        return;
      }

      setMessages(data || []);
    };

    fetchMessages();

    // Subscribe to new messages
    const channel = supabase
      .channel(`activity-messages-${activityType}-${city}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "activity_messages",
          filter: `activity_type=eq.${activityType}`,
        },
        (payload) => {
          const newMessage = payload.new as Message;
          if (newMessage.city === city) {
            setMessages((prev) => [...prev, newMessage]);
            if (newMessage.user_id !== user?.id && !isMuted) {
              playNotificationSound();
            }
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "activity_messages",
        },
        (payload) => {
          setMessages((prev) => prev.filter((m) => m.id !== payload.old.id));
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [activityType, city, eventDate, user?.id, isMuted]);

  // Scroll to bottom when new messages arrive. Bubbles are absolutely
  // positioned (floating), so messagesEndRef/scrollIntoView doesn't reach
  // the real bottom of the tank — drive scrollTop on the tank directly.
  // useLayoutEffect + rAF fires after DOM update, timed with the paint cycle.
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

  // Update read status
  useEffect(() => {
    if (!user || !activityType) return;

    const updateReadStatus = async () => {
      await supabase
        .from("activity_read_status")
        .upsert({
          user_id: user.id,
          activity_type: activityType,
          city: city,
          last_read_at: new Date().toISOString(),
        }, {
          onConflict: "user_id,activity_type,city"
        });
    };

    updateReadStatus();

    // Update when leaving
    return () => {
      updateReadStatus();
    };
  }, [user, activityType, city]);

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

  // ── Message handlers ───────────────────────────────────────────────────────

  const handleSendMessage = useCallback(async () => {
    if (!user || isSending) return;

    // Check if there's something to send
    if (!message.trim()) return;

    // Check text limit for non-premium users
    if (!isPremium && !canSendText) {
      setShowPremiumDialog(true);
      return;
    }

    setIsSending(true);

    try {
      const messageText = message.trim();

      // Track character usage for free users
      if (!isPremium) {
        addCharacters(messageText.length);
      }

      const { error } = await supabase.from("activity_messages").insert({
        user_id: user.id,
        activity_type: activityType,
        city: city,
        message: messageText,
      });

      if (error) throw error;

      setMessage("");

      // Fire-and-forget push to non-muted participants
      const senderName = ownProfile?.name || "Someone";
      void (async () => {
        const { data: mutedRows } = await supabase
          .from("activity_read_status")
          .select("user_id")
          .eq("activity_type", activityType)
          .eq("city", city)
          .eq("muted", true);
        const mutedIds = new Set(mutedRows?.map((r) => r.user_id) ?? []);
        await Promise.all(
          participants
            .filter((p) => p.user_id !== user.id && !mutedIds.has(p.user_id))
            .map((p) =>
              supabase.functions.invoke("send-push-notification", {
                body: {
                  to_user_id: p.user_id,
                  title: `${senderName} in ${title}`,
                  body: messageText.slice(0, 100),
                },
              })
            )
        );
      })();
    } catch (error) {
      console.error("Error sending message:", error);
      toast.error("Failed to send message");
    } finally {
      setIsSending(false);
    }
  }, [user, isSending, message, isPremium, canSendText, activityType, city, addCharacters, participants, ownProfile, title]);

  const handleDeleteMessage = async (messageId: string) => {
    const { error } = await supabase
      .from("activity_messages")
      .delete()
      .eq("id", messageId);

    if (error) {
      toast.error("Failed to delete message");
    }
  };

  const handleLeaveActivity = async () => {
    await leaveActivity(activityType);
    toast.success("Left the activity");
    onBack();
  };

  const handleMuteToggle = async () => {
    await toggleMute();
    toast.success(isMuted ? "Notifications unmuted" : "Notifications muted");
  };

  const handleShare = async () => {
    const activityLabel = getActivityLabel(activityType);
    const activityEmoji = activityMeta?.emoji ?? "🎉";
    const dateStr = eventDate
      ? format(parseDbDate(eventDate), "EEE, d MMM")
      : format(new Date(), "EEE, d MMM");

    // Look up the nearest future activity UUID for this type + city.
    // Carousel group chats don't carry a fixed activityId in props, so we query on demand.
    // We search all active activities (not just the current user's own) because carousel
    // participants may have joined someone else's activity row.
    const { data: realActivity } = await supabase
      .from("user_activities")
      .select("id")
      .eq("activity_type", activityType)
      .eq("city", city)
      .eq("is_active", true)
      .order("scheduled_for", { ascending: false })
      .limit(1)
      .maybeSingle();

    const shareUrl = realActivity?.id
      ? `https://www.shakeapp.today/invite/${realActivity.id}`
      : "https://www.shakeapp.today";

    const shareText = `${activityEmoji} Join me for ${activityLabel} in ${city} on ${dateStr}! Let's SHAKE up our social life together.`;

    if (navigator.share) {
      try {
        await navigator.share({ title: `SHAKE - ${activityLabel} in ${city}`, text: shareText, url: shareUrl });
      } catch (err) {
        if ((err as Error).name !== "AbortError") toast.error("Failed to share");
      }
    } else {
      try {
        await navigator.clipboard.writeText(`${shareText}\n${shareUrl}`);
        toast.success("🔗 Link copied! Share it with your friends.");
      } catch {
        toast.error("Failed to copy link");
      }
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleGifSelect = useCallback(
    async (url: string) => {
      if (!user || isSending) return;
      const trimmed = url.trim();
      if (!/^https?:\/\//i.test(trimmed)) return;

      if (!isPremium && !canSendText) {
        setShowPremiumDialog(true);
        throw new Error("Character limit reached");
      }

      setIsSending(true);
      try {
        const { error } = await supabase.from("activity_messages").insert({
          user_id: user.id,
          activity_type: activityType,
          city: city,
          message: trimmed,
          message_type: "gif",
        });
        if (error) throw error;
      } catch (error) {
        console.error("Error sending GIF:", error);
        toast.error("Failed to send GIF");
        throw error;
      } finally {
        setIsSending(false);
      }
    },
    [user, isSending, isPremium, canSendText, activityType, city]
  );


  const sharingLocationRef = useRef(false);
  const handleShareLocation = useCallback(async () => {
    if (!user) return;
    if (sharingLocationRef.current) return; // ignore double taps
    sharingLocationRef.current = true;
    try {
      const pos = await getCurrentLatLng();
      const { error } = await supabase.from("activity_messages").insert({
        user_id: user.id,
        activity_type: activityType,
        city: city,
        message: encodeLocation(pos),
        message_type: "location",
      });
      if (error) throw error;
    } catch (err) {
      console.error("Share location failed:", err);
      toast.error("Couldn't get your location. Check location permission and try again.");
    } finally {
      sharingLocationRef.current = false;
    }
  }, [user, activityType, city]);

  const activityTime = activityType === "lunch" ? "12:30 PM" : activityType === "dinner" ? "7:00 PM" : activityType === "drinks" ? "8:00 PM" : activityType === "brunch" ? "11:00 AM" : activityType === "hike" ? "9:00 AM" : null;
  // Compute split header date parts (day / date / time on separate lines)
  const { headerDay, headerDateOnly } = (() => {
    if (eventDate) {
      const d = parseDbDate(eventDate);
      const today = new Date();
      const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
      // Once the event is over, "Today" would be misleading: show its weekday and date like any past day.
      const isToday = d.toDateString() === today.toDateString() && !hasEventEnded(activityType, d);
      const isTomorrow = d.toDateString() === tomorrow.toDateString();
      if (isToday) return { headerDay: "Today", headerDateOnly: null };
      if (isTomorrow) return { headerDay: "Tomorrow", headerDateOnly: null };
      return {
        headerDay: d.toLocaleDateString('en-US', { weekday: 'long' }),
        headerDateOnly: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      };
    }
    // Weekdays come from the app's own schedule (Dinner Thu, Drinks Fri, Brunch Sat), the same source the
    // countdown uses; lunch and hike have no scheduled weekday there, so they keep their old fallback.
    const defaultDay: Record<string, number> = {
      lunch: 6,
      hike: 0,
      ...Object.fromEntries(ACTIVITY_TYPES.filter((a) => a.defaultDay !== undefined).map((a) => [a.id, a.defaultDay as number])),
    };
    const targetDay = defaultDay[activityType];
    if (targetDay === undefined) return { headerDay: city, headerDateOnly: null };
    const today = new Date();
    const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
    const todayDay = today.getDay();
    let daysUntil = (targetDay - todayDay + 7) % 7;
    // Today is the event's day but it is already over: point at next week's.
    if (daysUntil === 0 && hasEventEnded(activityType, today)) daysUntil = 7;
    const next = new Date(today);
    next.setDate(today.getDate() + daysUntil);
    const isToday2 = next.toDateString() === today.toDateString();
    const isTomorrow2 = next.toDateString() === tomorrow.toDateString();
    return {
      headerDay: isToday2 ? "Today" : isTomorrow2 ? "Tomorrow" : next.toLocaleDateString('en-US', { weekday: 'long' }),
      headerDateOnly: null,
    };
  })();
  // Curtain live height: clamp between snap positions during drag
  const baseHeight = SNAP_HEIGHTS[snapState];
  const liveHeaderHeight = isDragging
    ? Math.max(SNAP_HEIGHTS.collapsed, Math.min(SNAP_HEIGHTS.full, baseHeight + dragDelta))
    : baseHeight;

  return (
    <div className="fixed inset-0 flex flex-col bg-white z-50">
      <div className="absolute inset-0 pointer-events-none z-0" style={{ background: 'radial-gradient(circle at 8% 0%, rgba(139,92,246,0.65) 0%, transparent 55%), radial-gradient(circle at 92% 18%, rgba(236,72,153,0.6) 0%, transparent 55%), radial-gradient(circle at 50% 100%, rgba(56,189,248,0.5) 0%, transparent 60%)' }} aria-hidden />
      <div className="relative z-10 flex flex-col flex-1 min-h-0">

        {/* ── COLLAPSIBLE HEADER CURTAIN ────────────────────────────────── */}
        <div
          className="relative z-30 shrink-0 overflow-hidden"
          style={{
            height: liveHeaderHeight,
            transition: isDragging ? 'none' : 'height 0.3s ease',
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
            {/* Header — centered flow layout; action buttons float as an overlay in the top corners */}
            <div
              className="relative z-30 shrink-0 border-b border-white/5 bg-transparent px-4 pb-5"
              style={{ paddingTop: 'calc(1rem + env(safe-area-inset-top))' }}
            >
              {/* Back + action buttons overlay */}
              <div
                className="absolute inset-x-0 flex items-center justify-between px-4 pointer-events-none"
                style={{ top: 'calc(0.75rem + env(safe-area-inset-top))' }}
              >
                <div className="pointer-events-auto">
                  <MinimalBackButton
                    onClick={onBack}
                    className="shrink-0 text-gray-900 hover:text-gray-700 bg-white/10 border-white/30"
                    aria-label="Back"
                    iconClassName="w-6 h-6"
                  />
                </div>
                <div className="flex items-center gap-0.5 pointer-events-auto">
                  <Button variant="ghost" size="icon" onClick={handleShare} className="shrink-0 text-gray-900 hover:text-gray-700 hover:bg-black/5 h-8 w-8" title="Invite a friend">
                    <Send className="w-4 h-4" />
                  </Button>
                  <Button variant="ghost" size="icon" onClick={handleMuteToggle} className="shrink-0 text-gray-900 hover:text-gray-700 hover:bg-black/5 h-8 w-8" title={isMuted ? "Unmute" : "Mute"}>
                    {isMuted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                  </Button>
                  <Button variant="ghost" size="icon" onClick={handleLeaveActivity} className="shrink-0 text-gray-900 hover:text-red-500 hover:bg-black/5 h-8 w-8" title="Leave">
                    <LogOut className="w-4 h-4" />
                  </Button>
                  <ChatMoreMenu items={[{ key: "loc", label: "Share location", icon: <MapPin className="w-4 h-4" />, onSelect: () => void handleShareLocation() }, floatingMenuItem]} triggerClassName="shrink-0 h-8 w-8 flex items-center justify-center rounded-md hover:bg-black/5" iconClassName="w-4 h-4 text-gray-900" />
                </div>
              </div>

              {/* Centered stacked content — drives the header height */}
              <div
                className="flex flex-col items-center gap-0.5"
                style={{ marginTop: 'calc(2.25rem + env(safe-area-inset-top))' }}
              >
                {/* Activity image / emoji */}
                <div className="w-16 h-16 rounded-full bg-gray-100 overflow-hidden flex items-center justify-center mb-1">
                  {activityMeta?.icon ? (
                    <img src={activityMeta.icon} alt={activityType} className="w-full h-full object-cover rounded-full" />
                  ) : (
                    <span className="text-4xl">{activityMeta?.emoji ?? "📍"}</span>
                  )}
                </div>

                {/* Activity name */}
                <h1 className="text-lg font-bold text-gray-900 text-center leading-tight">
                  {title}
                  {isCrossCity && (
                    <span className="ml-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 text-xs text-gray-900 rounded-full bg-white/10">
                      <Plane className="w-3 h-3" />{city}
                    </span>
                  )}
                </h1>

                {/* Day / date / time */}
                <p className="text-sm text-gray-700 leading-tight">{headerDay}</p>
                {headerDateOnly && <p className="text-sm text-gray-500 leading-tight">{headerDateOnly}</p>}
                {activityTime && <p className="text-sm text-gray-500 leading-tight">{activityTime}</p>}

                {/* Venue pill — show whenever assignedVenue is available */}
                {assignedVenue && (() => {
                  const venueUrl = assignedVenue.latitude && assignedVenue.longitude
                    ? `https://www.google.com/maps/search/?api=1&query=${assignedVenue.latitude},${assignedVenue.longitude}`
                    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${assignedVenue.name}, ${assignedVenue.address}`)}`;
                  return (
                    <div className="flex items-center justify-center gap-1.5 mt-2 min-w-0">
                      <button
                        onClick={() => { window.location.href = venueUrl; }}
                        className="text-base hover:scale-110 transition-transform shrink-0"
                        title="Open in Google Maps"
                      >
                        📍
                      </button>
                      <span className="inline-flex items-center px-3 py-1.5 bg-white text-green-600 rounded-full text-sm font-semibold border border-green-500/30 max-w-[200px] truncate">
                        {assignedVenue.name}
                      </span>
                    </div>
                  );
                })()}

                {/* Capacity indicator */}
                {(() => {
                  const memberCount = participants.length;
                  const isFull = memberCount >= MAX_GROUP_CAPACITY;
                  return (
                    <p className={`text-xs mt-1 leading-tight ${isFull ? 'text-red-400' : 'text-gray-400'}`}>
                      {isFull
                        ? `Group full · ${memberCount}/${MAX_GROUP_CAPACITY}`
                        : `${memberCount}/${MAX_GROUP_CAPACITY} joined`}
                    </p>
                  );
                })()}
              </div>
            </div>

            {/* ── AVATAR PILL — visible in PARTIAL and FULL ─────────────────── */}
            <div className="flex justify-center px-4 pt-3 pb-4">
              {participants.length === 0 ? (
                <div
                  style={{ background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.3)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderRadius: 999, padding: '10px 20px' }}
                >
                  <p className="text-xs text-white/70">You're the first one here!</p>
                </div>
              ) : (
                <button
                  onClick={() => setShowParticipantsList(true)}
                  className="flex items-center gap-2"
                  style={{ background: 'rgba(255,255,255,0.15)', border: '1px solid rgba(255,255,255,0.3)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderRadius: 999, padding: '10px 20px' }}
                >
                  {participants.map((p) => (
                    <ParticipantAvatar
                      key={p.user_id}
                      avatarUrl={p.avatar_url}
                      name={p.name}
                      className="w-8 h-8"
                    />
                  ))}
                </button>
              )}
            </div>

            {/* ── PARTICIPANT PILLS — flag / occupation only ── */}
            {participants.some(p => p.nationality || p.occupation) && (
              <div className="flex flex-wrap justify-center gap-1.5 px-4 pb-3">
                {participants
                  .filter(p => p.nationality || p.occupation)
                  .map((p) => (
                    <span
                      key={p.user_id}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-gray-200 text-gray-900 text-xs font-medium"
                    >
                      {p.nationality && <span>{getNationalityFlag(p.nationality)}</span>}
                      {p.occupation && <span>{p.occupation}</span>}
                    </span>
                  ))}
              </div>
            )}

          </div>

          {/* Collapsed thin bar — shown when header is collapsed */}
          <div
            className="absolute inset-0 flex items-end justify-between px-4 pb-3"
            style={{
              paddingTop: 'env(safe-area-inset-top)',
              opacity: snapState === 'collapsed' ? 1 : 0,
              transition: 'opacity 0.2s ease',
              pointerEvents: snapState === 'collapsed' ? 'auto' : 'none',
            }}
          >
            <MinimalBackButton
              onClick={onBack}
              className="shrink-0 text-gray-900 hover:text-gray-700 bg-white/10 border-white/30"
              aria-label="Back"
              iconClassName="w-5 h-5"
            />
            <span className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
              {activityMeta?.icon ? (
                <img src={activityMeta.icon} alt={activityType} className="w-5 h-5 rounded-full object-cover" />
              ) : (
                <span className="text-base">{activityMeta?.emoji ?? "📍"}</span>
              )}
              {title}
              <span className="text-xs font-normal text-gray-500">{participants.length}/{MAX_GROUP_CAPACITY}</span>
            </span>
            <div className="flex items-center gap-0.5">
              <Button variant="ghost" size="icon" onClick={handleShare} className="shrink-0 text-gray-900 hover:text-gray-700 hover:bg-black/5 h-8 w-8" title="Invite a friend">
                <Send className="w-4 h-4" />
              </Button>
              <Button variant="ghost" size="icon" onClick={handleMuteToggle} className="shrink-0 text-gray-900 hover:text-gray-700 hover:bg-black/5 h-8 w-8" title={isMuted ? "Unmute" : "Mute"}>
                {isMuted ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
              </Button>
              <Button variant="ghost" size="icon" onClick={handleLeaveActivity} className="shrink-0 text-gray-900 hover:text-red-500 hover:bg-black/5 h-8 w-8" title="Leave">
                <LogOut className="w-4 h-4" />
              </Button>
                  <ChatMoreMenu items={[{ key: "loc", label: "Share location", icon: <MapPin className="w-4 h-4" />, onSelect: () => void handleShareLocation() }, floatingMenuItem]} triggerClassName="shrink-0 h-8 w-8 flex items-center justify-center rounded-md hover:bg-black/5" iconClassName="w-4 h-4 text-gray-900" />
            </div>
          </div>
        </div>

        {/* ── DRAG HANDLE PILL ─────────────────────────────────────────────── */}
        <div
          className="shrink-0 flex items-center justify-center bg-white border-t border-gray-100 select-none"
          style={{ height: 28, cursor: isDragging ? 'grabbing' : 'grab' }}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onMouseDown={handleHeaderMouseDown}
        >
          <div className="w-10 h-1 rounded-full bg-gray-300" />
        </div>

        {/* Countdown to SHAKE's own Dinner/Brunch, only inside the last 24 hours. */}
        <EventCountdown activityType={activityType} eventDate={eventDate} />

        {/* ── CHAT MESSAGES — floats and bounces until tapped, which pins it
             in place and reveals who sent it + when. Scroll up for the rest
             of the conversation, still floating higher up in the tank. ── */}
        <div className="relative flex-1 min-h-0 overflow-x-hidden overflow-y-auto px-4 pb-4 pt-2 bg-white" ref={chatTankRef}>
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-gray-400">
              <p className="text-center text-sm">
                Start the conversation!<br />
                <span className="text-xs">Messages from today will appear here.</span>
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
              const displayName = isOwnMessage ? 'You' : profile?.name || 'Shaker';
              const avatarUrl = isOwnMessage ? (ownProfile?.avatar_url ?? profile?.avatar_url) : profile?.avatar_url;
              const msgReactions = reactionsByMessage[msg.id];
              const reactionChips = msgReactions ? sortedReactionEntries(msgReactions) : [];
              const isLocation = msg.message_type === "location";
              const isGif =
                (msg.message_type ?? "text") === "gif" && /^https?:\/\//i.test(msg.message);
              const pinned = isPinned(msg.id);
              const { style: floatStyle, ...floatProps } = getBubbleProps(msg.id);
              return (
                <div
                  key={msg.id}
                  {...floatProps}
                  className={`group flex gap-3 items-end ${isOwnMessage ? 'flex-row-reverse' : ''}`}
                  style={{ ...floatStyle, zIndex: pinned ? 10 : 1 }}
                >
                  <ParticipantAvatar
                    avatarUrl={avatarUrl}
                    name={displayName}
                    className="w-8 h-8"
                  />
                  <div
                    className={`w-fit min-w-0 max-w-[min(70vw,300px)] ${isGif || isLocation ? "shrink-0 overflow-visible" : ""} ${isOwnMessage ? "text-right" : "text-left"}`}
                  >
                    <MessageBubbleReactions
                      variant="dark"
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
                          <div className={`flex items-baseline gap-2 ${isOwnMessage ? 'justify-end' : 'justify-start'}`}>
                            <button
                              type="button"
                              className={`font-semibold text-sm ${isOwnMessage ? 'text-white' : 'text-gray-900'} ${!isOwnMessage ? 'hover:text-primary cursor-pointer' : ''}`}
                              onClick={(e) => {
                                if (!isOwnMessage) {
                                  e.stopPropagation();
                                  setSelectedUserProfile({
                                    userId: msg.user_id,
                                    userName: profile?.name || null,
                                    avatarUrl: profile?.avatar_url || null,
                                  });
                                }
                              }}
                              disabled={isOwnMessage}
                            >
                              {displayName}
                            </button>
                            <span className={`text-xs ${isOwnMessage ? 'text-white/70' : 'text-gray-400'}`}>{format(new Date(msg.created_at), 'h:mm a')}</span>
                          </div>
                        ) : undefined
                      }
                    >
                      <div className={`flex items-center gap-1 ${isOwnMessage ? 'flex-row-reverse' : ''}`}>
                        {isLocation ? (
                          <LocationBubble message={msg.message} />
                        ) : isGif ? (
                          <InlineChatGif
                            src={msg.message}
                            variant="dark"
                            onLoad={scrollToBottom}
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
                            className="opacity-0 group-hover:opacity-100 hover:opacity-100 focus:opacity-100 p-1 text-gray-300 hover:text-red-400 transition-all"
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

        {user && !message.trim() && (
          <div className="px-4 pb-2 overflow-x-auto scrollbar-hide bg-white">
            <div className="flex gap-1.5 w-max">
              {(chatSuggestions[activityType] || defaultSuggestions).map((suggestion, index) => (
                <button
                  key={index}
                  onClick={() => setMessage(suggestion)}
                  className="text-xs px-2.5 py-1 rounded-full bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 whitespace-nowrap shrink-0"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="p-3 pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-gray-200 bg-white">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="shrink-0 h-9 w-9 text-gray-500 hover:text-gray-700 hover:bg-gray-100"
              onClick={() => setGiphyPickerOpen(true)}
              disabled={isSending || giphyPickerOpen}
              aria-label="GIFs"
              title="GIFs"
            >
              <Images className="w-5 h-5" />
            </Button>
            <Input
              placeholder={canSendText ? "Type a message..." : "Character limit reached"}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              onKeyPress={handleKeyPress}
              onFocus={headerTyping.onFocus}
              onBlur={headerTyping.onBlur}
              className="flex-1 bg-gray-50 border-gray-200 focus-visible:ring-primary/50 text-gray-900 placeholder:text-gray-400 min-h-9"
              disabled={isSending || (!isPremium && !canSendText) || giphyPickerOpen}
            />
            <Button
              size="icon"
              onClick={handleSendMessage}
              disabled={isSending || !message.trim() || giphyPickerOpen}
              className="shrink-0 h-9 w-9 bg-[#7c5cfc] hover:bg-[#8b6dfc] text-white border-0"
            >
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

        {/* Premium Dialog */}
        <PremiumDialog open={showPremiumDialog} onOpenChange={setShowPremiumDialog} />

        {/* User Profile Dialog */}
        <UserProfileDialog
          open={!!selectedUserProfile}
          onOpenChange={(open) => !open && setSelectedUserProfile(null)}
          userId={selectedUserProfile?.userId || ""}
          userName={selectedUserProfile?.userName || null}
          avatarUrl={selectedUserProfile?.avatarUrl || null}
        />

        {/* Participants List Dialog */}
        <ParticipantsListDialog
          open={showParticipantsList}
          onOpenChange={setShowParticipantsList}
          activityType={activityType}
          city={city}
          onViewProfile={(userId, userName, avatarUrl) => {
            setShowParticipantsList(false);
            setSelectedUserProfile({ userId, userName, avatarUrl });
          }}
        />
      </div>
    </div>
  );
}
