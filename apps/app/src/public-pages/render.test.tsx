import { describe, expect, it } from 'vitest';

import { PrivacyNotice } from '../screens/PrivacyNotice';
import { isPublicPageSlug, PUBLIC_PAGE_SLUGS, renderPublicPage } from './render';
import { renderToStaticMarkup } from 'react-dom/server';

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function text(document: Document): string {
  return document.body.textContent.replace(/\s+/gu, ' ');
}

describe('renderPublicPage', () => {
  it.each(PUBLIC_PAGE_SLUGS)(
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

  it('given the prices page, when rendered, then it shows §4.9.1, monthly and yearly, in USD before tax and BRL, with no trial', () => {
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
    expect(text(page)).toContain('Prices in US dollars are before tax');
    expect(text(page)).toContain('There is no free trial.');
  });

  it('given the refund policy, when rendered, then it states BR-68 and how to ask through Paddle', () => {
    // Act
    const page = text(parse(renderPublicPage('refund-policy')));

    // Assert
    expect(page).toContain("A refund is given on request within 14 days of a subscription's first payment.");
    expect(page).toContain('Renewals are not refunded.');
    expect(page).toContain('A cancelled subscription keeps its plan until the end of the period already paid.');
    expect(page).toContain('Paddle sells the plans as the merchant of record, so refunds are asked of Paddle');
  });

  it('given the terms, when rendered, then they say there is no availability target and Paddle is the merchant of record', () => {
    // Act
    const page = text(parse(renderPublicPage('terms')));

    // Assert
    expect(page).toContain('The hosted service has no availability target.');
    expect(page).toContain('Paddle sells the plans as the merchant of record.');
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
