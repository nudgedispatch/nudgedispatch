// Thin wrapper over the vendored QR encoder so invoice code does not import the booking-QR page module.
import qrcodegen from "./vendor/qrcodegen.js";

const { QrCode } = qrcodegen;

export function encodeQrMatrix(text) {
  const qr = QrCode.encodeText(String(text), QrCode.Ecc.MEDIUM);
  const size = qr.size;
  const dark = [];
  for (let y = 0; y < size; y++) {
    const row = [];
    for (let x = 0; x < size; x++) row.push(qr.getModule(x, y));
    dark.push(row);
  }
  return { size, dark };
}
