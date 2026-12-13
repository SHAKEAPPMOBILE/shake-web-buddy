import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Heart } from "lucide-react";
import { getMembership, loadMembershipProduct, openMembershipSheet, type Membership } from "@/lib/membership";

/** Profile row: where membership stands and how to open it (App Review also needs to find the purchase). */
export function MembershipRow() {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<{ m: Membership; price: string } | null>(null);
  useEffect(() => {
    let alive = true;
    void Promise.all([getMembership(), loadMembershipProduct()]).then(([m, p]) => { if (alive && m && p) setState({ m, price: p.priceString }); });
    return () => { alive = false; };
  }, []);
  if (!state) return null;
  const { m, price } = state;
  const date = new Date(m.freeUntil).toLocaleDateString(i18n.language, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <button type="button" onClick={openMembershipSheet} className="w-full flex items-center gap-3 px-4 py-3 hover:bg-gray-50 transition-colors text-left">
      <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: "conic-gradient(from 210deg, #f97316, #eab308, #22c55e, #3b82f6, #8b5cf6, #ec4899, #f43f5e, #f97316)" }}>
        <Heart className="w-5 h-5 fill-white text-white" />
      </div>
      <div className="flex-1">
        <span className="text-sm font-medium text-gray-900">{t("membership.row", "SHAKE membership")}</span>
        <p className="text-xs text-gray-400">
          {m.member ? t("membership.rowActive", "Active. Thank you.") : m.due ? t("membership.rowDue", "{{price}} a month", { price }) : t("membership.titleFree", "Free until {{date}}", { date })}
        </p>
      </div>
      <ChevronRight className="w-4 h-4 text-gray-300" />
    </button>
  );
}
