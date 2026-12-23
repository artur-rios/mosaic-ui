import { PLAN_CATALOG } from '@mosaic/core';
import { createContext, useContext, type ComponentType, type ReactNode } from 'react';

import { PlansTable } from './PlansTable';
import { PrivacyPoints } from './PrivacyPoints';

// The public pages (FR-BL-13, IR-14): the features, the prices, the terms, the refund policy and the privacy notice.
// One text for each, rendered twice: to static HTML by the build (scripts/public-pages.ts), which the web image serves
// to anyone, without JavaScript; and as the app's own screens (screens/PublicPageScreen.tsx), which the sign-in and
// account screens link to, so the installed apps show them offline too. The terms, the refund policy and the privacy
// notice say only what the requirements fix, and say so: the owner's full texts replace them before the hosted service
// opens. Besides them, the web host has three small pages the payment provider sends the browser back to, after its
// checkout and its customer area (UC-72, UC-74): out of the navigation, and only on the web host.

/** A public page's address, the same on the web host and in the app. */
export type PublicPageSlug = 'features' | 'prices' | 'terms' | 'refund-policy' | 'privacy';

/** A page the payment provider returns to (the server's success, cancel and return addresses): the web host's alone. */
export type ReturnPageSlug = 'subscribed' | 'checkout-closed' | 'billing-done';

/** How a page links to another: a plain link on the static page, the router's in the app. */
export type PageLinkRenderer = (to: string, children: ReactNode) => ReactNode;

/** The links the pages are rendered with: plain unless the app provides its own. */
export const PageLinkContext = createContext<PageLinkRenderer>((to, children) => <a href={to}>{children}</a>);

function PageLink({ to, children }: { to: string; children: ReactNode }) {
  return useContext(PageLinkContext)(to, children);
}

/** The note on the texts the owner's replace before the hosted service opens. */
function ReplacedBeforeOpening({ what }: { what: string }) {
  return (
    <p className="public-page-placeholder" role="note">
      This {what} says only what Mosaic's requirements already fix. The owner's full text replaces it before the hosted
      service opens.
    </p>
  );
}

function FeaturesContent() {
  return (
    <>
      <p>
        Mosaic keeps your notes, drawings, tasks, issues, calendar and focus sessions in one vault, end-to-end
        encrypted. It runs on Windows, Linux and Android, in a browser, and as a command-line tool.
      </p>
      <h2>Your vault and your devices</h2>
      <ul>
        <li>
          One vault, encrypted on your devices with a passphrase that never leaves them, and a recovery key shown once.
        </li>
        <li>
          Add a device with the passphrase or a pairing code, see your devices, and remove one from another: the keys it
          held are replaced.
        </li>
        <li>
          Changes sync between your devices, merge when two devices changed the same thing, and wait on the device while
          it is offline.
        </li>
        <li>Accounts by invitation, with a password and a second factor, or Google.</li>
      </ul>
      <h2>Notes and drawings</h2>
      <ul>
        <li>
          Markdown notes in folders, with links and backlinks, tags, search, attachments, templates, pins and a live
          preview.
        </li>
        <li>Mermaid diagrams drawn as you type, drawings in the vault and in notes, exported as PNG or SVG.</li>
        <li>Deleted things wait 30 days in the Trash before they go.</li>
      </ul>
      <h2>Work</h2>
      <ul>
        <li>Projects with boards of 2 to 8 columns, and tasks with dates, details and repeats.</li>
        <li>Issue projects with numbered issues, labels, milestones and comments.</li>
        <li>List, table, board and roadmap views of every project, with their own filters, sorting and grouping.</li>
        <li>
          A signed history of every change to work items, milestones, comments, projects and views, which can be undone.
        </li>
        <li>Checklist lines in a note turned into tasks or issues.</li>
      </ul>
      <h2>Your day</h2>
      <ul>
        <li>A Today dashboard with the day's tasks, issues and events.</li>
        <li>A calendar by month, week, day or agenda, with events and subscribed calendars.</li>
        <li>Pomodoro sessions, alone or for a task, synced across devices, with a focus history.</li>
      </ul>
      <h2>The command line and agents</h2>
      <ul>
        <li>
          The <code>mosaic</code> command for Linux and Windows: most of what the app does, as commands, with JSON
          output.
        </li>
        <li>
          Agent devices: the command line given only chosen projects, allowed to create and change work there but never
          to delete, every change signed.
        </li>
      </ul>
      <h2>Where your data is kept</h2>
      <ul>
        <li>On one device only, never synced.</li>
        <li>Synced through a folder on your computer, or through Dropbox.</li>
        <li>Synced through a Mosaic server: one you host yourself, for free, or the hosted Mosaic service.</li>
        <li>Moved from one of these to another at any time.</li>
      </ul>
      <h2>Paid hosting</h2>
      <p>
        Syncing through the hosted Mosaic service takes a plan of 1, 10 or 100 GB, paid monthly or yearly by card. See
        the <PageLink to="/prices">prices</PageLink>.
      </p>
    </>
  );
}

