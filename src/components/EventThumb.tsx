import { getActivityIcon } from "@/data/activityTypes";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { cn } from "@/lib/utils";

interface EventThumbProps {
  activityType: string;
  /** The event's own picture, when it has one. */
  imageUrl?: string | null;
  /** The organizer's photo: what shows when the event has neither a picture nor one of our activity icons. */
  hostAvatar?: string | null;
  hostName?: string | null;
  className?: string;
}

/** Small round thumbnail for an event in a list: its picture, else our activity icon, else the organizer's avatar. */
export function EventThumb({ activityType, imageUrl, hostAvatar, hostName, className }: EventThumbProps) {
  const icon = getActivityIcon(activityType);
  const avatar = getDisplayAvatarUrl(hostAvatar);
  const src = imageUrl || icon || avatar;
  return (
    <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100", className)}>
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" loading="lazy" />
      ) : (
        <span className="text-sm font-bold text-gray-500">{(hostName ?? "?").charAt(0).toUpperCase()}</span>
      )}
    </span>
  );
}
