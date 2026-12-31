import { create } from 'qrcode';
import { describe, expect, it, vi } from 'vitest';

import {
  browserCamera,
  cameraQrScanner,
  jsQrDecoder,
  type CameraEnvironment,
  type QrDecoder,
} from './camera-qr-scanner';
import { QrScanError, type QrPicture } from './qr-scanner';

const PAIRING_QR = 'mosaic-pair:1:3f2b8c1e-5d47-4a90-b6e1-0c9d8a7f6e5b:secret_0123456789-abcdef';

/** A camera's track, which says whether it was stopped. */
function track() {
  const state = { readyState: 'live' as MediaStreamTrackState };
  return {
    get readyState() {
      return state.readyState;
    },
    stop: vi.fn<() => void>(() => {
      state.readyState = 'ended';
    }),
    /** The camera went by itself: unplugged, or taken back by the system. */
    end() {
      state.readyState = 'ended';
    },
  };
}

/** A camera that answers one stream of one track, and a page that reads `frames` from it, one at each look. */
function camera(frames: readonly (string | null)[] = []) {
  const video = track();
  const stream = { getTracks: () => [video], getVideoTracks: () => [video] } as unknown as MediaStream;
  const getUserMedia = vi.fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>(() =>
    Promise.resolve(stream),
  );
  const element = {
    srcObject: null as MediaStream | null,
    muted: false,
    playsInline: false,
    readyState: 4,
    videoWidth: 1280,
    videoHeight: 720,
    play: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    pause: vi.fn<() => void>(),
  };
  const drawn: [number, number][] = [];
  const context = {
    drawImage: vi.fn((_source: unknown, _x: number, _y: number, width: number, height: number) => {
      drawn.push([width, height]);
    }),
    getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => ({
      data: new Uint8ClampedArray(width * height * 4),
    })),
  };
  const canvas = { width: 0, height: 0, getContext: vi.fn(() => context) };
  let looks = 0;
  const decode = vi.fn<QrDecoder>(() => {
    const read = frames[looks] ?? null;
    looks += 1;
    return read;
  });
  const pause = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const environment: CameraEnvironment = {
    mediaDevices: { getUserMedia },
    createVideo: () => element as unknown as HTMLVideoElement,
    createCanvas: () => canvas as unknown as HTMLCanvasElement,
    pause,
    decoder: () => Promise.resolve(decode),
  };
  return { environment, getUserMedia, stream, track: video, element, canvas, context, drawn, decode, pause };
}

function reading(environment: CameraEnvironment, stop = new AbortController()) {
  const pictures: QrPicture[] = [];
  const read = cameraQrScanner(environment).read({
    signal: stop.signal,
    onPicture: (picture) => {
      pictures.push(picture);
    },
  });
  return { read, pictures, stop };
}

/** Why a read failed: the scan problem it names. */
async function problemOf(read: Promise<unknown>): Promise<unknown> {
  try {
    await read;
  } catch (error) {
    return error instanceof QrScanError ? error.problem : error;
  }
  return 'read';
}

