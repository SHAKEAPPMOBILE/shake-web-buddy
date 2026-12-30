// Stand-alone build of the retreats pages (see vite.config.ts and vercel.json on this branch).
// It is shown at www.shakeapp.today/retreats through Vercel routing rules, next to the main site,
// so every link that leaves /retreats has to be a full page load.
import React, { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import "./index.css";
import "@fontsource/space-grotesk/700.css";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { NotificationProvider } from "@/components/notifications/NotificationProvider";
import { RetreatsTab } from "@/components/admin/RetreatsTab";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Retreats from "./pages/Retreats";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** /retreats/admin: the same Retreats tab as in /admin, with the same password. */
function RetreatsAdmin() {
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const signIn = (e: FormEvent) => {
    e.preventDefault();
    queryClient.clear();
    setPassword(typed);
  };
  return (
    <main className="h-[100dvh] overflow-y-auto bg-background p-5 sm:p-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <h1 className="font-display text-3xl font-bold text-foreground">Retreat bookings</h1>
        <form onSubmit={signIn} className={password ? "hidden" : "flex max-w-md items-end gap-3"}>
          <div className="flex-1">
            <Label htmlFor="admin-password">Admin password</Label>
            <Input id="admin-password" type="password" autoComplete="current-password" required value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <Button type="submit">Open</Button>
        </form>
        {password && (
          <>
            <RetreatsTab adminPassword={password} />
            <Button variant="outline" onClick={() => { setPassword(""); setTyped(""); queryClient.clear(); }}>Sign out</Button>
          </>
        )}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <NotificationProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/retreats/admin" element={<RetreatsAdmin />} />
              <Route path="/retreats/:slug?" element={<Retreats />} />
              <Route path="*" element={<Retreats />} />
            </Routes>
          </BrowserRouter>
        </NotificationProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
