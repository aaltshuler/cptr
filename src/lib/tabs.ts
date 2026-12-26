// Which Browser Extension tab a capture means — pure, so it's testable
// without @raycast/api.

export interface TabLike {
  id: number;
  url: string;
  title?: string;
  active: boolean;
}

/** The fragment can identify a different document in a web app. Prefer a
 * window's active tab when several tabs have the exact same URL. */
export function tabForURL<T extends TabLike>(
  tabs: T[],
  url: string,
): T | undefined {
  return (
    tabs.find((t) => t.active && t.url === url) ??
    tabs.find((t) => t.url === url)
  );
}

/** With no browser frontmost, the only http(s) tab that could be meant: the
 * active tab of the single window. Several windows are ambiguous. */
export function soleActiveTab<T extends TabLike>(tabs: T[]): T | undefined {
  const active = tabs.filter((t) => t.active);
  return active.length === 1 && /^https?:/.test(active[0].url)
    ? active[0]
    : undefined;
}
