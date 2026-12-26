// Live-tab content via the Raycast Browser Extension: reader-mode markdown +
// plain text of the page the user actually sees (logged-in state included).
// A failed read of a known tab is distinct from a URL with no open tab.

import { BrowserExtension, environment } from "@raycast/api";
import { browserTabURL, isBrowser, userFrontmostApp } from "./support";
import { soleActiveTab, tabForURL } from "./tabs";

export interface TabContent {
  url: string;
  title?: string;
  markdown?: string;
  text?: string;
}

export interface ActiveTab {
  url: string;
  title?: string;
  /** Set when the Browser Extension can see this tab (and so read it). */
  tabId?: number;
  /** The extension was available but couldn't list the open tabs. */
  lookupFailed?: boolean;
}

export function canReadTabs(): boolean {
  return environment.canAccess(BrowserExtension);
}

/** The tab the user means. A frontmost browser is the authority — its own
 * tab URL via AppleScript — because the Browser Extension may live in a
 * different browser. The extension's tab is used alone only when no browser
 * is frontmost (capturing from Finder etc.) and just one window is open. */
export async function activeTab(): Promise<ActiveTab | undefined> {
  const app = await userFrontmostApp();
  if (isBrowser(app.bundleId)) {
    const url = await browserTabURL(app.bundleId);
    if (!url) return undefined;
    return resolveTab(url);
  }
  const tab = soleActiveTab((await extensionTabs()) ?? []);
  return tab && { url: tab.url, title: tab.title, tabId: tab.id };
}

export async function resolveTab(url: string): Promise<ActiveTab> {
  const tabs = await extensionTabs();
  if (!tabs) return { url, lookupFailed: true };
  const tab = tabForURL(tabs, url);
  return { url, title: tab?.title, tabId: tab?.id };
}

async function extensionTabs(): Promise<BrowserExtension.Tab[] | undefined> {
  if (!canReadTabs()) return [];
  try {
    return await BrowserExtension.getTabs();
  } catch (err) {
    console.error("browser extension unavailable:", err);
    return undefined;
  }
}

/** Read both representations from the same tab. A navigation or a closed tab
 * must never pair another page's content with the original URL. */
export async function readActiveTab({
  tabId,
  url,
  title,
}: ActiveTab): Promise<TabContent | undefined> {
  if (tabId === undefined) return undefined;
  const [markdown, text] = await Promise.all([
    BrowserExtension.getContent({ format: "markdown", tabId }).catch(
      () => undefined,
    ),
    BrowserExtension.getContent({ format: "text", tabId }).catch(
      () => undefined,
    ),
  ]);
  const current = (await extensionTabs())?.find((tab) => tab.id === tabId);
  if (current?.url !== url) {
    throw new Error(
      "Couldn't verify the original browser tab. Focus the page and try again.",
    );
  }
  if (!markdown?.trim() && !text?.trim()) return undefined;
  return {
    url,
    title: current.title ?? title,
    markdown: markdown?.trim() || undefined,
    text: text?.trim() || undefined,
  };
}