describe('cameraQrScanner', () => {
  it('given a camera that sees a QR code at its third look, when read, then answers its text, shows the picture meanwhile and stops the camera (UC-11 step 3)', async () => {
    // Arrange
    const t = camera([null, null, PAIRING_QR]);

    // Act
    const { read, pictures } = reading(t.environment);
    const text = await read;

    // Assert
    expect(text).toBe(PAIRING_QR);
    expect(pictures).toEqual([{ kind: 'stream', stream: t.stream }]);
    expect(t.decode).toHaveBeenCalledTimes(3);
    expect(t.pause).toHaveBeenCalledTimes(2);
    expect(t.track.stop).toHaveBeenCalledOnce();
    expect(t.element.pause).toHaveBeenCalled();
    expect(t.element.srcObject).toBeNull();
  });

  it('given a phone, when the camera is asked for, then it is the one facing away, without the microphone', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);

    // Act
    await reading(t.environment).read;

    // Assert
    expect(t.getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: false,
      video: { facingMode: { ideal: 'environment' } },
    });
    expect(t.element.muted).toBe(true);
    expect(t.element.playsInline).toBe(true);
    expect(t.element.play).toHaveBeenCalledOnce();
  });

  it('given a picture larger than a QR code needs, when looked at, then it is read at most 720 pixels on its long side', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    t.element.videoWidth = 1920;
    t.element.videoHeight = 1080;

    // Act
    await reading(t.environment).read;

    // Assert
    expect(t.drawn).toEqual([[720, 405]]);
    expect([t.canvas.width, t.canvas.height]).toEqual([720, 405]);
    expect(t.decode).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8ClampedArray), 720, 405);
  });

  it('given a camera that has no picture yet, when looked at, then it waits for one without reading', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    t.element.readyState = 1;
    t.pause.mockImplementationOnce(() => {
      t.element.readyState = 4;
      return Promise.resolve();
    });

    // Act
    const text = await reading(t.environment).read;

    // Assert
    expect(text).toBe(PAIRING_QR);
    expect(t.context.drawImage).toHaveBeenCalledOnce();
  });

  it.each([
    ['NotAllowedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'no-camera'],
    ['OverconstrainedError', 'no-camera'],
    ['NotReadableError', 'unavailable'],
    ['AbortError', 'unavailable'],
  ] as const)('given the browser refuses the camera with %s, when read, then says %s', async (name, problem) => {
    // Arrange
    const t = camera();
    t.getUserMedia.mockRejectedValueOnce(new DOMException('refused', name));

    // Act
    const failed = await problemOf(reading(t.environment).read);

    // Assert
    expect(failed).toBe(problem);
  });

  it('given a page without the camera API, when read, then says it cannot be used here (AF-05)', async () => {
    // Arrange
    const t = camera();

    // Act
    const failed = await problemOf(reading({ ...t.environment, mediaDevices: undefined }).read);

    // Assert
    expect(failed).toBe('unsupported');
    expect(t.getUserMedia).not.toHaveBeenCalled();
  });

  it('given a page that cannot read pixels, when read, then says it cannot be used here and stops the camera', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    t.canvas.getContext.mockReturnValueOnce(null as never);

    // Act
    const failed = await problemOf(reading(t.environment).read);

    // Assert
    expect(failed).toBe('unsupported');
    expect(t.track.stop).toHaveBeenCalledOnce();
  });

  it('given the picture does not start, when read, then says the camera could not be used and stops it', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    t.element.play.mockRejectedValueOnce(new DOMException('interrupted', 'AbortError'));

    // Act
    const failed = await problemOf(reading(t.environment).read);

    // Assert
    expect(failed).toBe('unavailable');
    expect(t.track.stop).toHaveBeenCalledOnce();
  });

  it('given the camera goes while it looks, when read, then says the camera could not be used', async () => {
    // Arrange
    const t = camera([null, null]);
    t.pause.mockImplementationOnce(() => {
      t.track.end();
      return Promise.resolve();
    });

    // Act
    const failed = await problemOf(reading(t.environment).read);

    // Assert
    expect(failed).toBe('unavailable');
    expect(t.decode).toHaveBeenCalledOnce();
  });

  it('given the camera looking, when stopped, then the camera is stopped at once and nothing is read', async () => {
    // Arrange
    const t = camera();
    const stop = new AbortController();
    let stoppedAtOnce = false;
    t.pause.mockImplementation(() => {
      if (t.pause.mock.calls.length === 2) {
        stop.abort();
        stoppedAtOnce = t.track.stop.mock.calls.length === 1;
      }
      return Promise.resolve();
    });

    // Act
    const text = await reading(t.environment, stop).read;

    // Assert
    expect(text).toBeNull();
    expect(stoppedAtOnce).toBe(true);
    expect(t.element.srcObject).toBeNull();
    expect(t.decode).toHaveBeenCalledTimes(2);
  });

  it('given it is stopped while the browser asks for the camera, when the camera opens, then it is stopped and no picture is shown', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    const stop = new AbortController();
    t.getUserMedia.mockImplementationOnce(() => {
      stop.abort();
      return Promise.resolve(t.stream);
    });

    // Act
    const { read, pictures } = reading(t.environment, stop);
    const text = await read;

    // Assert
    expect(text).toBeNull();
    expect(pictures).toEqual([]);
    expect(t.track.stop).toHaveBeenCalledOnce();
    expect(t.decode).not.toHaveBeenCalled();
  });

  it('given it is stopped while the picture starts, when stopping interrupts it, then nothing is read and nothing is said', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    const stop = new AbortController();
    // As a browser does: pausing a video that is starting rejects its play().
    t.element.play.mockImplementationOnce(() => {
      stop.abort();
      return Promise.reject(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError'));
    });

    // Act
    const { read, pictures } = reading(t.environment, stop);
    const text = await read;

    // Assert
    expect(text).toBeNull();
    expect(pictures).toEqual([]);
    expect(t.track.stop).toHaveBeenCalledOnce();
  });

  it('given it is already stopped, when read, then the camera is never asked for', async () => {
    // Arrange
    const t = camera([PAIRING_QR]);
    const stop = new AbortController();
    stop.abort();

    // Act
    const text = await reading(t.environment, stop).read;

    // Assert
    expect(text).toBeNull();
    expect(t.getUserMedia).not.toHaveBeenCalled();
  });

  it('given the decoder does not load, when read, then says the camera could not be used and stops it', async () => {
    // Arrange
    const t = camera();

    // Act
    const failed = await problemOf(
      reading({ ...t.environment, decoder: () => Promise.reject(new TypeError('Failed to fetch the module')) }).read,
    );

    // Assert
    expect(failed).toBe('unavailable');
    expect(t.track.stop).toHaveBeenCalledOnce();
  });
});

