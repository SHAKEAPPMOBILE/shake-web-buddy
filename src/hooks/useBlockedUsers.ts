import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

// Stable reference — `data: blockedIds = []` would otherwise hand back a new
// array literal on every render while the query is disabled/pending, which
// broke effects elsewhere that depend on blockedUserIds (see
// GlobalParticipantsSection's mount/subscribe effect).
const EMPTY_BLOCKED_IDS: string[] = [];

/** Where a block was made. Must match the user_blocks_source_check constraint. */
export type BlockSource = "profile" | "report" | "chat" | "friends";

export function useBlockedUsers() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const { data: blockedIds = EMPTY_BLOCKED_IDS, isLoading } = useQuery({
    queryKey: ["user-blocks", user?.id ?? ""],
    queryFn: async () => {
      if (!user) return [];
      const { data, error } = await supabase
        .from("user_blocks")
        .select("blocked_id")
        .eq("blocker_id", user.id);
      if (error) throw error;
      return (data ?? []).map((r) => r.blocked_id);
    },
    enabled: !!user?.id,
  });

  const blockUser = useMutation({
    mutationFn: async ({ blockedId, source }: { blockedId: string; source: BlockSource }) => {
      if (!user) throw new Error("Not authenticated");
      if (blockedId === user.id) throw new Error("Cannot block yourself");
      const { error } = await supabase.from("user_blocks").insert({
        blocker_id: user.id,
        blocked_id: blockedId,
        source,
      });
      if (error) throw error;
    },
    onSuccess: (_, { blockedId }) => {
      queryClient.setQueryData<string[]>(
        ["user-blocks", user?.id ?? ""],
        (prev) => (prev ? [...prev, blockedId] : [blockedId])
      );
      queryClient.invalidateQueries({ queryKey: ["user-blocks"] });
      queryClient.invalidateQueries({ queryKey: ["greetings"] });
    },
  });

  const unblockUser = useMutation({
    mutationFn: async (blockedId: string) => {
      if (!user) throw new Error("Not authenticated");
      const { error } = await supabase
        .from("user_blocks")
        .delete()
        .eq("blocker_id", user.id)
        .eq("blocked_id", blockedId);
      if (error) throw error;
    },
    onSuccess: (_, blockedId) => {
      queryClient.setQueryData<string[]>(
        ["user-blocks", user?.id ?? ""],
        (prev) => (prev ? prev.filter((id) => id !== blockedId) : [])
      );
      queryClient.invalidateQueries({ queryKey: ["user-blocks"] });
      queryClient.invalidateQueries({ queryKey: ["greetings"] });
    },
  });

  return {
    blockedUserIds: blockedIds,
    isLoading,
    /** `source` is the path the block came from; the admin Blocked tab shows it next to the reason. */
    blockUser: (blockedId: string, source: BlockSource = "profile") => blockUser.mutateAsync({ blockedId, source }),
    unblockUser: unblockUser.mutateAsync,
    isBlocking: blockUser.isPending,
  };
}
