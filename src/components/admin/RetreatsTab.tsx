import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RETREATS, ROOM_LABELS, type RetreatRoom } from "@/data/retreats";
import { toast } from "@/lib/app-toast";
import { formatEur } from "@/lib/formatEur";

interface Reservation {
  id: string;
  retreat_slug: string;
  room: RetreatRoom;
  guests: number;
  name: string;
  email: string;
  whatsapp: string | null;
  note: string | null;
  total_eur: number;
  code: string | null;
  percent_off: number;
  amount_paid_cents: number | null;
  status: "pending" | "reserved" | "waitlist" | "cancelled";
  created_at: string;
}

interface Code {
  code: string;
  percent_off: number;
  max_people: number | null;
  label: string | null;
  active: boolean;
}

const placeOf = (slug: string) => RETREATS.find((r) => r.slug === slug)?.place ?? slug;
const people = (rows: Reservation[]) => rows.reduce((n, r) => n + r.guests, 0);
const paidEur = (rows: Reservation[]) => rows.reduce((n, r) => n + (r.amount_paid_cents ?? 0) / 100, 0);
const value = (rows: Reservation[]) => rows.reduce((n, r) => n + Number(r.total_eur), 0);

export function RetreatsTab({ adminPassword }: { adminPassword: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ code: "", percentOff: "10", maxPeople: "", label: "" });

  const call = async (payload: Record<string, unknown>) => {
    const response = await fetch("https://mpgrjzubegorcijgfjri.supabase.co/functions/v1/retreat-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: adminPassword, ...payload }),
    });
    const result = await response.json();
    if (!result.success) throw new Error(result.error || "Something went wrong");
    return result;
  };

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin-retreats"],
    queryFn: async () => (await call({ action: "list" })) as { reservations: Reservation[]; codes: Code[] },
  });

  const change = useMutation({
    mutationFn: call,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["admin-retreats"] }),
    onError: (err) => toast.error(err instanceof Error ? err.message : "Something went wrong"),
  });

  const createCode = (e: FormEvent) => {
    e.preventDefault();
    change.mutate(
      { action: "create-code", ...form, percentOff: Number(form.percentOff) },
      { onSuccess: () => { toast.success("Code created"); setForm({ code: "", percentOff: "10", maxPeople: "", label: "" }); } },
    );
  };

  if (isLoading) return <Loader2 className="mx-auto my-12 animate-spin" />;
  if (error || !data) {
    return <p className="p-6">Couldn't load retreats. Check that the retreat-admin function and the retreat tables are set up in Supabase.</p>;
  }

  const { reservations, codes } = data;
  const reserved = reservations.filter((r) => r.status === "reserved");

  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-3">
        {RETREATS.map((r) => {
          const rows = reserved.filter((x) => x.retreat_slug === r.slug);
          return (
            <Card key={r.slug}>
              <CardHeader className="pb-2">
                <CardTitle className="text-lg">{r.place}, {r.country}</CardTitle>
                <CardDescription>{r.dates}</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-2xl font-bold">{people(rows)} of 16 places</p>
                <p className="text-sm text-muted-foreground">{formatEur(paidEur(rows))} paid</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Reservations</CardTitle>
          <CardDescription>Pending means the guest is still on the Stripe payment page.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {reservations.length === 0 ? <p>No reservations yet.</p> : (
            <Table>
              <TableHeader>
                <TableRow>
                  {["Date", "Retreat", "Guest", "Room", "People", "Total", "Code", "Status", ""].map((h) => <TableHead key={h}>{h}</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody>
                {reservations.map((r) => (
                  <TableRow key={r.id} className={r.status === "cancelled" ? "opacity-50" : ""}>
                    <TableCell className="whitespace-nowrap">{new Date(r.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</TableCell>
                    <TableCell className="whitespace-nowrap">{placeOf(r.retreat_slug)}</TableCell>
                    <TableCell>
                      <p className="font-medium">{r.name}</p>
                      <a href={`mailto:${r.email}`} className="text-sm underline">{r.email}</a>
                      {r.whatsapp && <p className="text-sm">{r.whatsapp}</p>}
                      {r.note && <p className="max-w-xs text-sm text-muted-foreground">{r.note}</p>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{ROOM_LABELS[r.room]}</TableCell>
                    <TableCell>{r.guests}</TableCell>
                    <TableCell>{formatEur(Number(r.total_eur))}</TableCell>
                    <TableCell className="whitespace-nowrap">{r.code ? `${r.code} (-${r.percent_off}%)` : ""}</TableCell>
                    <TableCell><Badge variant={r.status === "reserved" ? "default" : "secondary"}>{r.amount_paid_cents ? (r.status === "cancelled" ? "cancelled, was paid" : "paid") : r.status}</Badge></TableCell>
                    <TableCell>
                      {(r.status === "reserved" || r.status === "waitlist") && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={change.isPending}
                          onClick={() => { if (window.confirm(`Cancel ${r.name}'s reservation? They won't be emailed.${r.amount_paid_cents ? " This doesn't refund them: do that in Stripe." : ""}`)) change.mutate({ action: "cancel-reservation", id: r.id }); }}
                        >
                          Cancel
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Discount codes</CardTitle>
          <CardDescription>Give each affiliate their own code to see who brings bookings.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <form onSubmit={createCode} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div><Label htmlFor="rc-code">Code</Label><Input id="rc-code" required maxLength={30} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></div>
            <div><Label htmlFor="rc-pct">% off</Label><Input id="rc-pct" required type="number" min={1} max={100} value={form.percentOff} onChange={(e) => setForm({ ...form, percentOff: e.target.value })} /></div>
            <div><Label htmlFor="rc-max">Max people (optional)</Label><Input id="rc-max" type="number" min={1} value={form.maxPeople} onChange={(e) => setForm({ ...form, maxPeople: e.target.value })} /></div>
            <div><Label htmlFor="rc-label">Given to (optional)</Label><Input id="rc-label" maxLength={100} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></div>
            <Button type="submit" disabled={change.isPending}>Create code</Button>
          </form>

          {codes.length > 0 && (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>{["Code", "Discount", "Given to", "People", "Booked", ""].map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow>
                </TableHeader>
                <TableBody>
                  {codes.map((c) => {
                    const rows = reservations.filter((r) => r.code === c.code && (r.status === "reserved" || r.status === "waitlist"));
                    return (
                      <TableRow key={c.code} className={c.active ? "" : "opacity-50"}>
                        <TableCell className="font-medium">{c.code}</TableCell>
                        <TableCell>{c.percent_off}%</TableCell>
                        <TableCell>{c.label}</TableCell>
                        <TableCell>{people(rows)}{c.max_people ? ` of ${c.max_people}` : ""}</TableCell>
                        <TableCell>{formatEur(value(rows))}</TableCell>
                        <TableCell>
                          <Button variant="outline" size="sm" disabled={change.isPending} onClick={() => change.mutate({ action: "set-code-active", code: c.code, active: !c.active })}>
                            {c.active ? "Turn off" : "Turn on"}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
