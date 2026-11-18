/**
 * 条目日期显示成 `YYYY-MM-DD`。项目与分享共用（都从 §5.5 的收窄写法拿到 `Date`）。
 *
 * 用 UTC 取值：日期在 schema 里被收窄成 UTC 零点（`T00:00:00Z`），按本地时区读
 * 会让西半球机器显示成前一天。排序不受影响，但显示必须与填写的日期逐字一致。
 */
export function formatDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