/** `text` as a QR code's picture: RGBA pixels, black on white, each module `scale` pixels wide, in a white margin. */
function pictureOf(text: string, scale = 4, margin = 4) {
  const { modules } = create(text, { errorCorrectionLevel: 'M' });
  const side = (modules.size + margin * 2) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let row = 0; row < modules.size; row += 1) {
    for (let column = 0; column < modules.size; column += 1) {
      if (modules.get(row, column) === 0) {
        continue;
      }
      for (let y = 0; y < scale; y += 1) {
        for (let x = 0; x < scale; x += 1) {
          const at = (((row + margin) * scale + y) * side + (column + margin) * scale + x) * 4;
          pixels.fill(0, at, at + 3);
        }
      }
    }
  }
  return { pixels, side };
}

describe('jsQrDecoder', () => {
  it("given the picture of a pairing's QR code, when decoded, then answers the text it holds (NFR-19: the decoder is the app's own)", async () => {
    // Arrange
    const { pixels, side } = pictureOf(PAIRING_QR);
    const decode = await jsQrDecoder();

    // Act
    const text = decode(pixels, side, side);

    // Assert
    expect(text).toBe(PAIRING_QR);
  });

  it('given a picture with no QR code in it, when decoded, then answers nothing', async () => {
    // Arrange
    const decode = await jsQrDecoder();

    // Act
    const text = decode(new Uint8ClampedArray(64 * 64 * 4).fill(255), 64, 64);

    // Assert
    expect(text).toBeNull();
  });
});

describe('browserCamera', () => {
  it("given the page, when its camera is described, then it is the browser's own: its media devices, and a video and a canvas that are not in the page", async () => {
    // Arrange
    const mediaDevices = { getUserMedia: vi.fn() };
    vi.stubGlobal('navigator', { mediaDevices });

    // Act
    const environment = browserCamera();
    const video = environment.createVideo();
    const canvas = environment.createCanvas();
    vi.useFakeTimers();
    const paused = environment.pause();
    await vi.advanceTimersByTimeAsync(150);
    await paused;
    vi.useRealTimers();
    vi.unstubAllGlobals();

    // Assert
    expect(environment.mediaDevices).toBe(mediaDevices);
    expect(video).toBeInstanceOf(HTMLVideoElement);
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(video.isConnected).toBe(false);
    expect(canvas.isConnected).toBe(false);
    expect(environment.decoder).toBe(jsQrDecoder);
  });
});
