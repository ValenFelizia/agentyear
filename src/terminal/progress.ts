const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 80;
const MESSAGE_MS = 1800;

export const SCAN_MESSAGES = [
  "Finding your sessions",
  "Reading your agents' history",
  "Counting tokens",
  "Building your year with agents",
] as const;

/**
 * Animates a single status line on an interactive terminal and returns a
 * function that erases it. The last message stays until the work finishes.
 */
export function startProgress(
  write: (text: string) => void,
  messages: readonly string[] = SCAN_MESSAGES,
): () => void {
  const startedAt = Date.now();
  let frame = 0;
  const render = (): void => {
    const step = Math.floor((Date.now() - startedAt) / MESSAGE_MS);
    const message = messages[Math.min(step, messages.length - 1)] ?? "";
    write(`\r\u001b[2K${FRAMES[frame % FRAMES.length]} ${message}…`);
    frame += 1;
  };
  render();
  const timer = setInterval(render, FRAME_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    write("\r\u001b[2K");
  };
}
