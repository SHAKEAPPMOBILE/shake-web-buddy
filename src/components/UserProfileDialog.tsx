import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { User, Calendar, Instagram, Linkedin, Twitter, Flag, Video, Ban, Send, UserPlus, Check, X } from "lucide-react";
import { useFriends } from "@/hooks/useFriends";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { format } from "date-fns";

import { ReportUserDialog } from "./ReportUserDialog";
import { useIsMobile } from "@/hooks/use-mobile";
import { useSwipeToClose } from "@/hooks/useSwipeToClose";
import { normalizeInstagramUrl, normalizeTwitterUrl } from "@/lib/social-utils";
import { getActivityEmoji } from "@/data/activityTypes";
import { getNationalityFlag } from "@/data/countryCodes";
import { LoadingSpinner } from "./LoadingSpinner";
import { useAuth } from "@/contexts/AuthContext";
import { useBlockedUsers } from "@/hooks/useBlockedUsers";
import { Button } from "@/components/ui/button";
import { useStatusVideo } from "@/hooks/useStatusVideo";
import { StatusVideoRecorder } from "./StatusVideoRecorder";
import { StatusVideoViewer } from "./StatusVideoViewer";
import { cn } from "@/lib/utils";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { useTranslation } from "react-i18next";
import { toast } from "@/lib/app-toast";
import { useNavigate } from "react-router-dom";
import { PointsDisplay } from "@/components/PointsDisplay";

interface UserProfileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
  userName: string | null;
  avatarUrl: string | null;
}

interface ActivityJoin {
  id: string;
  activity_type: string;
  city: string;
  joined_at: string;
  note?: string | null;
}

interface SocialLinks {
  instagram_url: string | null;
  linkedin_url: string | null;
  twitter_url: string | null;
  nationality: string | null;
  occupation: string | null;
  interests: string[] | null;
}

