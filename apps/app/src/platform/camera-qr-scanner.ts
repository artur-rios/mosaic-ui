import { QrScanError, type QrScanner, type QrScanProblem } from './qr-scanner';

/** Reads the QR code in a picture of RGBA pixels: its text, or null when it finds none. */
export type QrDecoder = (pixels: Uint8ClampedArray, width: number, height: number) => string | null;

/** What reading a QR code with the page's camera takes from the browser or the web view; tests pass their own. */
export interface CameraEnvironment {
  /** `navigator.mediaDevices`: absent on a page that is not secure, and where the browser or web view has no capture. */
  mediaDevices: Pick<MediaDevices, 'getUserMedia'> | undefined;
  /** A video element of the page's document, never added to it: it plays the camera so its picture can be read. */
  createVideo: () => HTMLVideoElement;
  /** A canvas of the page's document, never added to it: the picture is drawn on it to take its pixels. */
  createCanvas: () => HTMLCanvasElement;
  /** Waits between two looks at the picture. */
  pause: () => Promise<void>;
  /** The decoder, loaded with the first scan. */
  decoder: () => Promise<QrDecoder>;
}

/** How long the scanner waits between two looks: several a second, without keeping a processor busy. */
const LOOK_EVERY_MS = 150;

/** The picture is read no larger than this on its long side: a QR code held to a camera needs no more. */
const LONGEST_SIDE = 720;

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the video has a picture to draw. */
const HAVE_CURRENT_DATA = 2;

/**
 * jsQR, part of the app's own build and loaded with the first scan (NFR-19: nothing is fetched from outside, and the
 * picture never leaves the device). A pairing's QR code is dark on light, so the inverted picture is not tried.
 */
export async function jsQrDecoder(): Promise<QrDecoder> {
  const { default: jsQR } = await import('jsqr');
  return (pixels, width, height) => jsQR(pixels, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/** The browser's, or the web view's, own camera and document. */
export function browserCamera(): CameraEnvironment {
  return {
    mediaDevices: (navigator as { mediaDevices?: MediaDevices }).mediaDevices,
    createVideo: () => document.createElement('video'),
    createCanvas: () => document.createElement('canvas'),
    pause: () => new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS)),
    decoder: jsQrDecoder,
  };
}

/** Why `getUserMedia` refused, in the scanner's terms. */
function refusal(error: unknown): QrScanProblem {
  // A DOMException's name, read as the property it is: it need not be an Error of the page's own.
  const name = typeof error === 'object' && error !== null && 'name' in error ? String(error.name) : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'denied';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'no-camera';
  }
  return 'unavailable';
}

/**
 * Reading a QR code with the page's own camera (UC-11 step 3), in the web version and the Windows and Linux apps:
 * `getUserMedia` opens the camera, the one facing away where the device has two, without the microphone; a video
 * element out of the page plays it, and its picture is drawn on a canvas and handed to the decoder several times a
 * second until a QR code is read. The stream is given to the screen to show. The camera's tracks are stopped as soon as
 * a code is read, the scan is stopped or it fails, so the camera's light goes out with it.
 */
export function cameraQrScanner(environment: CameraEnvironment): QrScanner {
  return {
    async read({ signal, onPicture }) {
      // Asked anew each time: it changes while this waits for the camera, the decoder and the picture.
      const stopped = () => signal.aborted;
      if (stopped()) {
        return null;
      }
      const { mediaDevices } = environment;
      if (typeof mediaDevices?.getUserMedia !== 'function') {
        throw new QrScanError('unsupported');
      }
      let stream: MediaStream;
      try {
        stream = await mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
      } catch (error) {
        throw new QrScanError(refusal(error), { cause: error });
      }
      const video = environment.createVideo();
      let closed = false;
      const close = () => {
        if (closed) {
          return;
        }
        closed = true;
        video.pause();
        video.srcObject = null;
        for (const track of stream.getTracks()) {
          track.stop();
        }
      };
      signal.addEventListener('abort', close, { once: true });
      try {
        if (stopped()) {
          return null;
        }
        const canvas = environment.createCanvas();
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (context === null) {
          throw new QrScanError('unsupported');
        }
        const decode = await environment.decoder();
        // Muted and in the page's own flow: a phone's browser then plays it without a tap, and not full screen.
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        await video.play();
        if (!stopped()) {
          onPicture({ kind: 'stream', stream });
        }
        while (!stopped()) {
          if (stream.getVideoTracks().every((track) => track.readyState === 'ended')) {
            throw new QrScanError('unavailable');
          }
          if (video.readyState >= HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
            const scale = Math.min(1, LONGEST_SIDE / Math.max(video.videoWidth, video.videoHeight));
            const width = Math.round(video.videoWidth * scale);
            const height = Math.round(video.videoHeight * scale);
            canvas.width = width;
            canvas.height = height;
            context.drawImage(video, 0, 0, width, height);
            const text = decode(context.getImageData(0, 0, width, height).data, width, height);
            if (text !== null && text !== '') {
              return text;
            }
          }
          await environment.pause();
        }
        return null;
      } catch (error) {
        if (stopped()) {
          return null;
        }
        throw error instanceof QrScanError ? error : new QrScanError('unavailable', { cause: error });
      } finally {
        signal.removeEventListener('abort', close);
        close();
      }
    },
  };
}
