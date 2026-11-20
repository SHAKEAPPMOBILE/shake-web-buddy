import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InterestsAccordion } from "@/components/InterestsAccordion";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the new interests are saved, so the search can run again. */
  onSaved: () => void;
}

/** "Find on the web" found little: let the person add interests, then search again. */
export function DiscoverInterestsSheet({ open, onOpenChange, onSaved }: Props) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [selected, setSelected] = useState<string[]>([]);
  const [original, setOriginal] = useState("");
  const [saving, setSaving] = useState(false);
  const [shaking, setShaking] = useState(false);

  useEffect(() => {
    if (!open || !user?.id) return;
    supabase.from("profiles").select("interests").eq("user_id", user.id).maybeSingle().then(({ data }) => {
      const list = ((data?.interests as string[] | null) ?? []);
      setSelected(list);
      setOriginal([...list].sort().join("|"));
    });
  }, [open, user?.id]);

  const changed = [...selected].sort().join("|") !== original;

  const save = async () => {
    if (!user?.id || saving) return;
    setSaving(true);
    const { error } = await supabase.from("profiles").update({ interests: selected.length ? selected : null }).eq("user_id", user.id);
    setSaving(false);
    if (error) return;
    onOpenChange(false);
    if (changed) onSaved();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-gray-900">{t("discover.updateTitle", "What are you into?")}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground -mt-2">{t("discover.updateSub", "Add more interests and we'll search again 🧐")}</p>
        <InterestsAccordion
          startClosed
          selected={selected}
          onToggle={(i) => setSelected((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]))}
          shaking={shaking}
          onShakingEnd={() => setShaking(false)}
        />
        <button
          type="button"
          onClick={save}
          disabled={saving || !changed}
          className="w-full py-3 rounded-full bg-gray-900 text-white text-sm font-semibold disabled:opacity-40"
        >
          {t("discover.saveSearch", "Save and search again")}
        </button>
      </DialogContent>
    </Dialog>
  );
}
