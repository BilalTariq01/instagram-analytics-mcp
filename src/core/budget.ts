export interface Budget {
  deadline: number;
  maxItems: number;
  expired(): boolean;
}

export function createBudget(timeBudgetMs: number, maxItems: number, now: () => number = Date.now): Budget {
  const deadline = now() + timeBudgetMs;
  return { deadline, maxItems, expired: () => now() >= deadline };
}