function PricesContent() {
  return (
    <>
      <p>
        Mosaic is free on your devices, through a folder or Dropbox, and through a Mosaic server you host yourself. A
        plan is needed only to sync through the hosted Mosaic service.
      </p>
      <PlansTable plans={PLAN_CATALOG} caption="The hosted service's plans, in US dollars and Brazilian reais" />
      <ul>
        <li>
          You pay in Brazilian reais or US dollars: the checkout charges one of them, as your billing country decides.
        </li>
        <li>A year costs ten months.</li>
        <li>There is no free trial.</li>
        <li>
          Mosaic&apos;s owner sells the plans. You pay by card on the checkout of Moneta, the owner&apos;s own billing
          system, and Stripe processes the payment.
        </li>
      </ul>
      <p>
        See the <PageLink to="/terms">terms</PageLink> and the <PageLink to="/refund-policy">refund policy</PageLink>.
      </p>
    </>
  );
}

function TermsContent() {
  return (
    <>
      <ReplacedBeforeOpening what="page" />
      <h2>The service</h2>
      <p>
        The Mosaic apps are free, on your devices, through a folder or Dropbox, and through a Mosaic server you host
        yourself. Syncing through the hosted Mosaic service takes a subscription to one of its{' '}
        <PageLink to="/prices">plans</PageLink>; an account without one uses the apps on its devices only. There is no
        free trial.
      </p>
      <h2>Payments</h2>
      <p>
        Mosaic&apos;s owner sells the plans. Payments are made only on the checkout and in the customer area of Moneta,
        the owner&apos;s own billing system, and Stripe processes the card payments, so card details never reach Mosaic.
        Payment is by card only. A subscription changes only when Moneta tells Mosaic&apos;s server so, in a message
        whose signature the server checks.
      </p>
      <h2>Changing the plan</h2>
      <ul>
        <li>
          A bigger plan applies at once, charging the difference for the rest of the period; a longer period applies at
          once too, with credit for the unused time.
        </li>
        <li>
          A smaller plan, or a shorter period, applies at the next renewal. A smaller plan is accepted only when your
          stored data fits it. If your data has grown past it by then, it applies anyway, you are warned a few days
          before, and uploads are refused until the data fits.
        </li>
      </ul>
      <h2>Late payments</h2>
      <p>
        If a renewal payment fails, it is retried, and syncing goes on meanwhile. If the payment stays overdue, the
        subscription is suspended: syncing pauses, your data stays on your devices and on the server, and nothing is
        deleted. Paying the bill in the customer area resumes syncing. A subscription that stays unpaid may be
        cancelled, and it then ends as below.
      </p>
      <h2>Cancelling and refunds</h2>
      <p>
        You can cancel in the customer area at any time; a cancelled subscription keeps its plan until the end of the
        period already paid. Refunds follow the <PageLink to="/refund-policy">refund policy</PageLink>.
      </p>
      <h2>When a subscription ends</h2>
      <p>
        Syncing stops, and every device keeps its data. The server keeps your encrypted vault for 30 days, during which
        you can subscribe again or move the vault elsewhere; then it deletes the vault. Your account stays.
      </p>
      <h2>Availability</h2>
      <p>The hosted service has no availability target.</p>
      <h2>Your data</h2>
      <p>
        Your vault is encrypted on your devices before it leaves them. What the server keeps is in the{' '}
        <PageLink to="/privacy">privacy notice</PageLink>.
      </p>
    </>
  );
}

