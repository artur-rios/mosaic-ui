import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { PageLinkContext, PublicPagesNav, publicPage, type PublicPageSlug } from '../public-pages/PublicPages';

function routerLink(to: string, children: ReactNode): ReactNode {
  return <Link to={to}>{children}</Link>;
}

/** The public pages' links as the app's own routes (UC-71, FR-BL-13): from the sign-in and account screens. */
export function PublicPagesLinks() {
  return (
    <PageLinkContext.Provider value={routerLink}>
      <PublicPagesNav />
    </PageLinkContext.Provider>
  );
}

/**
 * A public page in the app (UC-71, FR-BL-13): the same text the web host serves, so the installed apps show it offline
 * too, with links to the others. The privacy notice (FR-AC-16) is one of them.
 */
export function PublicPageScreen({ slug }: { slug: PublicPageSlug }) {
  const { title, Content } = publicPage(slug);
  return (
    <article className="public-page" aria-labelledby="public-page-heading">
      <h1 id="public-page-heading">{title}</h1>
      <PageLinkContext.Provider value={routerLink}>
        <PublicPagesNav />
        <Content />
      </PageLinkContext.Provider>
    </article>
  );
}
