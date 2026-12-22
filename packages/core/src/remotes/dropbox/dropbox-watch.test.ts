import { describe, expect, it, vi } from 'vitest';

import { FakeDropbox } from '../../testing/fake-dropbox';
import { fakeDropboxClient } from '../../testing/fake-dropbox-client';
import { watchDropbox } from './dropbox-watch';

describe('watchDropbox (step 4, FR-SY-25)', () => {
  it("given a device watching, when another device's file arrives, then the long poll answers and the device is told at once", async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { client, accountId } = await fakeDropboxClient(fake);
    const onChange = vi.fn();
    const stop = watchDropbox(client, onChange);
    await vi.waitFor(() => {
      expect(fake.requests.some((request) => request.path === 'files/list_folder/get_latest_cursor')).toBe(true);
    });

    // Act
    const started = Date.now();
    fake.put(accountId, '/items/1-00000000000000000000000000000001', new Uint8Array([1]));

    // Assert
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledTimes(1);
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    stop();
  });

  it('given Dropbox asking to back off, when the watch polls, then nothing is asked of Dropbox before that time (AF-02)', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { client } = await fakeDropboxClient(fake);
    fake.backoffNextLongpoll(45);
    const waits: number[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    // Act
    const stop = watchDropbox(client, vi.fn(), {
      wait: (ms) => {
        waits.push(ms);
        return held;
      },
    });

    // Assert
    await vi.waitFor(() => {
      expect(waits.length).toBe(1);
    });
    expect(waits[0]).toBeGreaterThanOrEqual(44_900);
    await expect(client.call((dropbox) => dropbox.usersGetSpaceUsage())).rejects.toMatchObject({
      code: 'drive-rate-limited',
    });
    stop();
    release();
  });

  it('given Dropbox unreachable, when the watch polls, then it tries again later, each time a little later', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { client } = await fakeDropboxClient(fake);
    fake.failRequests(3, 503);
    const waits: number[] = [];

    // Act
    const stop = watchDropbox(client, vi.fn(), {
      wait: (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    });

    // Assert
    await vi.waitFor(() => {
      expect(waits.length).toBeGreaterThanOrEqual(3);
    });
    expect(waits.slice(0, 3)).toEqual([2_000, 4_000, 8_000]);
    stop();
  });

  it('given a stopped watch, when another file arrives, then nothing is told', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const { client, accountId } = await fakeDropboxClient(fake);
    const onChange = vi.fn();
    const stop = watchDropbox(client, onChange);
    await vi.waitFor(() => {
      expect(fake.requests.some((request) => request.path === 'files/list_folder/get_latest_cursor')).toBe(true);
    });

    // Act
    stop();
    fake.put(accountId, '/items/1-00000000000000000000000000000001', new Uint8Array([1]));
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Assert
    expect(onChange).not.toHaveBeenCalled();
  });
});