export function UserProfileDialog({ 
  open, 
  onOpenChange, 
  userId, 
  userName, 
  avatarUrl 
}: UserProfileDialogProps) {
  const [activityHistory, setActivityHistory] = useState<ActivityJoin[]>([]);
  const [socialLinks, setSocialLinks] = useState<SocialLinks>({ instagram_url: null, linkedin_url: null, twitter_url: null, nationality: null, occupation: null, interests: null });
  const [userAge, setUserAge] = useState<number | null>(null);
  const [lastKnownCity, setLastKnownCity] = useState<string | null>(null);
  // Starts true (not false) so the very first paint after opening already
  // shows the loading state — otherwise there's a one-frame flash of "no
  // tags / no recent activity" before the fetch even begins, then the real
  // content pops in and visibly grows the card a second time.
  const [isLoading, setIsLoading] = useState(true);
  const [showReportDialog, setShowReportDialog] = useState(false);
  const [showEnlargedAvatar, setShowEnlargedAvatar] = useState(false);
  const [avatarLoadError, setAvatarLoadError] = useState(false);
  const [showStatusRecorder, setShowStatusRecorder] = useState(false);
  const [showStatusViewer, setShowStatusViewer] = useState(false);
  const { user } = useAuth();
  const { blockUser, isBlocking } = useBlockedUsers();
  const isMobile = useIsMobile();
  const { statusVideo, hasActiveStatus, deleteVideo: deleteStatusVideo } = useStatusVideo(userId);
  const [statusRefreshKey, setStatusRefreshKey] = useState(0);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { getFriendshipStatus, sendFriendRequest, cancelFriendRequest, acceptFriendRequest } = useFriends();
  const [friendship, setFriendship] = useState<{ status: "pending" | "accepted" | "declined"; direction: "sent" | "received"; friendshipId: string } | null>(null);
  const [isFriendActionPending, setIsFriendActionPending] = useState(false);

  useEffect(() => {
    if (!open || !userId || user?.id === userId) {
      setFriendship(null);
      return;
    }
    getFriendshipStatus(userId).then(setFriendship);
  }, [open, userId, user?.id, getFriendshipStatus]);

  const handleAddFriend = async () => {
    setIsFriendActionPending(true);
    const success = await sendFriendRequest(userId);
    if (success) {
      const updated = await getFriendshipStatus(userId);
      setFriendship(updated);
    }
    setIsFriendActionPending(false);
  };

  const handleCancelFriendRequest = async () => {
    if (!friendship) return;
    setIsFriendActionPending(true);
    await cancelFriendRequest(friendship.friendshipId);
    setFriendship(null);
    setIsFriendActionPending(false);
  };

  const handleAcceptFriendRequest = async () => {
    if (!friendship) return;
    setIsFriendActionPending(true);
    const success = await acceptFriendRequest(friendship.friendshipId);
    if (success) setFriendship({ ...friendship, status: "accepted" });
    setIsFriendActionPending(false);
  };

  const swipeHandlers = useSwipeToClose({
    onClose: () => onOpenChange(false),
    threshold: 80,
    enabled: isMobile,
  });

  useEffect(() => {
    if (!open) {
      setShowEnlargedAvatar(false);
      return;
    }
    if (!userId) return;

    setLastKnownCity(null);
    setAvatarLoadError(false);

    const fetchUserData = async () => {
      setIsLoading(true);
      try {
        // Fetch activity history, including note via FK join with user_activities
        const { data: activityData, error: activityError } = await supabase
          .from("activity_joins")
          .select("id, activity_type, city, joined_at, user_activities!activity_id(note)")
          .eq("user_id", userId)
          .order("joined_at", { ascending: false })
          .limit(10);

        if (activityError) {
          console.error("Error fetching activity history:", activityError);
        } else {
          // Flatten the joined user_activities note into the ActivityJoin object
          const flat = (activityData || []).map((row: any) => ({
            id: row.id,
            activity_type: row.activity_type,
            city: row.city,
            joined_at: row.joined_at,
            note: (row.user_activities as any)?.note ?? null,
          }));
          setActivityHistory(flat);
        }

        // Resolve last known city: try activity_joins first, fall back to user_activities
        const cityFromJoins = (activityData || []).find(a => a.city)?.city ?? null;
        if (cityFromJoins) {
          setLastKnownCity(cityFromJoins);
        } else {
          const { data: lastActivity } = await supabase
            .from("user_activities")
            .select("city")
            .eq("user_id", userId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          setLastKnownCity(lastActivity?.city ?? null);
        }

        // Fetch social links from profile
        const { data: profileData, error: profileError } = await supabase
          .from("profiles")
          .select("instagram_url, linkedin_url, twitter_url, nationality, occupation, interests")
          .eq("user_id", userId)
          .maybeSingle();

        if (profileError) {
          console.error("Error fetching profile:", profileError);
        } else if (profileData) {
          setSocialLinks({
            instagram_url: profileData.instagram_url,
            linkedin_url: profileData.linkedin_url,
            twitter_url: profileData.twitter_url,
            nationality: profileData.nationality,
            occupation: profileData.occupation,
            interests: profileData.interests,
          });
        }

        // Fetch user age using the secure RPC function
        const { data: ageData } = await supabase
          .rpc("get_user_age", { target_user_id: userId });

        if (ageData) {
          setUserAge(ageData);
        } else {
          setUserAge(null);
        }
      } catch (error) {
        console.error("Error fetching user data:", error);
      } finally {
        setIsLoading(false);
      }
    };

    fetchUserData();
  }, [open, userId]);

  const hasSocialLinks = socialLinks.instagram_url || socialLinks.linkedin_url || socialLinks.twitter_url;
  const isOwnProfile = user?.id === userId;

  const handleAvatarClick = () => {
    if (hasActiveStatus && statusVideo) {
      setShowStatusViewer(true);
    } else if (avatarUrl) {
      setShowEnlargedAvatar(true);
    }
  };

  const handleStatusVideoUploaded = () => {
    setStatusRefreshKey((prev) => prev + 1);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent 
          className={
            isMobile
              // Bottom sheet: pinned to the bottom edge, rises from below, no gap under it.
              ? "!left-0 !right-0 !top-auto !bottom-0 !translate-x-0 !translate-y-0 !max-w-none !w-full max-h-[90vh] overflow-y-auto bg-white border border-blue-200/60 pb-[calc(env(safe-area-inset-bottom)+1rem)] data-[state=open]:!slide-in-from-bottom data-[state=closed]:!slide-out-to-bottom data-[state=open]:!zoom-in-100 data-[state=closed]:!zoom-out-100 data-[state=open]:!slide-in-from-left-0 data-[state=closed]:!slide-out-to-left-0"
              : "sm:max-w-sm bg-white border border-blue-200/60"
          }
          style={isMobile ? { borderRadius: "24px 24px 0 0" } : undefined}
          {...(isMobile ? swipeHandlers : {})}
        >
          {isMobile && (
            <div className="flex justify-center py-2 shrink-0">
              <div className="w-10 h-1 rounded-full bg-gray-300" />
            </div>
          )}
          <DialogHeader>
            <DialogTitle className="sr-only">{t("userProfile.title")}</DialogTitle>
          </DialogHeader>

          {/* Everything below is gated behind one loading flag — the dialog
              either shows a spinner or the fully-formed profile, never a
              partial one that fills in piece by piece (avatar/name first,
              tags and activity popping in seconds later). */}
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <LoadingSpinner size="md" />
            </div>
          ) : (
          <>
          {/* Avatar and Name */}
          <div className="flex flex-col items-center py-4">
            {/* Avatar — tap to enlarge */}
            <div
              className="w-24 h-24 rounded-full bg-gray-100 flex items-center justify-center overflow-hidden shadow-lg border-4 border-border shrink-0 cursor-pointer"
              onClick={() => avatarUrl && !avatarLoadError && setShowEnlargedAvatar(true)}
            >
              {avatarUrl && !avatarLoadError ? (
                <img
                  src={getDisplayAvatarUrl(avatarUrl) ?? avatarUrl}
                  alt={userName || "Shaker"}
                  className="w-full h-full object-cover"
                  onError={(e) => {
                    // Try raw URL before giving up (getDisplayAvatarUrl may transform incorrectly)
                    if (e.currentTarget.src !== avatarUrl) {
                      e.currentTarget.src = avatarUrl;
                    } else {
                      setAvatarLoadError(true);
                    }
                  }}
                />
              ) : (
                <span className="text-3xl font-bold text-muted-foreground">
                  {(userName || "S").charAt(0).toUpperCase()}
                </span>
              )}
            </div>

            <h3 className="mt-4 text-xl font-semibold text-gray-900">
              {userName || "Shaker"}{userAge ? `, ${userAge}` : ''}
            </h3>
            <div className="mt-2">
              <PointsDisplay userId={userId} size="sm" />
            </div>

            {/* Nationality and Occupation — held back until the fetch resolves
                (see isLoading) so this doesn't pop in and grow the card
                after the rest of the profile is already visible. */}
            {(socialLinks.nationality || socialLinks.occupation) && (
              <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
                {socialLinks.nationality && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-gray-100 text-sm">
                    <span>{getNationalityFlag(socialLinks.nationality)}</span>
                    <span className="text-gray-900">{socialLinks.nationality}</span>
                  </span>
                )}
                {socialLinks.occupation && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-gray-100 text-sm">
                    <span>💼</span>
                    <span className="text-gray-900">{socialLinks.occupation}</span>
                  </span>
                )}
              </div>
            )}

            {/* Interests */}
            {socialLinks.interests && socialLinks.interests.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-1.5 mt-2">
                {socialLinks.interests.map((interest) => (
                  <span
                    key={interest}
                    className="inline-flex items-center px-2.5 py-1 rounded-full bg-blue-500/10 text-blue-600 text-xs font-medium"
                  >
                    {interest}
                  </span>
                ))}
              </div>
            )}
            
            {/* Last known city */}
            {lastKnownCity && (
              <div className="flex items-center gap-1 mt-1 text-sm text-gray-500">
                <span className="inline-flex items-center justify-center w-3.5 h-3.5">📍</span>
                <span>{lastKnownCity}</span>
              </div>
            )}

            {/* Direct message + Add Friend buttons */}
            {!isOwnProfile && (
              <div className="mt-4 flex justify-center items-center gap-3">
                <button
                  onClick={() => { onOpenChange(false); navigate("/", { state: { activeTab: "chat", other_user_id: userId } }); }}
                  className="w-10 h-10 rounded-full bg-gray-900 hover:bg-gray-800 transition-colors flex items-center justify-center"
                  aria-label="Send direct message"
                >
                  <Send className="w-4 h-4 text-white" />
                </button>

                {!friendship && (
                  <button
                    onClick={handleAddFriend}
                    disabled={isFriendActionPending}
                    aria-label={t("friends.add", "Add")}
                    className="w-10 h-10 rounded-full bg-gray-900 hover:bg-gray-800 transition-colors flex items-center justify-center disabled:opacity-50"
                  >
                    {isFriendActionPending ? <LoadingSpinner size="sm" /> : <UserPlus className="w-4 h-4 text-white" />}
                  </button>
                )}
                {friendship?.status === "pending" && friendship.direction === "sent" && (
                  <button
                    onClick={handleCancelFriendRequest}
                    disabled={isFriendActionPending}
                    className="h-10 px-4 rounded-full bg-muted hover:bg-muted/70 transition-colors flex items-center gap-1.5 text-muted-foreground text-sm font-medium disabled:opacity-50"
                  >
                    <X className="w-4 h-4" />
                    {t("friends.requested", "Requested")}
                  </button>
                )}
                {friendship?.status === "pending" && friendship.direction === "received" && (
                  <button
                    onClick={handleAcceptFriendRequest}
                    disabled={isFriendActionPending}
                    className="h-10 px-4 rounded-full bg-primary hover:bg-primary/90 transition-colors flex items-center gap-1.5 text-primary-foreground text-sm font-medium disabled:opacity-50"
                  >
                    {isFriendActionPending ? <LoadingSpinner size="sm" /> : <Check className="w-4 h-4" />}
                    {t("friends.accept", "Accept")}
                  </button>
                )}
                {friendship?.status === "accepted" && (
                  <span className="h-10 px-4 rounded-full bg-muted flex items-center gap-1.5 text-muted-foreground text-sm font-medium">
                    <Check className="w-4 h-4" />
                    {t("friends.friends", "Friends")}
                  </span>
                )}
              </div>
            )}

            {/* Social Links */}
            {hasSocialLinks && (
              <div className="flex items-center justify-center gap-3 mt-3">
                {socialLinks.instagram_url && (
                  <a
                    href={normalizeInstagramUrl(socialLinks.instagram_url) || '/'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-9 h-9 rounded-full bg-gradient-to-br from-primary via-pink-500 to-yellow-400 flex items-center justify-center hover:scale-110 transition-transform"
                  >
                    <Instagram className="w-4 h-4 text-white" />
                  </a>
                )}
                {socialLinks.linkedin_url && (
                  <a
                    href={socialLinks.linkedin_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-9 h-9 rounded-full bg-blue-600 flex items-center justify-center hover:scale-110 transition-transform"
                  >
                    <Linkedin className="w-4 h-4 text-white" />
                  </a>
                )}
                {socialLinks.twitter_url && (
                  <a
                    href={normalizeTwitterUrl(socialLinks.twitter_url) || '/'}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-9 h-9 rounded-full bg-sky-500 flex items-center justify-center hover:scale-110 transition-transform"
                  >
                    <Twitter className="w-4 h-4 text-white" />
                  </a>
                )}
              </div>
            )}
          </div>

          {/* Activity History */}
          <div className="border-t border-gray-200 pt-4">
            <h4 className="text-sm font-medium text-gray-900 mb-3 flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              {t("userProfile.recentActivity")}
            </h4>
            
            {isLoading ? (
              <div className="flex justify-center py-4">
                <LoadingSpinner size="md" />
              </div>
            ) : activityHistory.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-4">
                {t("userProfile.noRecentActivity")}
              </p>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {activityHistory.map((activity) => (
                  <div 
                    key={activity.id}
                    className="flex items-center gap-3 p-2 rounded-xl bg-gray-50 border border-blue-200/60"
                  >
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate">
                        {activity.note?.trim() || t(`activities.${activity.activity_type}`, activity.activity_type)}
                      </p>
                      <p className="text-xs text-gray-500">{activity.city}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Block & Report - only show for other users */}
          {!isOwnProfile && (
            <div className="border-t border-gray-200 pt-4 space-y-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={async () => {
                  try {
                    await blockUser(userId);
                    supabase.functions.invoke("send-report-notification", {
                      body: {
                        reportedUserId: userId,
                        reportedUserName: userName,
                        reason: "block",
                        description: "User was blocked. They are now hidden from this user's feed.",
                      },
                    }).catch(() => {});
                    toast.success(t("userProfile.blockSuccess", "User blocked. They won't appear in your feed."));
                    onOpenChange(false);
                  } catch (e: any) {
                    if (e?.code === "23505") {
                      toast.success(t("userProfile.alreadyBlocked", "Already blocked."));
                      onOpenChange(false);
                    } else {
                      toast.error(t("userProfile.blockFailed", "Could not block user."));
                    }
                  }
                }}
                disabled={isBlocking}
                className="w-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              >
                {isBlocking ? null : <Ban className="w-4 h-4 mr-2" />}
                {t("userProfile.blockUser", "Block user")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowReportDialog(true)}
                className="w-full text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              >
                <Flag className="w-4 h-4 mr-2" />
                {t("userProfile.reportUser")}
              </Button>
            </div>
          )}
          </>
          )}
        </DialogContent>
      </Dialog>

      {/* Enlarged Avatar Modal - full-screen overlay, must be above dialog (z-[10001]) */}
      {showEnlargedAvatar && avatarUrl && (
        <div
          className="fixed inset-0 z-[20000] bg-black/90 flex items-center justify-center cursor-pointer"
          onClick={() => setShowEnlargedAvatar(false)}
        >
          <img
            src={getDisplayAvatarUrl(avatarUrl) ?? avatarUrl}
            alt={userName || "Shaker"}
            className="max-w-[90vw] max-h-[90vh] object-contain rounded-2xl"
          />
        </div>
      )}

      <ReportUserDialog
        open={showReportDialog}
        onOpenChange={setShowReportDialog}
        reportedUserId={userId}
        reportedUserName={userName}
        onReportSubmitted={async () => {
          try {
            await blockUser(userId, "report");
            onOpenChange(false);
          } catch (_) {}
        }}
      />

      {/* Status Video Recorder — hidden from UI, backend preserved */}
      {/* {isOwnProfile && user && (
        <StatusVideoRecorder
          open={showStatusRecorder}
          onOpenChange={setShowStatusRecorder}
          userId={user.id}
          existingVideoUrl={hasActiveStatus ? statusVideo?.video_url : null}
          onDeleteVideo={deleteStatusVideo}
          onVideoUploaded={handleStatusVideoUploaded}
        />
      )} */}

      {/* Status Video Viewer — hidden from UI, backend preserved */}
      {/* {statusVideo && (
        <StatusVideoViewer
          open={showStatusViewer}
          onOpenChange={setShowStatusViewer}
          videoUrl={statusVideo.video_url}
          videoId={statusVideo.id}
          userName={userName || undefined}
        />
      )} */}
    </>
  );
}
