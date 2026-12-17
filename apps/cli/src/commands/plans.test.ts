import {
  PLAN_CATALOG,
  RemoteBadResponseError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  type ServerOffer,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Services } from '../services';
import { createFakeServices } from '../testing';
import { formatPlans, plans, type PlansReport } from './plans';

const PAID: ServerOffer = { paymentsEnabled: true, plans: [...PLAN_CATALOG], limits: null };

const FREE: ServerOffer = {
  paymentsEnabled: false,
  plans: [],
  limits: { quotaBytes: 5 * 1024 ** 3, itemBytes: null },
};

function servicesReading(read: () => Promise<ServerOffer>, overrides: Partial<Services> = {}) {
  const reader = vi.fn(read);
  return { services: createFakeServices({ serverOffer: () => ({ read: reader }), ...overrides }), reader };
}

describe('plans', () => {
  it("given a server with payments, when the plans are read, then they are the server's, with their prices (UC-71 step 3)", async () => {
    // Arrange
    const { services } = servicesReading(() => Promise.resolve(PAID));

    // Act
    const report = await plans(services);

    // Assert
    expect(report.server).toBe('https://mosaic-api.example.net');
    expect(report.paymentsEnabled).toBe(true);
    expect(report.limits).toBeNull();
    expect(report.plans[1]).toEqual({
      plan: 'SyncPlus',
      name: 'Sync Plus',
      storageBytes: 10 * 1024 ** 3,
      itemBytes: 200 * 1024 ** 2,
      prices: [
        {
          period: 'Monthly',
          amounts: [
            { currency: 'BRL', amount: 3990 },
            { currency: 'USD', amount: 800 },
          ],
        },
        {
          period: 'Yearly',
          amounts: [
            { currency: 'BRL', amount: 39900 },
            { currency: 'USD', amount: 8000 },
          ],
        },
      ],
    });
  });

  it("given a server without payments, when the plans are read, then there are none and the server's limits are given (AF-01)", async () => {
    // Arrange
    const { services } = servicesReading(() => Promise.resolve(FREE));

    // Act
    const report = await plans(services);

    // Assert
    expect(report).toEqual({
      server: 'https://mosaic-api.example.net',
      paymentsEnabled: false,
      plans: [],
      limits: { quotaBytes: 5 * 1024 ** 3, itemBytes: null },
    });
  });

  it.each([new RemoteUnavailableError(), new RemoteTimeoutError()])(
    'given the server cannot be reached (%s), when the plans are read, then they cannot be shown now and it exits 6 (AF-02)',
    async (error) => {
      // Arrange
      const { services } = servicesReading(() => Promise.reject(error));

      // Act
      const reading = plans(services);

      // Assert
      await expect(reading).rejects.toMatchObject({
        code: error.code,
        message: 'The plans cannot be shown now: the server at https://mosaic-api.example.net cannot be reached.',
      });
      expect(exitCodeFor(error.code)).toBe(6);
    },
  );

  it('given an answer that is not an offer, when the plans are read, then the error stands as it is', async () => {
    // Arrange
    const error = new RemoteBadResponseError();
    const { services } = servicesReading(() => Promise.reject(error));

    // Act
    const reading = plans(services);

    // Assert
    await expect(reading).rejects.toBe(error);
  });

  it.each([
    ['device', 'kept-on-device'],
    ['folder', 'kept-in-folder'],
    ['dropbox', 'kept-in-dropbox'],
  ] as const)(
    'given a vault kept in a %s, when the plans are read, then there are none to show and no server is asked',
    async (kind, code) => {
      // Arrange
      const keeping = kind === 'folder' ? { kind, path: '/home/ada/Sync' } : { kind };
      const { services, reader } = servicesReading(() => Promise.resolve(PAID), {
        keeping: keeping as Services['keeping'],
      });

      // Act
      const reading = plans(services);

      // Assert
      await expect(reading).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(3);
      expect(reader).not.toHaveBeenCalled();
    },
  );

  it('given no server, when the plans are read, then it says so naming the setting', async () => {
    // Arrange
    const services = createFakeServices({ serverUrl: null, keeping: null, serverOffer: null });

    // Act
    const reading = plans(services);

    // Assert
    await expect(reading).rejects.toMatchObject({
      code: 'no-server',
      message: expect.stringContaining('MOSAIC_CLI_SERVER_URL') as string,
    });
  });
});

describe('formatPlans', () => {
  it('given plans, when shown as text, then each has its storage, largest item and prices in each currency, by card', () => {
    // Arrange
    const report: PlansReport = {
      server: 'https://mosaic.example.com',
      paymentsEnabled: true,
      plans: PLAN_CATALOG.map((offer) => ({
        ...offer,
        name: offer.plan === 'Sync' ? 'Sync' : offer.plan === 'SyncPlus' ? 'Sync Plus' : 'Sync Pro',
      })),
      limits: null,
    };

    // Act
    const text = formatPlans(report);

    // Assert
    expect(text.split('\n')).toEqual([
      'Plans of https://mosaic.example.com:',
      'Sync       1 GB, items up to 50 MB     $4 / R$19,90 a month, $40 / R$199,00 a year',
      'Sync Plus  10 GB, items up to 200 MB   $8 / R$39,90 a month, $80 / R$399,00 a year',
      'Sync Pro   100 GB, items up to 200 MB  $15 / R$74,90 a month, $150 / R$749,00 a year',
      'You pay in Brazilian reais or US dollars, as your billing country decides, by card.',
    ]);
  });

  it('given a server that has not read its prices yet, when shown as text, then each says the price is at the checkout', () => {
    // Arrange
    const report: PlansReport = {
      server: 'https://mosaic.example.com',
      paymentsEnabled: true,
      plans: PLAN_CATALOG.slice(0, 1).map((plan) => ({ ...plan, prices: [], name: 'Sync' })),
      limits: null,
    };

    // Act
    const text = formatPlans(report);

    // Assert
    expect(text.split('\n')[1]).toBe(
      'Sync  1 GB, items up to 50 MB  price at checkout a month, price at checkout a year',
    );
  });

  it('given a server without payments, when shown as text, then it says it has no plans and gives its limits', () => {
    // Arrange
    const report: PlansReport = { server: 'https://mosaic.example.com', ...FREE, plans: [] };

    // Act
    const text = formatPlans(report);

    // Assert
    expect(text.split('\n')).toEqual([
      'The server at https://mosaic.example.com takes no payments, so it has no plans.',
      'Storage per account: 5 GB',
      'Largest item:        no limit',
    ]);
  });
});
