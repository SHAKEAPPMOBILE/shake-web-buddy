import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getDisplayAvatarUrl } from "@/lib/avatar";
import { Ban, Loader2, Search, Undo2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface BlockRow {
  id: string;
  created_at: string;
  blocked_id: string;
  blocked_name: string | null;
  blocked_email: string | null;
  blocked_avatar: string | null;
  blocker_id: string;
  blocker_name: string | null;
  blocker_email: string | null;
  source: string;
  reason: string | null;
  description: string | null;
  times_blocked: number;
  times_reported: number;
}

const REASON_LABEL: Record<string, string> = {
  spam: "Spam",
  harassment: "Harassment",
  inappropriate_content: "Inappropriate content",
  fake_profile: "Fake profile",
  underage: "Underage user",
  other: "Other",
};

/** The path a block came from. Every block has one, so the admin can always say how it happened. */
const SOURCE_LABEL: Record<string, string> = {
  profile: "Blocked from their profile",
  report: "Blocked while reporting them",
  chat: "Blocked from a private chat",
  friends: "Blocked from the friends list",
  legacy_app: "Older app version, path not recorded",
};

const BASE = "https://mpgrjzubegorcijgfjri.supabase.co/functions/v1/admin-blocks";

/** Admin: who is blocked, by whom, why (the reason in the blocker's report, if they filed one), and a button to unblock. */
export function BlockedUsersTab({ adminPassword }: { adminPassword: string }) {
  const [rows, setRows] = useState<BlockRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<BlockRow | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${BASE}?password=${encodeURIComponent(adminPassword)}&action=list-blocks`);
      if (!res.ok) throw new Error("Failed to load blocked users");
      const data = await res.json();
      setRows(data?.blocks ?? []);
    } catch (e) {
      console.error("Error loading blocks:", e);
      toast({ title: "Failed to load blocked users", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  }, [adminPassword, toast]);

  useEffect(() => { load(); }, [load]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.blocked_name, r.blocked_email, r.blocker_name, r.blocker_email, r.reason, r.description, SOURCE_LABEL[r.source] ?? r.source].some((v) => (v ?? "").toLowerCase().includes(q)));
  }, [rows, query]);

  const unblock = async () => {
    if (!confirm) return;
    setBusy(true);
    try {
      const res = await fetch(`${BASE}?password=${encodeURIComponent(adminPassword)}&action=unblock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blockId: confirm.id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) throw new Error(data?.error || "Unblock failed");
      setRows((prev) => prev.filter((r) => r.id !== confirm.id));
      toast({ title: `${confirm.blocked_name ?? "User"} is unblocked for ${confirm.blocker_name ?? "that person"}` });
      setConfirm(null);
    } catch (e) {
      toast({ title: e instanceof Error ? e.message : "Unblock failed", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const person = (name: string | null, email: string | null, avatar?: string | null, size = "h-10 w-10") => (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar className={`${size} shrink-0`}>
        <AvatarImage src={getDisplayAvatarUrl(avatar) ?? avatar ?? undefined} alt={name ?? "Profile picture"} className="object-cover" />
        <AvatarFallback>{(name || "?").charAt(0).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <div className="font-medium truncate">{name || "Unnamed"}</div>
        {email && <div className="text-xs text-muted-foreground truncate">{email}</div>}
      </div>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Ban className="h-5 w-5" /> Blocked users</CardTitle>
        <CardDescription>
          Every block between two people, with the blocked person's picture. The reason is what the blocker said when they reported the person. Every block also shows the path it came from (profile, chat, friends list or a report), so none is unexplained.
          Unblocking removes that one block, so the blocker sees that person again.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center gap-2">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name, email or reason" className="pl-9" />
          </div>
          <Badge variant="secondary">{shown.length} block{shown.length === 1 ? "" : "s"}</Badge>
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>Refresh</Button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{rows.length === 0 ? "No one is blocked." : "No block matches that search."}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Blocked person</TableHead>
                  <TableHead>Blocked by</TableHead>
                  <TableHead>Why</TableHead>
                  <TableHead>When</TableHead>
                  <TableHead className="text-right"> </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="max-w-[220px]">
                      {person(r.blocked_name, r.blocked_email, r.blocked_avatar, "h-12 w-12")}
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Badge variant={r.times_blocked >= 3 ? "destructive" : "outline"}>blocked by {r.times_blocked}</Badge>
                        <Badge variant={r.times_reported >= 2 ? "destructive" : "outline"}>reported {r.times_reported}×</Badge>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-[200px]">{person(r.blocker_name, r.blocker_email)}</TableCell>
                    <TableCell className="max-w-[260px]">
                      {r.reason ? (
                        <>
                          <Badge variant="secondary">{REASON_LABEL[r.reason] ?? r.reason}</Badge>
                          {r.description && <p className="mt-1 text-xs text-muted-foreground whitespace-pre-wrap break-words">{r.description}</p>}
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">No report filed</span>
                      )}
                      <div className="mt-1 text-xs font-medium">{SOURCE_LABEL[r.source] ?? r.source}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{new Date(r.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</TableCell>
                    <TableCell className="text-right">
                      <Button size="sm" variant="outline" onClick={() => setConfirm(r)}><Undo2 className="mr-1 h-4 w-4" /> Unblock</Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <AlertDialog open={!!confirm} onOpenChange={(o) => { if (!o && !busy) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unblock {confirm?.blocked_name ?? "this person"}?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.blocker_name ?? "The person who blocked them"} will see {confirm?.blocked_name ?? "them"} again in their feed and chats.
              {confirm?.reason ? ` They blocked them after reporting: ${REASON_LABEL[confirm.reason] ?? confirm.reason}.` : ""} Only do this if you are sure the block was a mistake.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep blocked</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); unblock(); }} disabled={busy}>{busy ? "Unblocking…" : "Unblock"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
