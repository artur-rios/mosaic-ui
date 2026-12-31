import { folderUnreachableText } from '@mosaic/core';
import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { QrPicture, QrScanProblem } from '../platform/qr-scanner';
import type { PairDeviceProblem, PairDeviceState } from '../stores/pair-device-store';
import { Field } from './Field';
import { VAULT_HOME_PATH } from './paths';

/**
 * Set on the page's root while Android's scanner draws the camera behind the page: the stylesheet then lets the camera
 * through, and keeps only the words that say where to point it and the way to stop (theme/account.css).
 */
const CAMERA_BEHIND_CLASS = 'camera-behind';

/** Why the camera read nothing (AF-05): each ends with the way that always remains, typing the code. */
function describeCamera(reason: QrScanProblem): string {
  switch (reason) {
    case 'denied':
      return 'Mosaic was not allowed to use the camera. Allow it in the settings of the browser or of this device and scan again, or type the code.';
    case 'no-camera':
      return 'No camera was found on this device. Type the code instead.';
    case 'unsupported':
      return 'Mosaic cannot use a camera here. Type the code instead.';
    case 'unavailable':
      return 'The camera could not be used. Close what else is using it and scan again, or type the code.';
  }
}

function describeProblem(problem: PairDeviceProblem): string {
  switch (problem.kind) {
    case 'code-invalid':
      return 'Enter the 8-character code the other device shows.';
    case 'qr-invalid':
      return 'This QR code is not a Mosaic pairing code. Scan the one the other device shows, or type its code.';
    case 'camera':
      return describeCamera(problem.reason);
    case 'not-found':
      return 'This code does not open a pairing. Check it, or start again on the other device.';
    case 'expired':
      return 'This pairing has expired. Start again on the other device to get a new code.';
    case 'declined':
      return 'The pairing was declined on the other device.';
    case 'already-requested':
      return 'Another device already used this code. Start again on the other device to get a new one.';
    case 'agent-only-cli':
      return 'This code is for an agent device, which only the Mosaic CLI can be. Pair this app as a full device.';
    case 'unreadable':
      return 'The keys this device received did not open. Nothing was kept: start again on the other device.';
    case 'too-many-attempts':
      return `Too many attempts. Wait ${String(problem.retryAfterSeconds)} seconds and try again.`;
    case 'folder-unreachable':
      return folderUnreachableText(problem.reason);
    case 'offline':
      return 'Pairing needs a connection to the server, and this device cannot reach it.';
    case 'unavailable':
      return 'This device cannot be paired right now. Try again later.';
    case 'no-server':
      return 'This app has no server to pair through.';
  }
}

/** Step 3: the other device's QR code scanned, where this device can, or its code typed once (AF-05). */
function EnterCode({
  problem,
  canScan,
  onPair,
  onScan,
}: {
  problem: PairDeviceProblem | null;
  canScan: boolean;
  onPair: (code: string) => void;
  onScan: () => void;
}) {
  const [code, setCode] = useState('');
  const fieldProblem = problem?.kind === 'code-invalid' ? describeProblem(problem) : undefined;
  return (
    <form
      aria-label="Pair this device"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const typed = code;
        setCode('');
        onPair(typed);
      }}
    >
      {canScan ? (
        <p>
          On a device where your vault is unlocked, choose to add a device: it shows a QR code and a code. Scan the QR
          code with this device&apos;s camera, or type the code here. No passphrase is needed, and you approve this
          device there.
        </p>
      ) : (
        <p>
          On a device where your vault is unlocked, choose to add a device: it shows a code. Type it here. No passphrase
          is needed, and you approve this device there.
        </p>
      )}
      {problem !== null && fieldProblem === undefined ? <p role="alert">{describeProblem(problem)}</p> : null}
      {canScan ? (
        <button type="button" onClick={onScan}>
          Scan the QR code
        </button>
      ) : null}
      <Field label="Pairing code" type="text" autoComplete="off" value={code} error={fieldProblem} onChange={setCode} />
      <button type="submit">Pair</button>
    </form>
  );
}

