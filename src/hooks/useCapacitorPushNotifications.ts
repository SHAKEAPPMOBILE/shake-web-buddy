import { useEffect } from "react";
import { PushNotifications } from "@capacitor/push-notifications";
import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/app-toast";
import { InAppReview } from "@capacitor-community/in-app-review";
import { openAppStore } from "@/lib/appStoreLinks";

export function useCapacitorPushNotifications() {
  const { user } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    if (!user || !Capacitor.isNativePlatform()) return;

    let registrationHandle: { remove: () => Promise<void> } | null = null;
    let receivedHandle: { remove: () => Promise<void> } | null = null;
    let actionHandle: { remove: () => Promise<void> } | null = null;

    const setup = async () => {
      console.log("[Push] Setup starting — requesting permissions");
      const result = await PushNotifications.requestPermissions();
      if (result.receive !== "granted") {
        console.log("[Push] Permission denied:", result.receive);
        return;
      }

      let tokenReceived = false;

      registrationHandle = await PushNotifications.addListener("registration", async (token) => {
        tokenReceived = true;
        console.log("[Push] Token received:", token.value);

        const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !sessionData?.session) {
          console.error("[Push] No active session when saving token — aborting save. Session error:", sessionError);
          return;
        }

        const { data: upsertData, error } = await supabase
          .from("profiles")
          .upsert({ user_id: user.id, push_token: token.value }, { onConflict: "user_id" });

        console.log("[Push] Token upsert response — data:", JSON.stringify(upsertData), "error:", JSON.stringify(error));

        if (error) {
          console.error("[Push] Failed to save push token. Full error:", JSON.stringify(error));
        } else {
          console.log("[Push] Token saved successfully for user:", user.id);
        }
      });

      await PushNotifications.register();
      console.log("[Push] Registration called");

      // Retry once after 10 seconds if no token event fired
      setTimeout(async () => {
        if (!tokenReceived) {
          console.warn("[Push] No registration event after 10s — retrying register()");
          try {
            await PushNotifications.register();
            console.log("[Push] Retry register() called");
          } catch (err) {
            console.error("[Push] Retry register() failed:", err);
          }
        }
      }, 10_000);

      receivedHandle = await PushNotifications.addListener("pushNotificationReceived", (notification) => {
        console.log("[Push] Notification received (foreground):", JSON.stringify(notification));
        toast.info(notification.title ?? "New notification", {
          description: notification.body ?? undefined,
        });
      });

      actionHandle = await PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
        const data = action.notification.data as Record<string, string> | undefined;
        if (!data) return;

        if (data.action === "open_store") {
          // "New version available" broadcasts — take the tap straight to
          // the right store listing instead of just opening the app, which
          // did nothing useful for someone trying to update.
          void openAppStore();
        } else if (data.action === "rate_app") {
          // Only show the in-app review once per 30-day window to avoid fatigue
          const lastReviewKey = "last_review_prompt";
          const last = localStorage.getItem(lastReviewKey);
          const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
          if (!last || Date.now() - Number(last) > thirtyDaysMs) {
            InAppReview.requestReview()
              .then(() => {
                localStorage.setItem(lastReviewKey, String(Date.now()));
                console.log("[Push] In-app review requested");
              })
              .catch((err) => console.warn("[Push] In-app review failed:", err));
          }
        } else if (data.type === "nearby_invite") {
          // The invite card (NearbyInviteHost) shows itself on Home.
          navigate("/", { state: { activeTab: "home" } });
        } else if (data.invite_activity_id) {
          // A friend invited you to their plan — open its invite page.
          navigate(`/invite/${encodeURIComponent(data.invite_activity_id)}`);
        } else if (data.tab === "chat" && data.other_user_id) {
          navigate("/", { state: { activeTab: "chat", other_user_id: data.other_user_id } });
        } else if (data.tab === "chat" && data.activity_id) {
          navigate("/", { state: { activeTab: "chat", activityId: data.activity_id } });
        } else if (data.tab) {
          navigate("/", { state: { activeTab: data.tab } });
        } else if (data.screen === "events") {
          navigate("/", { state: { openEvents: true } });
        }
      });
    };

    setup().catch((err) => {
      console.error("[PushNotifications] Setup error:", err);
    });

    // Clear badge count whenever the app comes to the foreground
    const clearBadge = async () => {
      try {
        await PushNotifications.removeAllDeliveredNotifications();
        // Set badge to 0 via the Capacitor Badge plugin if available
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const BadgePlugin = (window as any)?.Capacitor?.Plugins?.Badge;
        if (BadgePlugin?.set) {
          await BadgePlugin.set({ count: 0 });
        }
      } catch (_) {
        // Badge API may not be available on all builds — ignore silently
      }
    };

    // Clear on initial mount (app just opened)
    clearBadge();

    // Clear each time the app returns to foreground
    let appStateHandle: { remove: () => Promise<void> } | null = null;
    App.addListener("appStateChange", ({ isActive }) => {
      if (isActive) clearBadge();
    }).then((h) => { appStateHandle = h; });

    return () => {
      registrationHandle?.remove();
      receivedHandle?.remove();
      actionHandle?.remove();
      appStateHandle?.remove();
    };
  }, [user, navigate]);
}
