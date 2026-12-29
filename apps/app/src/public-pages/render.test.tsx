import { describe, expect, it } from 'vitest';

import { PrivacyNotice } from '../screens/PrivacyNotice';
import { isPublicPageSlug, PUBLIC_PAGE_SLUGS, renderPublicPage, RETURN_PAGE_SLUGS } from './render';
import { renderToStaticMarkup } from 'react-dom/server';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function text(document: Document): string {
  return document.body.textContent.replace(/\s+/gu, ' ');
}

describe('renderPublicPage', () => {
  it.each([...PUBLIC_PAGE_SLUGS, ...RETURN_PAGE_SLUGS])(
    'given the %s page, when rendered, then it is a whole document with its heading and no script',
    (slug) => {
      // Act
      const html = renderPublicPage(slug);

      // Assert
      expect(html.startsWith('<!doctype html>\n<html lang="en">')).toBe(true);
      // The build-web check finds each page by a bare <h1>.
      expect(html).toContain('<h1>');
      expect(html).not.toContain('<script');
      expect(html).toContain('<link rel="stylesheet" href="/pages/pages.css"/>');
    },
  );

  it.each(PUBLIC_PAGE_SLUGS)('given the %s page, when rendered, then it links to every public page', (slug) => {
    // Act
    const links = [...parse(renderPublicPage(slug)).querySelectorAll('nav a')].map((link) => link.getAttribute('href'));

    // Assert
    expect(links).toEqual(['/features', '/prices', '/terms', '/refund-policy', '/privacy']);
  });

  it.each([
    ['subscribed', 'Payment received', 'your plan shows there once the payment is confirmed'],
    ['checkout-closed', 'Checkout closed', 'You left the checkout without paying: nothing was charged.'],
    ['billing-done', 'Back from billing', 'What you did in the customer area reaches Mosaic in a moment.'],
  ] as const)(
    'given the %s page the payment provider returns to, when rendered, then it says what happened and leads back to the tab Mosaic is open in',
    (slug, title, says) => {
      // Act
      const page = parse(renderPublicPage(slug));

      // Assert
      expect(page.querySelector('h1')?.textContent).toBe(title);
      expect(text(page)).toContain(says);
      expect(page.querySelector('main a')?.getAttribute('href')).toBe('/');
      expect(text(page)).toContain('Close this tab and go back to the tab Mosaic is open in');
      expect([...page.querySelectorAll('nav a')].map((link) => link.getAttribute('href'))).not.toContain(`/${slug}`);
    },
  );

  it('given a static page, when rendered, then its brand shows the logo, hidden from assistive technology', () => {
    // Act
    const brand = parse(renderPublicPage('features')).querySelector('header > a.brand');

    // Assert
    const logo = brand?.querySelector('img');
    expect(logo?.getAttribute('src')).toBe('/favicon.svg');
    expect(logo?.getAttribute('alt')).toBe('');
    expect(logo?.getAttribute('aria-hidden')).toBe('true');
    expect(brand?.textContent.trim()).toBe('Mosaic');
  });

  it('given the prices page, when rendered, then it shows §4.9.1, monthly and yearly, in USD and BRL, by card, with no trial', () => {
    // Act
    const page = parse(renderPublicPage('prices'));

    // Assert
    const rows = [...page.querySelectorAll('tbody tr')].map((row) =>
      [...row.children].map((cell) => cell.textContent.trim()),
    );
    expect(rows).toEqual([
      ['Sync', '1 GB', '50 MB', '$4 / R$19,90', '$40 / R$199,00'],
      ['Sync Plus', '10 GB', '200 MB', '$8 / R$39,90', '$80 / R$399,00'],
      ['Sync Pro', '100 GB', '200 MB', '$15 / R$74,90', '$150 / R$749,00'],
    ]);
    expect(text(page)).toContain(
      'You pay in Brazilian reais or US dollars: the checkout charges one of them, as your billing country decides.',
    );
    expect(text(page)).toContain(
      "Mosaic's owner sells the plans. You pay by card on the checkout of Moneta, the owner's own billing system, and Stripe processes the payment.",
    );
    expect(text(page)).toContain('There is no free trial.');
    expect(text(page)).not.toContain('tax');
  });

  it('given the refund policy, when rendered, then it states BR-68 and how to ask in the customer area', () => {
    // Act
    const page = text(parse(renderPublicPage('refund-policy')));

    // Assert
    expect(page).toContain(
      'Within 7 days of a payment, you can ask for its refund in the customer area. The payment is refunded in full, to the card that paid it, and the subscription is cancelled at once and ends.',
    );
    expect(page).toContain("After 7 days, a refund is at the discretion of Mosaic's owner.");
    expect(page).toContain('A cancelled subscription keeps its plan until the end of the period already paid.');
    expect(page).toContain('mosaic subscription portal');
  });

  it('given the terms, when rendered, then they say there is no availability target, who sells the plans, and what a late payment does (BR-70)', () => {
    // Act
    const page = text(parse(renderPublicPage('terms')));

    // Assert
    expect(page).toContain('The hosted service has no availability target.');
    expect(page).toContain("Mosaic's owner sells the plans.");
    expect(page).toContain('Payment is by card only.');
    expect(page).toContain(
      'If the payment stays overdue, the subscription is suspended: syncing pauses, your data stays on your devices and on the server, and nothing is deleted.',
    );
    expect(page).toContain('a longer period applies at once too, with credit for the unused time.');
  });

  it('given the features page, when rendered, then it names only the remotes that are built', () => {
    // Act
    const page = text(parse(renderPublicPage('features')));

    // Assert
    expect(page).toContain('Dropbox');
    expect(page).not.toContain('OneDrive');
  });

  it('given the privacy page, when rendered, then its points are the notice shown before registration', () => {
    // Arrange
    const notice = parse(renderToStaticMarkup(<PrivacyNotice />)).querySelector('ul')?.outerHTML;

    // Act
    const page = parse(renderPublicPage('privacy')).querySelector('main ul')?.outerHTML;

    // Assert
    expect(notice).toBeDefined();
    expect(page).toBe(notice);
  });

  it.each(['terms', 'refund-policy', 'privacy'] as const)(
    'given the %s page, when rendered, then it says the owner replaces its text before the hosted service opens',
    (slug) => {
      // Act
      const page = text(parse(renderPublicPage(slug)));

      // Assert
      expect(page).toContain("The owner's full text replaces it before the hosted service opens.");
    },
  );
});

describe('isPublicPageSlug', () => {
  it('given a page and something else, when checked, then only the page is one', () => {
    // Act
    const answers = [isPublicPageSlug('prices'), isPublicPageSlug('account')];

    // Assert
    expect(answers).toEqual([true, false]);
  });
});