/** What the camera sees, played in the page: muted, and in its place on a phone, never full screen. */
function CameraPicture({ stream }: { stream: MediaStream }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (element === null) {
      return undefined;
    }
    element.srcObject = stream;
    return () => {
      element.srcObject = null;
    };
  }, [stream]);
  return <video ref={video} className="pairing-camera" aria-label="What the camera sees" muted playsInline autoPlay />;
}

/**
 * Step 3 with the camera: it looks for the other device's QR code until it reads one or is stopped. The app hidden
 * stops it too, so the camera never stays open out of sight. Android's scanner draws the camera behind the page, which
 * lets it through meanwhile.
 */
function Scanning({ picture, onStop }: { picture: QrPicture | null; onStop: () => void }) {
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === 'hidden') {
        onStop();
      }
    };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [onStop]);

  const behind = picture?.kind === 'behind';
  useEffect(() => {
    if (!behind) {
      return undefined;
    }
    document.documentElement.classList.add(CAMERA_BEHIND_CLASS);
    return () => {
      document.documentElement.classList.remove(CAMERA_BEHIND_CLASS);
    };
  }, [behind]);

  return (
    <section aria-label="Scan the QR code" className="pairing-scan">
      <p role="status" className="state-note">
        {picture === null ? 'Opening the camera…' : 'Point the camera at the QR code the other device shows.'}
      </p>
      {picture?.kind === 'stream' ? <CameraPicture stream={picture.stream} /> : null}
      <button type="button" onClick={onStop}>
        Stop scanning
      </button>
    </section>
  );
}

/**
 * Joining the vault from another device (UC-11, the new device's side): the other device's QR code scanned with the
 * camera, or its code typed (step 3; AF-05 where no camera reads it), the wait while the User approves on the other
 * device (steps 4–5), then the vault's home (step 6) with the session and keys it received. A declined, expired or used
 * code says so (AF-01–AF-04). Leaving the screen while the camera looks stops it.
 */
export function PairDeviceScreen({ store }: { store: StoreApi<PairDeviceState> }) {
  const status = useStore(store, (state) => state.status);
  const canScan = useStore(store, (state) => state.canScan);
  const pair = useStore(store, (state) => state.pair);
  const scan = useStore(store, (state) => state.scan);
  const cancel = useStore(store, (state) => state.cancel);

  // The screen left for good stops the camera. React, when it checks a component, unmounts and mounts it again at once:
  // the count of mounts tells that from leaving, a moment later.
  const mounts = useRef(0);
  useEffect(() => {
    mounts.current += 1;
    const mount = mounts.current;
    return () => {
      queueMicrotask(() => {
        if (mounts.current === mount && store.getState().status.state === 'scanning') {
          store.getState().cancel();
        }
      });
    };
  }, [store]);

  if (status.state === 'joined') {
    return <Navigate to={VAULT_HOME_PATH} replace />;
  }

  return (
    <section className="screen-steps screen-card" aria-labelledby="pair-device-heading">
      <h1 id="pair-device-heading">Pair this device</h1>
      {status.state === 'entering' ? (
        <EnterCode
          problem={status.problem}
          canScan={canScan}
          onPair={(code) => {
            void pair(code);
          }}
          onScan={() => {
            void scan();
          }}
        />
      ) : null}
      {status.state === 'scanning' ? <Scanning picture={status.picture} onStop={cancel} /> : null}
      {status.state === 'requesting' ? (
        <p role="status" className="state-note">
          Asking to pair…
        </p>
      ) : null}
      {status.state === 'waiting' ? (
        <section aria-label="Waiting for approval">
          <p role="status" aria-live="polite">
            Approve this device on the other device. Waiting until{' '}
            {status.expiresAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}…
          </p>
          <p>
            Security code: <strong aria-label="Security code">{status.fingerprint}</strong>
          </p>
          <p>The other device shows a security code too: approve this device there only if it shows this same code.</p>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </section>
      ) : null}
    </section>
  );
}
