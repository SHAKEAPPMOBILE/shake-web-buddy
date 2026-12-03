import { useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import screen1 from "@/assets/onboarding/screen_1cat.png";
import screen2 from "@/assets/onboarding/screen_2god.png";
import screen3 from "@/assets/onboarding/screen_3man.png";

interface OnboardingScreensProps {
  onComplete: () => void | Promise<void>;
  userName?: string | null;
}

const SCREENS = [
  { image: screen1, titleKey: "tourDiscoverTitle", titleNamedKey: "tourDiscoverTitleNamed", subtitleKey: "tourDiscoverSubtitle" },
  { image: screen2, titleKey: "tourChatTitle", titleNamedKey: "tourChatTitleNamed", subtitleKey: "tourChatSubtitle" },
  { image: screen3, titleKey: "tourHangoutTitle", titleNamedKey: "tourHangoutTitleNamed", subtitleKey: "tourHangoutSubtitle" },
];

// One eye per illustration winks now and then. Positions are in the source image's own pixels (900 wide, the top 820 shown);
// the lid is a small disc in the fur / skin colour that closes and opens over the eye. `arc` draws the closed-eye line on the man's skin.
const WINKS: { x: number; y: number; r: number; color: string; arc?: boolean; delay: string }[] = [
  { x: 435, y: 534, r: 26, color: "#17171d", delay: "0.6s" },   // the cat's right eye
  { x: 332, y: 547, r: 11, color: "#7f4431", delay: "1.4s" },   // the dog's left eye
  { x: 435, y: 460, r: 24, color: "#dc9460", arc: true, delay: "1s" }, // the man winks behind his glasses
];

/** Minimum horizontal drag (px) to register as a swipe. */
const SWIPE_THRESHOLD = 40;

export function OnboardingScreens({ onComplete, userName }: OnboardingScreensProps) {
  const { t } = useTranslation();
  const [current, setCurrent] = useState(0);
  const pointerStartX = useRef<number | null>(null);
  const isLast = current === SCREENS.length - 1;
  const firstName = userName?.trim().split(/\s+/)[0] || null;

  const goTo = (index: number) => {
    if (index >= 0 && index < SCREENS.length) setCurrent(index);
  };

  const handleNext = async () => {
    if (!isLast) {
      setCurrent((c) => c + 1);
    } else {
      await onComplete();
    }
  };

  // Pointer-based swipe (works for both touch and mouse)
  const handlePointerDown = (e: React.PointerEvent) => {
    pointerStartX.current = e.clientX;
  };
  const handlePointerUp = (e: React.PointerEvent) => {
    if (pointerStartX.current === null) return;
    const delta = e.clientX - pointerStartX.current;
    pointerStartX.current = null;
    if (Math.abs(delta) < SWIPE_THRESHOLD) return;
    if (delta < 0) goTo(current + 1); // swipe left  → next
    else goTo(current - 1);           // swipe right → prev
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center select-none overflow-y-auto"
      // Matches the mockups' own baked-in background (rgb(242,241,236),
      // sampled directly from the source PNGs) exactly, so there's no
      // visible seam where the transparent-edged illustration meets the
      // page background.
      style={{ background: "#F2F1EC" }}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {/* Centered mobile-width column — on a wide desktop viewport this keeps
          the illustration at its natural proportions instead of stretching
          full-bleed, which is what was over-zooming/cropping it. */}
      <div className="w-full max-w-md flex flex-col flex-1">
        {/* Illustration area. The source mockups are 900×1900 with the
            illustration occupying the top 820px (~43%) and the rest baked-in
            text/dots/button below it — aspect-ratio (not a fixed vh height)
            is what makes object-cover crop exactly that boundary regardless
            of viewport width, so it doesn't double up with the live text/
            controls rendered below. */}
        <div
          className="relative overflow-hidden w-full shrink-0"
          style={{ aspectRatio: "900 / 820" }}
        >
          {SCREENS.map((s, i) => (
            <img
              key={i}
              src={s.image}
              alt=""
              draggable={false}
              className={cn(
                "absolute inset-0 w-full h-full object-cover object-top transition-opacity duration-500",
                i === current ? "opacity-100" : "opacity-0"
              )}
            />
          ))}
          {/* The wink: only on the illustration being shown */}
          <span
            key={`wink-${current}`}
            aria-hidden="true"
            className="onb-wink"
            style={{
              left: `${((WINKS[current].x - WINKS[current].r) / 900) * 100}%`,
              top: `${((WINKS[current].y - WINKS[current].r) / 820) * 100}%`,
              width: `${((WINKS[current].r * 2) / 900) * 100}%`,
              aspectRatio: "1",
              background: WINKS[current].color,
              animationDelay: WINKS[current].delay,
            }}
          >
            {WINKS[current].arc && <i className="onb-wink-arc" />}
          </span>
        </div>

      {/* Text + controls — sits on the same warm background as the illustration */}
      <div
        className="flex-1 flex flex-col px-8 pt-6"
        style={{ paddingBottom: "max(env(safe-area-inset-bottom, 0px), 2rem)" }}
      >
        {/* Headline + subtext — fixed min-height so dots/button don't jump */}
        <div className="flex-1">
          <h1
            key={`h-${current}`}
            className="text-[1.75rem] font-bold leading-tight text-gray-900 mb-3 animate-in fade-in slide-in-from-bottom-2 duration-300"
          >
            {firstName
              ? t(`onboarding.${SCREENS[current].titleNamedKey}`, { name: firstName })
              : t(`onboarding.${SCREENS[current].titleKey}`)}
          </h1>
          <p
            key={`p-${current}`}
            className="text-base text-gray-500 leading-relaxed animate-in fade-in slide-in-from-bottom-2 duration-300"
          >
            {t(`onboarding.${SCREENS[current].subtitleKey}`)}
          </p>
        </div>

        {/* Progress dots */}
        <div className="flex justify-center gap-2 mb-5">
          {SCREENS.map((_, i) => (
            <button
              key={i}
              onClick={() => goTo(i)}
              aria-label={`Go to screen ${i + 1}`}
              className={cn(
                "h-2 rounded-full transition-all duration-300",
                i === current ? "w-6 bg-gray-900" : "w-2 bg-gray-900/25"
              )}
            />
          ))}
        </div>

        {/* CTA button — purple to match the mockup */}
        <button
          onClick={handleNext}
          className="w-full h-14 rounded-full text-base font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80"
          style={{ background: "linear-gradient(to right, #1d4ed8, #4F46E5)" }}
        >
          {isLast ? t("onboarding.getStarted") : t("onboarding.tourContinue")}
        </button>
      </div>
      </div>
    </div>
  );
}
