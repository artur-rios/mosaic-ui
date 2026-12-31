// Reading a QR code with the device's camera (UC-11 step 3): what the pairing screen asks of each platform. The web
// version and the Windows and Linux apps open the camera themselves and read its picture in the page
// (camera-qr-scanner.ts); Android scans through the shell's barcode scanner plugin (tauri/android-qr-scanner.ts). Tests
// pass a scanner that opens no camera.

/** Why the camera read nothing (AF-05: the code is typed instead). */
export type QrScanProblem =
  /** There is no way to open a camera here: an old browser, a page that is not secure, a web view without capture. */
  | 'unsupported'
  /** The device has no camera. */
  | 'no-camera'
  /** The User, the browser or the system refused the camera. */
  | 'denied'
  /** The camera is there and allowed, and did not open or went: another program holds it, or it failed. */
  | 'unavailable';

/** The camera could not be used, and why. */
export class QrScanError extends Error {
  constructor(
    readonly problem: QrScanProblem,
    options?: ErrorOptions,
  ) {
    super(`The camera cannot scan: ${problem}.`, options);
    this.name = 'QrScanError';
  }
}

/** Where the camera's picture is seen while it looks. */
export type QrPicture =
  /** In the page, which plays the camera's stream. */
  | { kind: 'stream'; stream: MediaStream }
  /** Behind the page, drawn by the system: the page lets it through (Android's scanner). */
  | { kind: 'behind' };

export interface QrScanner {
  /**
   * Opens the camera and looks until it reads one QR code: its text, whatever it holds; null once `signal` stops it.
   * `onPicture` is told where the picture is seen, once the camera is open. QrScanError when the camera cannot be used.
   * However it ends, the camera is closed: at once when stopped, and before this answers otherwise.
   */
  read(options: { signal: AbortSignal; onPicture: (picture: QrPicture) => void }): Promise<string | null>;
}
