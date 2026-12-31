import { QrScanError, type QrScanner } from '../qr-scanner';

/**
 * The part of the shell's barcode scanner plugin (@tauri-apps/plugin-barcode-scanner) Android's scanner uses. `scan`
 * looks for a QR code alone, the camera drawn behind the page (tauri-modules.ts says how).
 */
export interface BarcodeScannerPlugin {
  /** Whether Android lets the app use the camera: `granted`, `denied`, or not asked yet. */
  checkPermissions(): Promise<string>;
  /** Asks the User for the camera, where Android still asks; answers as `checkPermissions`. */
  requestPermissions(): Promise<string>;
  /** Opens the camera and answers the first code it reads; rejected when `cancel` stops it. */
  scan(): Promise<{ content: string }>;
  /** Stops the scan and closes the camera. */
  cancel(): Promise<void>;
}

/**
 * Reading a QR code on Android (UC-11 step 3), with Tauri's barcode scanner plugin: Android is asked for the camera
 * the first time, then the plugin opens it behind the page, which lets it through, and reads the code itself. Stopping
 * cancels the plugin's scan, which closes the camera. A device without a camera gets no answer from the plugin: the
 * screen keeps its way to stop, and the code is typed (AF-05).
 */
export function androidQrScanner(plugin: BarcodeScannerPlugin): QrScanner {
  return {
    async read({ signal, onPicture }) {
      // Asked anew each time: it changes while this waits for Android's answer and for the scan.
      const stopped = () => signal.aborted;
      if (stopped()) {
        return null;
      }
      let allowed: boolean;
      try {
        allowed = (await plugin.checkPermissions()) === 'granted' || (await plugin.requestPermissions()) === 'granted';
      } catch (error) {
        throw new QrScanError('unavailable', { cause: error });
      }
      if (!allowed) {
        throw new QrScanError('denied');
      }
      if (stopped()) {
        return null;
      }
      const cancel = () => {
        void plugin.cancel().catch(() => undefined);
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        onPicture({ kind: 'behind' });
        const { content } = await plugin.scan();
        return stopped() ? null : content;
      } catch (error) {
        if (stopped()) {
          return null;
        }
        throw new QrScanError('unavailable', { cause: error });
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
  };
}
