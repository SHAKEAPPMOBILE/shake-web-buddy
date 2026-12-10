import { useState, useEffect, useMemo, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useBlockedUsers } from "@/hooks/useBlockedUsers";
import { User, Sparkles, Search, X } from "lucide-react";
import { PremiumDialog } from "@/components/PremiumDialog";
import { UserProfileDialog } from "@/components/UserProfileDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SuperHumanIcon } from "./SuperHumanIcon";
import { LoadingSpinner } from "./LoadingSpinner";
import { toast } from "@/lib/app-toast";
import { triggerConfettiWaterfall } from "@/lib/confetti";
import { playNotificationSound, playWelcomeVoice } from "@/lib/notification-sound";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { cn } from "@/lib/utils";
import { useCity } from "@/contexts/CityContext";
import { SHAKE_CITIES } from "@/data/cities";
import { formatDistance, usesMiles } from "@/lib/distance";

interface Participant {
  user_id: string;
  name: string | null;
  avatar_url: string | null;
  joined_at: string;
}

const FREE_VISIBLE_COUNT = 7;

export function GlobalParticipantsSection() {
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  // user_ids whose avatar_url pointed at an image that actually failed to
  // load (broken/expired storage link) — excluded from the preview badge so
  // a broken link never falls back to showing the generic placeholder icon
  // there; the next real-photo candidate takes that slot instead.
  const [failedPreviewAvatarIds, setFailedPreviewAvatarIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(true);
  const [showListDialog, setShowListDialog] = useState(false);
  const [isSearchActive, setIsSearchActive] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [showPremiumDialog, setShowPremiumDialog] = useState(false);
  const [showProfileDialog, setShowProfileDialog] = useState(false);
  const [selectedUser, setSelectedUser] = useState<{
    userId: string;
    userName: string | null;
    avatarUrl: string | null;
  } | null>(null);
  const { user, isPremium, checkSubscription } = useAuth();
  const { blockedUserIds } = useBlockedUsers();
  const { selectedCity } = useCity();
  const isInitialLoad = useRef(true);
  // Approximate km from the viewer's city to each member's (city-level, see shakers_distance); members with no known city are absent.
  const [distances, setDistances] = useState<Map<string, number>>(new Map());
  const viewerCity = useMemo(() => SHAKE_CITIES.find((c) => c.name === selectedCity) ?? null, [selectedCity]);
  const miles = useMemo(() => usesMiles(viewerCity?.country), [viewerCity]);

  useEffect(() => {
    if (!viewerCity || !user?.id) { setDistances(new Map()); return; }
    let cancelled = false;
    (async () => {
      const { data, error } = await (supabase as any).rpc("shakers_distance", {
        p_lat: viewerCity.lat,
        p_lng: viewerCity.lng,
        p_cities: SHAKE_CITIES.map((c) => ({ name: c.name, lat: c.lat, lng: c.lng })),
      });
      if (cancelled || error || !Array.isArray(data)) return;
      setDistances(new Map((data as { user_id: string; distance_km: number }[]).map((r) => [r.user_id, r.distance_km])));
    })();
    return () => { cancelled = true; };
  }, [viewerCity, user?.id]);

  // Seeded random for consistent shuffling (changes twice per week)
  const getWeekSeed = (): number => {
    const now = new Date();
    const year = now.getFullYear();
    const weekNumber = Math.floor((now.getTime() - new Date(year, 0, 1).getTime()) / (7 * 24 * 60 * 60 * 1000));
    const halfWeek = now.getDay() >= 3 ? 1 : 0; // Changes on Wednesday
    return year * 1000 + weekNumber * 2 + halfWeek;
  };

  // Seeded shuffle - same seed produces same order
  const seededShuffle = <T,>(array: T[], seed: number): T[] => {
    const shuffled = [...array];
    let currentSeed = seed;
    
    const random = () => {
      currentSeed = (currentSeed * 9301 + 49297) % 233280;
      return currentSeed / 233280;
    };

    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  };

  const fetchRecentParticipants = async (showSpinner = false) => {
    if (showSpinner) {
      setIsLoading(true);
    }
    // Give previously-broken avatar links another chance on every refetch —
    // otherwise a photo that was broken once stays excluded from the preview
    // pill forever, even after it's fixed, until a full remount.
    setFailedPreviewAvatarIds(new Set());

    // Get all users who signed up (ordered by most recent), excluding test users
    const { data: profiles, error: profilesError } = await supabase
      .from("profiles")
      .select("user_id, name, avatar_url, created_at")
      .order("created_at", { ascending: false });

    if (profilesError) {
      console.error("Error fetching profiles:", profilesError);
      setIsLoading(false);
      return;
    }

    if (!profiles || profiles.length === 0) {
      setParticipants([]);
      setTotalCount(0);
      setIsLoading(false);
      return;
    }

    // Filter out test users (those with dicebear avatars which are test seeded users)
    const realProfiles = (profiles as any[]).filter((profile: any) => {
      // Exclude users with dicebear avatar URLs (test users)
      if (profile.avatar_url && profile.avatar_url.includes('api.dicebear.com')) {
        return false;
      }
      return true;
    });

    setTotalCount(realProfiles.length);

    const allParticipants: Participant[] = realProfiles.map((profile: any) => ({
      user_id: profile.user_id,
      name: profile.name?.trim() || null,
      avatar_url: profile.avatar_url || null,
      joined_at: profile.created_at,
    }));

    // Separate users with and without profile pictures
    const withAvatar = allParticipants.filter(p => p.avatar_url);
    const withoutAvatar = allParticipants.filter(p => !p.avatar_url);

    // Use week-based seed for consistent ordering (changes twice per week)
    const seed = getWeekSeed();
    const shuffledWithAvatar = seededShuffle(withAvatar, seed);
    const shuffledWithoutAvatar = seededShuffle(withoutAvatar, seed + 1);

    // Prioritize users with avatars first
    const prioritizedList = [
      ...shuffledWithAvatar,
      ...shuffledWithoutAvatar,
    ];

    // Blocked-user filtering happens at render time (see filteredParticipants
    // below) so blocking/unblocking never has to re-fetch the whole list.
    setParticipants(prioritizedList);
    setIsLoading(false);
  };

  // Refresh premium state on mount so web subscriptions reflect in native app
  useEffect(() => {
    checkSubscription();
  }, []);

  useEffect(() => {
    // Initial load: show spinner
    fetchRecentParticipants(true);

    // Subscribe to real-time updates on profiles table (new signups)
    const profilesChannel = supabase
      .channel('profiles-signups')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'profiles',
        },
        (payload) => {
          // Skip celebration on initial load
          if (isInitialLoad.current) return;
          
          // Don't celebrate for the current user's own signup
          if (payload.new && (payload.new as any).user_id !== user?.id) {
            const newMemberName = (payload.new as any).name || "A new Shaker";
            
            // Trigger confetti celebration, sound, and welcome voice
            triggerConfettiWaterfall();
            playNotificationSound();
            
            // Play the welcome voice after a short delay
            setTimeout(() => {
              playWelcomeVoice();
            }, 300);
            
            // Show welcome toast
            toast.success(
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-shake-yellow" />
                <span><strong>{newMemberName}</strong> just joined!</span>
              </div>,
            );
          }
          
          // Refresh the list without flashing the loading spinner
          fetchRecentParticipants(false);
        }
      )
      .subscribe();

    // Mark initial load as complete after first fetch
    setTimeout(() => {
      isInitialLoad.current = false;
    }, 2000);

    // Also refresh every 30 seconds as backup, without toggling the loading state
    const interval = setInterval(() => fetchRecentParticipants(false), 30000);
    
    return () => {
      supabase.removeChannel(profilesChannel);
      clearInterval(interval);
    };
    // Deliberately NOT depending on blockedUserIds — that only needs to
    // re-filter the already-fetched list (see filteredParticipants below),
    // not tear down and restart the fetch/subscription/interval.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const handleParticipantClick = (participant: Participant) => {
    setSelectedUser({
      userId: participant.user_id,
      userName: participant.name,
      avatarUrl: participant.avatar_url,
    });
    setShowProfileDialog(true);
  };

  const handleUnlockClick = () => {
    setShowPremiumDialog(true);
  };

  // Closest first; members whose position isn't known keep their usual order at the end.
  const unblockedParticipants = useMemo(() => {
    const blockedSet = new Set(blockedUserIds);
    const list = participants.filter((p) => !blockedSet.has(p.user_id));
    if (distances.size === 0) return list;
    return [...list].sort((a, b) => (distances.get(a.user_id) ?? Infinity) - (distances.get(b.user_id) ?? Infinity));
  }, [participants, blockedUserIds, distances]);

  const filteredParticipants = searchQuery.trim()
    ? unblockedParticipants.filter((p) =>
        (p.name || "").toLowerCase().includes(searchQuery.trim().toLowerCase())
      )
    : unblockedParticipants;

  const visibleParticipants = filteredParticipants.slice(0, FREE_VISIBLE_COUNT);
  const blurredParticipants = filteredParticipants.slice(FREE_VISIBLE_COUNT);
  const hasMoreParticipants = blurredParticipants.length > 0;

  // Preview avatars for the badge — real, actually-loadable profile photos
  // only, never the generic placeholder icon. Excludes users whose image
  // URL turned out broken (see the img onError below) so a dead link gets
  // swapped for the next candidate instead of showing a silhouette. Shows
  // fewer than 7 rather than padding with photo-less/broken-photo users.
  const uniqueByUser = Array.from(new Map(unblockedParticipants.map((p) => [p.user_id, p] as const)).values());
  const previewAvatars = uniqueByUser
    .filter((p) => p.avatar_url && !failedPreviewAvatarIds.has(p.user_id))
    .slice(0, 7);

  if (totalCount === 0 && !isLoading) {
    return null;
  }

  return (
    <>
      <button
        onClick={() => setShowListDialog(true)}
        className="inline-flex items-center gap-3 px-4 py-2 rounded-full bg-white/20 backdrop-blur-md border border-white/40 shadow-lg hover:bg-white/30 transition-colors cursor-pointer animate-fade-up"
        style={{ animationDelay: "250ms" }}
      >
        {/* Stacked avatars */}
        {previewAvatars.length > 0 && (
          <div className="flex -space-x-2">
            {previewAvatars.map((p, idx) => (
              <div
                key={p.user_id}
                className="w-7 h-7 rounded-full bg-muted border-2 border-card flex items-center justify-center overflow-hidden"
                style={{ zIndex: previewAvatars.length - idx }}
              >
                <img
                  src={getDisplayAvatarUrl(p.avatar_url) ?? p.avatar_url!}
                  alt={p.name || "Shaker"}
                  className="w-full h-full object-cover"
                  onError={() => {
                    setFailedPreviewAvatarIds((prev) => (
                      prev.has(p.user_id) ? prev : new Set(prev).add(p.user_id)
                    ));
                  }}
                />
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="text-sm leading-none">👀</span>
          <span className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{totalCount}</span>{" "}
            {totalCount === 1 ? "Shaker" : "Shakers"}
          </span>
        </div>
      </button>

      {/* Participants List Dialog */}
      <Dialog
        open={showListDialog}
        onOpenChange={(open) => {
          setShowListDialog(open);
          if (!open) {
            setIsSearchActive(false);
            setSearchQuery("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md bg-white border border-blue-200/60">
          <DialogHeader>
            <div className="flex items-center gap-2">
              {/* DialogTitle stays in the DOM (visually hidden while searching) so
                  Radix's dialog a11y label requirement is always satisfied. */}
              <DialogTitle
                className={cn(
                  "font-display text-gray-900",
                  isSearchActive && "sr-only"
                )}
              >
                Shakers nearby
              </DialogTitle>

              {isSearchActive ? (
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    autoFocus
                    type="search"
                    placeholder="Search by name..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="h-9 border-gray-300 bg-white pl-9 pr-9 text-sm text-gray-900 shadow-sm focus-visible:bg-white focus-visible:ring-gray-400"
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setIsSearchActive(false);
                      setSearchQuery("");
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    aria-label="Close search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                participants.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsSearchActive(true)}
                    className="ml-auto text-muted-foreground hover:text-foreground transition-colors"
                    aria-label="Search Shakers"
                  >
                    <Search className="h-5 w-5" />
                  </button>
                )
              )}
            </div>
          </DialogHeader>

          <div className="space-y-2 max-h-[400px] overflow-y-auto">
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <LoadingSpinner size="lg" />
              </div>
            ) : participants.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                No Shakers yet. Be the first!
              </p>
            ) : filteredParticipants.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-4">
                No Shakers match "{searchQuery.trim()}".
              </p>
            ) : (
              <>
                {/* Visible participants */}
                {visibleParticipants.map((participant) => {
                  const isCurrentUser = participant.user_id === user?.id;
                  return (
                    <div
                      key={participant.user_id}
                      className="flex items-center gap-3 p-3 rounded-2xl bg-white border border-blue-200/60 transition-colors hover:bg-gray-50 hover:border-blue-300"
                    >
                      <button
                        onClick={() => handleParticipantClick(participant)}
                        className="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center overflow-hidden border border-gray-200 hover:border-gray-400 transition-colors"
                      >
                        {participant.avatar_url ? (
                          <img
                            src={getDisplayAvatarUrl(participant.avatar_url) ?? participant.avatar_url}
                            alt={participant.name || "Shaker"}
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                              e.currentTarget.nextElementSibling?.classList.remove('hidden');
                            }}
                          />
                        ) : null}
                        <User className={`w-5 h-5 text-muted-foreground ${participant.avatar_url ? 'hidden' : ''}`} />
                      </button>
                      <button
                        onClick={() => handleParticipantClick(participant)}
                        className="flex-1 text-left"
                      >
                        <p className="font-medium text-sm text-gray-900">
                          {isCurrentUser ? "You" : participant.name || "Shaker"}
                        </p>
                        {distances.has(participant.user_id) && !isCurrentUser && (
                          <p className="text-xs text-gray-500">{formatDistance(distances.get(participant.user_id)!, miles)}</p>
                        )}
                      </button>
                    </div>
                  );
                })}

                {/* Blurred participants for non-premium */}
                {hasMoreParticipants && !isPremium && (
                  <div className="space-y-2">
                    {blurredParticipants.map((participant, index) => (
                      <div
                        key={participant.user_id}
                        className="relative"
                      >
                        <div
                          className="flex items-center gap-3 p-3 rounded-2xl bg-gray-50 border border-blue-200/60 blur-sm pointer-events-none select-none"
                        >
                          <div className="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center overflow-hidden border border-gray-200">
                            {participant.avatar_url ? (
                              <img
                                src={getDisplayAvatarUrl(participant.avatar_url) ?? participant.avatar_url}
                                alt={participant.name || "Shaker"}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                  e.currentTarget.nextElementSibling?.classList.remove('hidden');
                                }}
                              />
                            ) : null}
                            <User className={`w-5 h-5 text-muted-foreground ${participant.avatar_url ? 'hidden' : ''}`} />
                          </div>
                          <div className="flex-1 text-left">
                            <p className="font-medium text-sm text-gray-400">
                              {participant.name || "Shaker"}
                            </p>
                          </div>
                        </div>
                        {/* Unlock button on second blurred user */}
                        {index === 1 && (
                          <div className="absolute inset-0 flex items-center justify-center">
                            <Button
                              onClick={handleUnlockClick}
                              className="bg-blue-500 text-white hover:bg-blue-600 shadow-lg"
                            >
                              <span className="animate-peek inline-block mr-1">👀</span> Unlock {blurredParticipants.length} more
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Show all participants for premium users */}
                {hasMoreParticipants && isPremium && (
                  <>
                    {blurredParticipants.map((participant) => {
                      const isCurrentUser = participant.user_id === user?.id;
                      return (
                        <div
                          key={participant.user_id}
                          className="flex items-center gap-3 p-3 rounded-2xl bg-white border border-blue-200/60 transition-colors hover:bg-gray-50 hover:border-blue-300"
                        >
                          <button
                            onClick={() => handleParticipantClick(participant)}
                            className="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center overflow-hidden border border-gray-200 hover:border-gray-400 transition-colors"
                          >
                            {participant.avatar_url ? (
                              <img
                                src={getDisplayAvatarUrl(participant.avatar_url) ?? participant.avatar_url}
                                alt={participant.name || "Shaker"}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                  e.currentTarget.nextElementSibling?.classList.remove('hidden');
                                }}
                              />
                            ) : null}
                            <User className={`w-5 h-5 text-muted-foreground ${participant.avatar_url ? 'hidden' : ''}`} />
                          </button>
                          <button
                            onClick={() => handleParticipantClick(participant)}
                            className="flex-1 text-left"
                          >
                            <p className="font-medium text-sm text-gray-900">
                              {isCurrentUser ? "You" : participant.name || "Shaker"}
                            </p>
                            {distances.has(participant.user_id) && !isCurrentUser && (
                              <p className="text-xs text-gray-500">{formatDistance(distances.get(participant.user_id)!, miles)}</p>
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <PremiumDialog open={showPremiumDialog} onOpenChange={setShowPremiumDialog} />

      {selectedUser && (
        <UserProfileDialog
          open={showProfileDialog}
          onOpenChange={setShowProfileDialog}
          userId={selectedUser.userId}
          userName={selectedUser.userName}
          avatarUrl={selectedUser.avatarUrl}
        />
      )}

    </>
  );
}
