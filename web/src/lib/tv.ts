export function isNativeTv(userAgent = navigator.userAgent): boolean {
  return /\bSentinelaTV\/\d+\b/.test(userAgent);
}

export function setNativeTvFullscreen(enabled: boolean) {
  type Bridge = { nativePromise?: (plugin: string, method: string, args: object) => Promise<void> };
  const cap = (window as Window & { Capacitor?: Bridge }).Capacitor;
  void cap?.nativePromise?.("SentinelaConnection", "tvFullscreen", { enabled }).catch(() => {});
}

type Direction = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";
type Rect = Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">;

/** Prefer an item on the same row or column, then the closest item. */
export function tvNeighbor(rects: Rect[], current: number, direction: Direction): number {
  const from = rects[current];
  if (!from) return rects.length ? 0 : -1;
  const horizontal = direction === "ArrowLeft" || direction === "ArrowRight";
  const sign = direction === "ArrowLeft" || direction === "ArrowUp" ? -1 : 1;
  const primary = horizontal ? ["left", "right"] as const : ["top", "bottom"] as const;
  const cross = horizontal ? ["top", "bottom"] as const : ["left", "right"] as const;
  let best = -1;
  let bestDistance = Infinity;
  let bestAligned = false;
  for (const [i, rect] of rects.entries()) {
    const forward = sign * (rect[primary[0]] + rect[primary[1]] - from[primary[0]] - from[primary[1]]) / 2;
    if (forward < 1) continue;
    const aligned = rect[cross[0]] < from[cross[1]] && rect[cross[1]] > from[cross[0]];
    const across = (rect[cross[0]] + rect[cross[1]] - from[cross[0]] - from[cross[1]]) / 2;
    const distance = forward ** 2 + 2 * across ** 2;
    if (best < 0 || (aligned && !bestAligned) || (aligned === bestAligned && distance < bestDistance)) {
      best = i;
      bestAligned = aligned;
      bestDistance = distance;
    }
  }
  return best;
}

export function moveTvFocus(event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; preventDefault(): void }, root: HTMLElement) {
  const direction = event.key;
  if (direction !== "ArrowLeft" && direction !== "ArrowRight" && direction !== "ArrowUp" && direction !== "ArrowDown") return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const active = document.activeElement;
  if (active?.matches("input, textarea") && (direction === "ArrowLeft" || direction === "ArrowRight")) return;
  const targets = [...root.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled)")]
    .filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0);
  const current = targets.findIndex((el) => el === active);
  const next = tvNeighbor(targets.map((el) => el.getBoundingClientRect()), current, direction);
  if (next >= 0) {
    event.preventDefault();
    targets[next].focus();
  }
}
