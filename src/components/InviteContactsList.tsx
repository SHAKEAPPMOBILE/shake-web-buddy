import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Capacitor } from "@capacitor/core";
import { Check, Mail, MessageCircle, MessageSquare, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { LoadingSpinner } from "@/components/LoadingSpinner";
import { useAuth } from "@/contexts/AuthContext";
import { useReferralCode, getReferralLink } from "@/hooks/useReferralCode";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/lib/app-toast";
import { firstName, loadInvited, saveInvited, smsUrl, whatsappUrl, type InvitableContact } from "@/lib/inviteContacts";

const SHOWN = 60; // a phone can hold thousands of contacts; search narrows the list instead of rendering them all

/** Opens a chat / message app with the text already written. On the phone the system takes over; on the web a new tab does. */
function openExternal(url: string) {
  if (Capacitor.isNativePlatform()) window.location.href = url;
  else window.open(url, "_blank", "noopener");
}

/**
 * Contacts who are not on SHAKE yet, each with one-tap ways to invite them. WhatsApp and text open on the member's own
 * phone with a personal message and their referral link (free, and it comes from them); email goes through us as a
 * personal invite from the member's name.
 */
export function InviteContactsList({ contacts }: { contacts: InvitableContact[] }) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { referralCode } = useReferralCode(user?.id);
  const [query, setQuery] = useState("");
  const [invited, setInvited] = useState<Set<string>>(() => loadInvited());
  const [sendingEmail, setSendingEmail] = useState<string | null>(null);

  const link = getReferralLink(referralCode);
  const lang = i18n.language?.startsWith("es") ? "es" : i18n.language?.startsWith("pt") ? "pt" : "en";
  const ios = Capacitor.getPlatform() === "ios";

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    // Not-yet-invited people first, so the list shrinks as the member works through it.
    const pool = q ? contacts.filter((c) => c.name.toLowerCase().includes(q)) : contacts;
    return [...pool].sort((a, b) => Number(invited.has(a.key)) - Number(invited.has(b.key))).slice(0, SHOWN);
  }, [contacts, query, invited]);

  const markInvited = (key: string) => {
    setInvited((prev) => {
      const next = new Set(prev).add(key);
      saveInvited(next);
      return next;
    });
  };

  const message = (c: InvitableContact) =>
    t("friends.inviteMessage", "Hey {{name}}! I'm using SHAKE to join dinners, brunches and events with new people. Join a plan with me: {{link}}", {
      name: firstName(c.name),
      link,
    });

  const inviteByEmail = async (c: InvitableContact) => {
    if (!c.email || sendingEmail) return;
    setSendingEmail(c.key);
    try {
      const { data, error } = await supabase.functions.invoke("invite-contact-email", { body: { email: c.email, name: firstName(c.name), lang } });
      if (error) throw error;
      if (data?.ok) {
        markInvited(c.key);
        toast.success(t("friends.inviteSent", "Invite sent to {{name}}", { name: firstName(c.name) }));
      } else if (data?.reason === "already_member") {
        markInvited(c.key);
        toast.info(t("friends.alreadyOnShake", "{{name}} is already on SHAKE", { name: firstName(c.name) }));
      } else if (data?.reason === "already_invited") {
        markInvited(c.key);
        toast.info(t("friends.alreadyInvited", "You already invited {{name}}", { name: firstName(c.name) }));
      } else if (data?.reason === "limit") {
        toast.error(t("friends.inviteLimit", "That's enough emails for today. Try WhatsApp or text, or come back tomorrow."));
      } else {
        toast.error(t("friends.inviteFailed", "Couldn't send that invite. Try again."));
      }
    } catch {
      toast.error(t("friends.inviteFailed", "Couldn't send that invite. Try again."));
    } finally {
      setSendingEmail(null);
    }
  };

  if (contacts.length === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-10">
        {t("friends.noOneToInvite", "Everyone in your contacts with a phone or email is already on SHAKE.")}
      </p>
    );
  }

  const pill = "flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium disabled:opacity-50";

  return (
    <div className="flex-1 flex flex-col min-h-0 gap-3">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("friends.searchContacts", "Search your contacts…")}
          className="pl-9"
        />
      </div>
      <div className="flex-1 overflow-y-auto -mx-2 px-2 space-y-1">
        {visible.length === 0 && (
          <p className="text-sm text-muted-foreground text-center py-8">{t("friends.noSearchResults", "No one found with that name.")}</p>
        )}
        {visible.map((c) => (
          <div key={c.key} className="flex items-center gap-3 py-2">
            <Avatar className="w-10 h-10">
              <AvatarFallback>{c.name.charAt(0).toUpperCase()}</AvatarFallback>
            </Avatar>
            <p className="flex-1 min-w-0 text-sm font-medium truncate">{c.name}</p>
            {invited.has(c.key) ? (
              <span className="flex items-center gap-1 text-xs text-muted-foreground shrink-0">
                <Check className="w-3.5 h-3.5" /> {t("friends.invited", "Invited")}
              </span>
            ) : (
              <div className="flex items-center gap-1.5 shrink-0">
                {c.phone && (
                  <button
                    type="button"
                    aria-label="WhatsApp"
                    className={`${pill} border-green-600/30 text-green-700 bg-green-50`}
                    onClick={() => { openExternal(whatsappUrl(c.phone, message(c))); markInvited(c.key); }}
                  >
                    <MessageCircle className="w-3.5 h-3.5" /> WhatsApp
                  </button>
                )}
                {c.phone && (
                  <button
                    type="button"
                    aria-label={t("friends.text", "Text")}
                    className={`${pill} border-gray-300 text-gray-700`}
                    onClick={() => { openExternal(smsUrl(c.phone!, message(c), ios)); markInvited(c.key); }}
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                  </button>
                )}
                {c.email && (
                  <button
                    type="button"
                    aria-label="Email"
                    disabled={sendingEmail !== null}
                    className={`${pill} border-gray-300 text-gray-700`}
                    onClick={() => inviteByEmail(c)}
                  >
                    {sendingEmail === c.key ? <LoadingSpinner size="sm" /> : <Mail className="w-3.5 h-3.5" />}
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
        {contacts.length > SHOWN && !query && (
          <p className="text-xs text-muted-foreground text-center py-2">
            {t("friends.searchForMore", "Search to find someone else in your {{count}} contacts.", { count: contacts.length })}
          </p>
        )}
      </div>
    </div>
  );
}
