import { create } from 'qrcode';
import { useMemo } from 'react';

/** The quiet zone around the code, in modules, which scanners need to find it. */
const QUIET_ZONE = 4;

/**
 * A pairing's QR code (UC-11 step 2), drawn as SVG from qrcode's modules: no image is made and nothing is fetched
 * (NFR-19). It holds the pairing's identifier and one-time secret, so it is shown only on the device that opened it.
 */
export function PairingQrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = create(text, { errorCorrectionLevel: 'M' });
    let d = '';
    for (let row = 0; row < modules.size; row += 1) {
      for (let column = 0; column < modules.size; column += 1) {
        if (modules.get(row, column) !== 0) {
          d += `M${String(column)} ${String(row)}h1v1h-1z`;
        }
      }
    }
    return { size: modules.size, path: d };
  }, [text]);
  const total = size + QUIET_ZONE * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      className="pairing-qr"
      viewBox={`${String(-QUIET_ZONE)} ${String(-QUIET_ZONE)} ${String(total)} ${String(total)}`}
      width={240}
      height={240}
      shapeRendering="crispEdges"
    >
      <rect x={-QUIET_ZONE} y={-QUIET_ZONE} width={total} height={total} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
