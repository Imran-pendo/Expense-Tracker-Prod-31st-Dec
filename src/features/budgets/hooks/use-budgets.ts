import { useCallback, useEffect, useState } from "react";
import { deleteBudget, getBudgetsByWorkspaceId, upsertBudget } from "@/lib/db/repositories/budgets.repo";
import { getCategoriesByWorkspaceId } from "@/lib/db/repositories/categories.repo";
import { getTransactionsByWorkspaceId } from "@/lib/db/repositories/transactions.repo";
import { useDataChanged } from "@/shared/lib/data-events";
import { trackEvent } from "@/lib/analytics";
import { sumCategoryMonthSpend, WARNING_THRESHOLD, OVER_THRESHOLD } from "../lib/budget-alerts";
import type { Budget, Category } from "@/types";

export type BudgetState = "ok" | "warning" | "over";

export interface BudgetRow {
  budget: Budget;
  category: Category;
  spent: number;
  ratio: number;
  state: BudgetState;
}

export interface UseBudgetsReturn {
  rows: BudgetRow[];
  budgets: Budget[];
  expenseCategories: Category[];
  isLoading: boolean;
  saveBudget: (categoryId: string, monthlyLimit: number) => Promise<void>;
  removeBudget: (id: string) => Promise<void>;
  reload: () => Promise<void>;
}

export function useBudgets(workspaceId: string): UseBudgetsReturn {
  const [budgets, setBudgets] = useState<Budget[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [rows, setRows] = useState<BudgetRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const reload = useCallback(async () => {
    setIsLoading(true);
    try {
      const [buds, cats, txs] = await Promise.all([
        getBudgetsByWorkspaceId(workspaceId),
        getCategoriesByWorkspaceId(workspaceId),
        getTransactionsByWorkspaceId(workspaceId),
      ]);
      const catMap = new Map(cats.map((c) => [c.id, c]));
      const now = new Date();

      const computed: BudgetRow[] = buds
        .map((budget) => {
          const category = catMap.get(budget.categoryId);
          if (!category) return null;
          const spent = sumCategoryMonthSpend(txs, budget.categoryId, now);
          const ratio = budget.monthlyLimit > 0 ? spent / budget.monthlyLimit : 0;
          const state: BudgetState =
            ratio > OVER_THRESHOLD ? "over" : ratio >= WARNING_THRESHOLD ? "warning" : "ok";
          return { budget, category, spent, ratio, state };
        })
        .filter((r): r is BudgetRow => r !== null)
        .sort((a, b) => b.ratio - a.ratio);

      setBudgets(buds);
      setCategories(cats);
      setRows(computed);
    } finally {
      setIsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads data from IndexedDB on mount; existing pattern
    reload();
  }, [reload]);

  useDataChanged(reload);

  const saveBudget = useCallback(
    async (categoryId: string, monthlyLimit: number) => {
      const hadBudget = budgets.some((b) => b.categoryId === categoryId);
      const now = new Date().toISOString();
      await upsertBudget({
        id: crypto.randomUUID(),
        workspaceId,
        categoryId,
        monthlyLimit,
        createdAt: now,
        updatedAt: now,
      });
      // A monthly spending limit was saved for a category.
      trackEvent("Budget set", {
        monthly_limit: monthlyLimit,
        category_name: categories.find((c) => c.id === categoryId)?.name ?? "Unknown",
        is_update: hadBudget,
      });
      await reload();
    },
    [workspaceId, budgets, categories, reload]
  );

  const removeBudget = useCallback(
    async (id: string) => {
      const existing = budgets.find((b) => b.id === id);
      await deleteBudget(id);
      // A category's monthly spending limit was removed.
      trackEvent("Budget cleared", {
        monthly_limit: existing?.monthlyLimit ?? 0,
        category_name: categories.find((c) => c.id === existing?.categoryId)?.name ?? "Unknown",
      });
      await reload();
    },
    [budgets, categories, reload]
  );

  const expenseCategories = categories.filter((c) => c.scope === "expense" || c.scope === "both");

  return { rows, budgets, expenseCategories, isLoading, saveBudget, removeBudget, reload };
}