function RefundPolicyContent() {
  return (
    <>
      <ReplacedBeforeOpening what="policy" />
      <ul>
        <li>
          Within 7 days of a payment, you can ask for its refund in the customer area. The payment is refunded in full,
          to the card that paid it, and the subscription is cancelled at once and ends.
        </li>
        <li>After 7 days, a refund is at the discretion of Mosaic&apos;s owner.</li>
        <li>A cancelled subscription keeps its plan until the end of the period already paid.</li>
      </ul>
      <h2>How to ask for a refund</h2>
      <p>
        Open the customer area from Account › Plans › Manage billing in the app, or with{' '}
        <code>mosaic subscription portal</code>, and ask for the refund of the payment there.
      </p>
      <p>
        See the <PageLink to="/terms">terms</PageLink>.
      </p>
    </>
  );
}

function PrivacyContent() {
  return (
    <>
      <ReplacedBeforeOpening what="notice" />
      <PrivacyPoints />
    </>
  );
}

/**
 * The way back from the payment provider's pages: the app, which learns from the server what happened. The provider's
 * page opened in a tab of its own, beside the app's; the web version's data opens in one tab at a time, so the way back
 * is that tab, and opening the app here only for a browser that sent the app's own tab to the provider.
 */
function BackToMosaic() {
  return (
    <p>
      Close this tab and go back to the tab Mosaic is open in: Mosaic opens in one tab at a time.{' '}
      <a href="/">Open Mosaic</a> here only if no tab has it open any more.
    </p>
  );
}

function SubscribedContent() {
  return (
    <>
      <p>
        Thank you. Go back to Mosaic: your plan shows there once the payment is confirmed, and your changes then sync.
      </p>
      <BackToMosaic />
    </>
  );
}

function CheckoutClosedContent() {
  return (
    <>
      <p>You left the checkout without paying: nothing was charged. You can choose a plan again in Mosaic.</p>
      <BackToMosaic />
    </>
  );
}

function BillingDoneContent() {
  return (
    <>
      <p>What you did in the customer area reaches Mosaic in a moment.</p>
      <BackToMosaic />
    </>
  );
}

/** A public page: its address, its title (the page's heading), and its text. */
export interface PublicPage<Slug extends string = PublicPageSlug> {
  slug: Slug;
  title: string;
  Content: ComponentType;
}

/** The pages the payment provider returns to, out of the navigation (UC-72 step 4, UC-74 AF-01). */
export const RETURN_PAGES: readonly PublicPage<ReturnPageSlug>[] = [
  { slug: 'subscribed', title: 'Payment received', Content: SubscribedContent },
  { slug: 'checkout-closed', title: 'Checkout closed', Content: CheckoutClosedContent },
  { slug: 'billing-done', title: 'Back from billing', Content: BillingDoneContent },
];

/** The public pages, in the order their navigation lists them. */
export const PUBLIC_PAGES: readonly PublicPage[] = [
  { slug: 'features', title: 'Features', Content: FeaturesContent },
  { slug: 'prices', title: 'Prices', Content: PricesContent },
  { slug: 'terms', title: 'Terms of service', Content: TermsContent },
  { slug: 'refund-policy', title: 'Refund policy', Content: RefundPolicyContent },
  { slug: 'privacy', title: 'Privacy notice', Content: PrivacyContent },
];

/** The navigation's names of the pages. */
const NAV_LABELS: Readonly<Record<PublicPageSlug, string>> = {
  features: 'Features',
  prices: 'Prices',
  terms: 'Terms',
  'refund-policy': 'Refund policy',
  privacy: 'Privacy',
};

/** The page at `slug`. */
export function publicPage(slug: PublicPageSlug): PublicPage;
export function publicPage(slug: PublicPageSlug | ReturnPageSlug): PublicPage<PublicPageSlug | ReturnPageSlug>;
export function publicPage(slug: PublicPageSlug | ReturnPageSlug): PublicPage<PublicPageSlug | ReturnPageSlug> {
  const page = [...PUBLIC_PAGES, ...RETURN_PAGES].find((candidate) => candidate.slug === slug);
  if (page === undefined) {
    throw new TypeError(`There is no public page ${slug}.`);
  }
  return page;
}

/** The pages' links to one another. */
export function PublicPagesNav() {
  return (
    <nav aria-label="Public pages">
      {PUBLIC_PAGES.map((page) => (
        <PageLink key={page.slug} to={`/${page.slug}`}>
          {NAV_LABELS[page.slug]}
        </PageLink>
      ))}
    </nav>
  );
}
