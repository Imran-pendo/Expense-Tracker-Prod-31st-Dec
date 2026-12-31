import { useCallback, useEffect, useState } from "react";
import {
  addContribution,
  createGoal,
  deleteGoal,
  getGoalsByWorkspaceId,
  updateGoal,
} from "@/lib/db/repositories/goals.repo";
import { useDataChanged } from "@/shared/lib/data-events";
import { trackEvent } from "@/lib/analytics";
import { trackGoalReached } from "../lib/goal-projection";
import type { Goal, GoalContribution } from "@/types";

export interface UseGoalsReturn {
  goals: Goal[];
  isLoading: boolean;
  addGoal: (goal: Omit<Goal, "id" | "contributions" | "createdAt" | "updatedAt">) => Promise<void>;
  editGoal: (goal: Goal) => Promise<void>;
  removeGoal: (id: string) => Promise<void>;
  contribute: (goalId: string, contribution: Omit<GoalContribution, "id">) => Promise<void>;
  reload: () => Promise<void>;
}

export function useGoals(workspaceId: string): UseGoalsReturn {
  const [goals, setGoals] = useState<Goal[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const reload = useCallback(async () => {
    setIsLoading(true);
    try {
      setGoals(await getGoalsByWorkspaceId(workspaceId));
    } finally {
      setIsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads data from IndexedDB on mount; existing pattern
    reload();
  }, [reload]);

  useDataChanged(reload);

  const addGoal = useCallback(
    async (goal: Omit<Goal, "id" | "contributions" | "createdAt" | "updatedAt">) => {
      const now = new Date().toISOString();
      await createGoal({
        ...goal,
        id: crypto.randomUUID(),
        contributions: [],
        createdAt: now,
        updatedAt: now,
      });
      // A new savings goal was stored.
      trackEvent("Goal created", {
        target_amount: goal.targetAmount,
        has_deadline: !!goal.deadline,
      });
      await reload();
    },
    [reload]
  );

  const editGoal = useCallback(
    async (goal: Goal) => {
      const previous = goals.find((g) => g.id === goal.id);
      await updateGoal(goal);
      // A savings goal's name, target, deadline, or color was saved.
      trackEvent("Goal updated", {
        target_amount: goal.targetAmount,
        target_changed: !!previous && previous.targetAmount !== goal.targetAmount,
        has_deadline: !!goal.deadline,
      });
      // Lowering the target can complete a goal.
      if (previous) trackGoalReached(previous, goal);
      await reload();
    },
    [goals, reload]
  );

  const removeGoal = useCallback(
    async (id: string) => {
      const existing = goals.find((g) => g.id === id);
      await deleteGoal(id);
      // A savings goal and its contributions were removed.
      trackEvent("Goal deleted", {
        target_amount: existing?.targetAmount ?? 0,
        contribution_count: existing?.contributions.length ?? 0,
      });
      await reload();
    },
    [goals, reload]
  );

  const contribute = useCallback(
    async (goalId: string, contribution: Omit<GoalContribution, "id">) => {
      const updated = await addContribution(goalId, { ...contribution, id: crypto.randomUUID() });
      // Money was recorded toward a savings goal.
      trackEvent("Contribution added", {
        amount: contribution.amount,
        has_note: !!contribution.note,
        contribution_count: updated.contributions.length,
      });
      // Compare against the goal without this contribution to catch the moment it completes.
      trackGoalReached({ ...updated, contributions: updated.contributions.slice(0, -1) }, updated);
      await reload();
    },
    [reload]
  );

  return { goals, isLoading, addGoal, editGoal, removeGoal, contribute, reload };
}
