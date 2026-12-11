import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCountdownParts, getShakeEventStart } from "@/data/activityTypes";

interface EventCountdownProps {
  activityType: string;
  /** The plan's scheduled_for (only its day matters; the start time is fixed per activity type). */
  eventDate?: string | null;
}

/**
 * "We meet in 0 days 18 hours 24 min 01 sec" for SHAKE's own Dinner and Brunch, from one day before until the
 * start. Renders nothing for any other plan or outside that window.
 */
export function EventCountdown({ activityType, eventDate }: EventCountdownProps) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const start = getShakeEventStart(activityType, eventDate);
  const parts = start ? getCountdownParts(start, now) : null;
  if (!parts) return null;

  const cells: Array<[number, string]> = [
    [parts.days, t("eventCountdown.days", "days")],
    [parts.hours, t("eventCountdown.hours", "hours")],
    [parts.minutes, t("eventCountdown.min", "min")],
    [parts.seconds, t("eventCountdown.sec", "sec")],
  ];

  return (
    <div
      className="shrink-0 bg-white px-4 pb-3 pt-1 text-center"
      role="timer"
      aria-label={t("eventCountdown.meetIn", "We meet in")}
    >
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-gray-500">
        {t("eventCountdown.meetIn", "We meet in")}
      </p>
      <div className="flex items-stretch justify-center gap-2">
        {cells.map(([value, label]) => (
          <div
            key={label}
            className="flex min-w-[58px] flex-col items-center rounded-2xl px-2 py-1.5 text-white shadow-sm"
            style={{ background: "linear-gradient(135deg, #8b5cf6 0%, #ec4899 100%)" }}
          >
            <span className="text-2xl font-extrabold leading-none tabular-nums">{String(value).padStart(2, "0")}</span>
            <span className="mt-1 text-[10px] font-medium uppercase leading-none tracking-wide text-white/85">{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
