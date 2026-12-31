import { useCallback, useEffect, useState } from "react";
import {
  createTransaction,
  deleteTransaction,
  getTransactionsByWorkspaceId,
  updateTransaction,
} from "@/lib/db/repositories/transactions.repo";
import { toast } from "sonner";
import { getCategoriesByWorkspaceId } from "@/lib/db/repositories/categories.repo";
import { getBudgetsByWorkspaceId } from "@/lib/db/repositories/budgets.repo";
import { checkBudgetThresholds } from "@/features/budgets/lib/budget-alerts";
import { useDataChanged } from "@/shared/lib/data-events";
import { trackEvent } from "@/lib/analytics";
import type { Category, Transaction } from "@/types";

export async function notifyBudgetThreshold(
  workspaceId: string,
  tx: Pick<Transaction, "type" | "categoryId" | "amount" | "date">,
  priorTransactions: Transaction[],
  categories: Category[]
): Promise<void> {
  if (tx.type !== "expense") return;
  const budgets = await getBudgetsByWorkspaceId(workspaceId);
  const alert = checkBudgetThresholds(tx, budgets, priorTransactions);
  if (!alert) return;
  const categoryName = categories.find((c) => c.id === alert.categoryId)?.name ?? "Category";
  const percent = Math.round((alert.spent / alert.monthlyLimit) * 100);
  if (alert.level === "over") {
    toast.error(`Budget exceeded: ${categoryName} is at ${percent}% of its monthly limit`);
  } else {
    toast.warning(`Heads up: ${categoryName} is at ${percent}% of its monthly budget`);
  }

  // An expense crossed 80 percent of a category budget, or went over it, and a warning appeared.
  trackEvent("Budget threshold alert shown", {
    alert_level: alert.level,
    percent_of_budget: percent,
    category_name: categoryName,
    monthly_limit: alert.monthlyLimit,
  });
}

export interface TransactionWithCategory extends Transaction {
  categoryName: string;
  categoryColor: string;
}

export interface UseTransactionsReturn {
  transactions: TransactionWithCategory[];
  categories: Category[];
  isLoading: boolean;
  addTransaction: (tx: Omit<Transaction, "id" | "createdAt" | "updatedAt">) => Promise<Transaction>;
  editTransaction: (tx: Transaction) => Promise<void>;
  removeTransaction: (id: string) => Promise<void>;
  reload: () => Promise<void>;
}

export function useTransactions(workspaceId: string): UseTransactionsReturn {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const reload = useCallback(async () => {
    setIsLoading(true);
    try {
      const [txs, cats] = await Promise.all([
        getTransactionsByWorkspaceId(workspaceId),
        getCategoriesByWorkspaceId(workspaceId),
      ]);
      setTransactions(txs);
      setCategories(cats);
    } finally {
      setIsLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads data from IndexedDB on mount; existing pattern
    reload();
  }, [reload]);

  useDataChanged(reload);

  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  const transactionsWithCategory: TransactionWithCategory[] = transactions.map((t) => {
    const cat = categoryMap.get(t.categoryId);
    return {
      ...t,
      categoryName: cat?.name ?? "Uncategorized",
      categoryColor: cat?.color ?? "#6b7280",
    };
  });

  const addTransaction = useCallback(
    async (tx: Omit<Transaction, "id" | "createdAt" | "updatedAt">) => {
      const now = new Date().toISOString();
      const full: Transaction = { ...tx, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
      await createTransaction(full);
      // A new income or expense was stored from the Add Transaction form.
      trackEvent("Transaction added", {
        transaction_type: full.type,
        amount: full.amount,
        category_name: categories.find((c) => c.id === full.categoryId)?.name ?? "Uncategorized",
        is_recurring: full.isRecurring,
        has_notes: full.notes.trim().length > 0,
      });
      await notifyBudgetThreshold(workspaceId, full, transactions, categories);
      await reload();
      return full;
    },
    [workspaceId, transactions, categories, reload]
  );

  const editTransaction = useCallback(
    async (tx: Transaction) => {
      const updated: Transaction = { ...tx, updatedAt: new Date().toISOString() };
      await updateTransaction(updated);
      // An existing transaction was saved with new values.
      trackEvent("Transaction updated", {
        transaction_type: updated.type,
        amount: updated.amount,
        category_name: categories.find((c) => c.id === updated.categoryId)?.name ?? "Uncategorized",
        is_recurring: updated.isRecurring,
      });
      // Exclude the pre-edit version so the threshold check sees the change.
      const priorWithoutTx = transactions.filter((t) => t.id !== tx.id);
      await notifyBudgetThreshold(workspaceId, updated, priorWithoutTx, categories);
      await reload();
    },
    [workspaceId, transactions, categories, reload]
  );

  const removeTransaction = useCallback(
    async (id: string) => {
      const existing = transactions.find((t) => t.id === id);
      await deleteTransaction(id);
      // A transaction was permanently removed.
      trackEvent("Transaction deleted", {
        transaction_type: existing?.type ?? "unknown",
        amount: existing?.amount ?? 0,
        is_recurring: existing?.isRecurring ?? false,
      });
      await reload();
    },
    [transactions, reload]
  );

  return {
    transactions: transactionsWithCategory,
    categories,
    isLoading,
    addTransaction,
    editTransaction,
    removeTransaction,
    reload,
  };
}
