export function pageParams(q: Record<string, unknown>, maxLimit = 100) {
  const page = Math.max(1, Number(q.page) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number(q.limit) || 25));
  return { page, limit, skip: (page - 1) * limit };
}
