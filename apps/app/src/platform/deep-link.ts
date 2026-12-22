import { taskIdOfLink } from '@mosaic/core';

import { INVITATION_PATH, RESET_PASSWORD_PATH } from '../app/routes';
import { taskPathOf } from '../screens/paths';

/** The deep-link plugin's functions (@tauri-apps/plugin-deep-link) the app uses. */
export interface DeepLinkSource {
  getCurrent: () => Promise<string[] | null>;
  onOpenUrl: (handler: (urls: string[]) => void) => Promise<() => void>;
}

const LINKED_PATHS = new Set([RESET_PASSWORD_PATH, INVITATION_PATH]);

/**
 * The app's route for a link it opens (IR-18): Heimdall's password-reset and invitation links, which point at the
 * web version's pages (https://<web host>/reset-password?token=…), and the same pages under the installed apps'
 * scheme (mosaic://reset-password?token=…); and a checklist line's link to its task (UC-37), mosaic://task/<id>, from a
 * note open in another app, which opens the task. Any other link opens nothing.
 */
export function routeForDeepLink(link: string): string | null {
  const task = taskIdOfLink(link);
  if (task !== null) {
    return taskPathOf(task);
  }
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  let path: string;
  if (url.protocol === 'mosaic:') {
    // mosaic://reset-password: the page is the link's host.
    path = `/${url.host}${url.pathname === '/' ? '' : url.pathname}`;
  } else if (url.protocol === 'https:') {
    path = url.pathname;
  } else {
    return null;
  }
  return LINKED_PATHS.has(path) ? `${path}${url.search}` : null;
}

/** Opens the route of the link that started the app, and of each link that reaches it while it runs. */
export async function listenForDeepLinks(source: DeepLinkSource, navigate: (route: string) => unknown): Promise<void> {
  const open = (urls: readonly string[] | null) => {
    const route = (urls ?? []).map(routeForDeepLink).find((candidate) => candidate !== null);
    if (route !== undefined) {
      void navigate(route);
    }
  };
  await source.onOpenUrl(open);
  open(await source.getCurrent());
}
