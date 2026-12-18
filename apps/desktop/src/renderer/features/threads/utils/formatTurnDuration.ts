export function formatTurnDuration(durationMs: number) {
  if (durationMs < 1_000) return `${durationMs}毫秒`;
  const totalSeconds = Math.floor(durationMs / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  return [hours && `${hours}小时`, minutes && `${minutes}分钟`, seconds && `${seconds}秒`]
    .filter(Boolean)
    .join(" ");
}
