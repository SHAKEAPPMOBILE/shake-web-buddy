import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLanguage, supportedLanguages, translatedLanguages } from "@/contexts/LanguageContext";

/**
 * Small language picker pinned to the top-right of a screen: flag + code, and a
 * short list of the translated languages under it. Meant for the very first
 * screens (welcome, login, public plan pages) so nobody has to hunt for it.
 */
export function LanguagePill({ className }: { className?: string }) {
  const { selectedLanguage, setSelectedLanguage } = useLanguage();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const languages = supportedLanguages.filter((l) => translatedLanguages.includes(l.code));
  // A language without a translation still resolves to English text, so show English then.
  const current = languages.find((l) => l.code === selectedLanguage.code) ?? languages[0];

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  return (
    <div
      ref={ref}
      className={cn("fixed right-4 z-50", className)}
      style={{ top: "calc(env(safe-area-inset-top, 0px) + 0.75rem)" }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Language"
        aria-expanded={open}
        className="flex h-9 items-center gap-1.5 rounded-full border border-black/10 bg-white/90 px-3 text-sm font-semibold text-black shadow-sm backdrop-blur active:scale-95"
      >
        <span className="text-base leading-none">{current.flag}</span>
        <span>{current.code.toUpperCase()}</span>
        <ChevronDown className={cn("h-3.5 w-3.5 text-black/50 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="absolute right-0 mt-2 max-h-[60vh] w-56 overflow-y-auto rounded-2xl border border-black/10 bg-white py-1.5 shadow-xl">
          {languages.map((l) => (
            <button
              key={l.code}
              type="button"
              onClick={() => { setSelectedLanguage(l); setOpen(false); }}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-black active:bg-black/5"
            >
              <span className="text-lg leading-none">{l.flag}</span>
              <span className="flex-1">{l.nativeName}</span>
              {l.code === current.code && <Check className="h-4 w-4 text-blue-600" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
