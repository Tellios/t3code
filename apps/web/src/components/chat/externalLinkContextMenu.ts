import type { ContextMenuItem, ExternalBrowser } from "@t3tools/contracts";
import { type M, getMessages, msg } from "gt-react";

type ExternalLinkContextMenuAction =
  | "open-in-preview"
  | "open-external"
  | "copy-link"
  | "link-to-thread"
  | "unlink-from-thread";
type BrowserMenuAction = `open-in-browser:${string}`;
type LinkMenuAction = ExternalLinkContextMenuAction | BrowserMenuAction;

type ExternalLinkContextMenuFailureOperation =
  | "show-link-context-menu"
  | "open-link-in-preview"
  | "open-link-external"
  | "copy-link"
  | "link-pull-request-to-thread"
  | "unlink-pull-request-from-thread";

const FAILURE_OPERATION_BY_ACTION = {
  "open-in-preview": "open-link-in-preview",
  "open-external": "open-link-external",
  "copy-link": "copy-link",
  "link-to-thread": "link-pull-request-to-thread",
  "unlink-from-thread": "unlink-pull-request-from-thread",
} as const satisfies Record<ExternalLinkContextMenuAction, ExternalLinkContextMenuFailureOperation>;

const EXTERNAL_LINK_CONTEXT_MENU_ITEMS = [
  { id: "open-in-preview", label: msg("Open in integrated browser") },
  { id: "open-external", label: msg("Open in system browser") },
  { id: "copy-link", label: msg("Copy Link") },
] as const satisfies readonly ContextMenuItem<ExternalLinkContextMenuAction>[];

function externalLinkContextMenuItems(
  options: {
    readonly canOpenInPreview: boolean;
    readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
    readonly browsers: readonly ExternalBrowser[];
  },
  m: M,
): readonly ContextMenuItem<LinkMenuAction>[] {
  const items: ContextMenuItem<LinkMenuAction>[] = (
    options.canOpenInPreview
      ? EXTERNAL_LINK_CONTEXT_MENU_ITEMS
      : EXTERNAL_LINK_CONTEXT_MENU_ITEMS.filter((item) => item.id !== "open-in-preview")
  ).flatMap((item): ContextMenuItem<LinkMenuAction>[] => {
    const menuItem = { id: item.id, label: m(item.label) };
    if (item.id !== "open-external") return [menuItem];
    return [
      menuItem,
      ...options.browsers.map(({ id, name }): ContextMenuItem<BrowserMenuAction> => ({
        id: `open-in-browser:${id}`,
        label: m(msg`Open in ${{ browser: name }}`),
      })),
    ];
  });
  if (options.threadLinkAction === undefined) return items;
  return [
    {
      id: options.threadLinkAction,
      label:
        options.threadLinkAction === "link-to-thread"
          ? m(msg("Link to thread"))
          : m(msg("Unlink from thread")),
    },
    ...items,
  ];
}

interface ShowExternalLinkContextMenuOptions {
  readonly href: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly canOpenInPreview?: boolean;
  readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  readonly showContextMenu: (
    items: readonly ContextMenuItem<LinkMenuAction>[],
    position: { readonly x: number; readonly y: number },
  ) => Promise<LinkMenuAction | null>;
  readonly openInPreview: (href: string) => Promise<void>;
  readonly listExternalBrowsers?:
    | ((href: string) => Promise<readonly ExternalBrowser[]>)
    | undefined;
  readonly openExternal: (href: string, browserId?: string) => Promise<void>;
  readonly copyLink: (href: string) => Promise<unknown>;
  readonly updateThreadLink?: (href: string, linked: boolean) => Promise<void>;
  readonly reportFailure: (
    operation: ExternalLinkContextMenuFailureOperation,
    cause: unknown,
  ) => void;
}

function resolveExternalWebLink(href: string | null | undefined): URL | null {
  if (!href) return null;
  try {
    const url = new URL(href.startsWith("//") ? `https:${href}` : href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

export function resolveExternalWebLinkHref(href: string | null | undefined): string | null {
  return resolveExternalWebLink(href)?.href ?? null;
}

export function resolveExternalWebLinkHost(href: string | undefined): string | null {
  return resolveExternalWebLink(href)?.hostname || null;
}

export async function showExternalLinkContextMenu({
  href,
  position,
  canOpenInPreview = true,
  threadLinkAction,
  showContextMenu,
  openInPreview,
  listExternalBrowsers,
  openExternal,
  copyLink,
  updateThreadLink,
  reportFailure,
}: ShowExternalLinkContextMenuOptions): Promise<void> {
  const m = await getMessages();
  const webUrl = resolveExternalWebLinkHref(href);
  const browsers =
    webUrl && listExternalBrowsers ? await listExternalBrowsers(webUrl).catch(() => []) : [];
  let action: LinkMenuAction | null;
  try {
    action = await showContextMenu(
      externalLinkContextMenuItems({ canOpenInPreview, threadLinkAction, browsers }, m),
      position,
    );
  } catch (cause) {
    reportFailure("show-link-context-menu", cause);
    return;
  }

  if (action === null) return;
  try {
    if (isBrowserMenuAction(action)) {
      const browser = browsers.find(({ id }) => action === `open-in-browser:${id}`);
      if (webUrl && browser) await openExternal(webUrl, browser.id);
    } else if (action === "open-in-preview") {
      await openInPreview(href);
    } else if (action === "open-external") {
      await openExternal(href);
    } else if (action === "copy-link") {
      await copyLink(href);
    } else if (action === "link-to-thread" || action === "unlink-from-thread") {
      await updateThreadLink?.(href, action === "link-to-thread");
    }
  } catch (cause) {
    reportFailure(
      isBrowserMenuAction(action) ? "open-link-external" : FAILURE_OPERATION_BY_ACTION[action],
      cause,
    );
  }
}

function isBrowserMenuAction(action: LinkMenuAction): action is BrowserMenuAction {
  return action.startsWith("open-in-browser:");
}
