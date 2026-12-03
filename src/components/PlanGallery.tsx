import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** A plan's pictures in order: the cover first, then the extras (skipping blanks and repeats). */
export function planImages(cover?: string | null, extras?: (string | null)[] | null): string[] {
  const out: string[] = [];
  for (const u of [cover, ...(extras ?? [])]) if (u && !out.includes(u)) out.push(u);
  return out;
}

interface PlanGalleryProps {
  images: string[];
  alt?: string;
  className?: string;
  imgClassName?: string;
  /** Where the page dots sit; the feed keeps them clear of the status bar and the title. */
  dotsClassName?: string;
}

/**
 * Swipe sideways through a plan's pictures. One picture renders as a plain image (no dots, no scroller),
 * so plans with a single photo look exactly as before. Vertical swipes still belong to the page around it.
 */
export function PlanGallery({ images, alt = "", className, imgClassName, dotsClassName }: PlanGalleryProps) {
  const [index, setIndex] = useState(0);
  const scrollerRef = useRef<HTMLDivElement>(null);

  if (images.length <= 1) {
    return images[0] ? <img src={images[0]} alt={alt} className={cn("h-full w-full object-cover", className, imgClassName)} /> : null;
  }

  return (
    <div className={cn("relative h-full w-full", className)}>
      <div
        ref={scrollerRef}
        className="flex h-full w-full snap-x snap-mandatory overflow-x-auto overflow-y-hidden [&::-webkit-scrollbar]:hidden"
        style={{ scrollbarWidth: "none", WebkitOverflowScrolling: "touch", overscrollBehaviorX: "contain" }}
        onScroll={() => {
          const el = scrollerRef.current;
          if (!el || !el.clientWidth) return;
          setIndex(Math.max(0, Math.min(images.length - 1, Math.round(el.scrollLeft / el.clientWidth))));
        }}
      >
        {images.map((src, i) => (
          <img
            key={`${src}-${i}`}
            src={src}
            alt={i === 0 ? alt : ""}
            loading={i === 0 ? "eager" : "lazy"}
            draggable={false}
            className={cn("h-full w-full shrink-0 snap-center object-cover", imgClassName)}
          />
        ))}
      </div>
      <div className={cn("pointer-events-none absolute left-0 right-0 flex justify-center gap-1.5", dotsClassName ?? "top-3")} aria-hidden="true">
        {images.map((_, i) => (
          <span
            key={i}
            className={cn("h-1.5 rounded-full bg-white shadow transition-all", i === index ? "w-4 opacity-100" : "w-1.5 opacity-50")}
          />
        ))}
      </div>
    </div>
  );
}
