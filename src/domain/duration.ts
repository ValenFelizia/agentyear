// Keep this self-contained. The build inlines it in the offline studio.
export function formatActiveDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;

  const seconds = Math.floor(ms / 1000);
  if (seconds === 0) return "<1s";
  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);
  const restSeconds = seconds % 60;
  if (minutes < 10 && restSeconds > 0) return `${minutes}m ${restSeconds}s`;
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes > 0 ? `${hours}h ${restMinutes}m` : `${hours}h`;
}
