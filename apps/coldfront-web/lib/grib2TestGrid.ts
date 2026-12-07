/**
 * Test-only GRIB2 message builder: grid template 3.0 and data template 0.
 * Shared by `grib2.test.ts` and `server/proxy.test.ts`; the Worker never imports it.
 */

export interface TestGrib2Options {
  ni: number;
  nj: number;
  /** First grid point (first packed value). */
  la1: number;
  lo1: number;
  di: number;
  dj: number;
  /** 0 (north to south) or 64 (south to north). */
  scanMode?: number;
  /** Packed integers in scan order. `null` marks a bitmap-masked cell. */
  values: Array<number | null>;
  bits?: number;
  reference?: number;
  binaryScale?: number;
  decimalScale?: number;
  dataTemplate?: number;
  /** UTC hour for the section 1 reference time. */
  year?: number;
  month?: number;
  day?: number;
  hour?: number;
  forecastHour?: number;
}

export function buildTestGrib2(options: TestGrib2Options): ArrayBuffer {
  const scanMode = options.scanMode ?? 0;
  const bits = options.bits ?? 8;
  const masked = options.values.some((value) => value === null);
  const sections: Uint8Array[] = [
    section1(options),
    section3(options, scanMode),
    section4(options),
    section5(options, bits),
  ];
  if (masked) sections.push(section6(options.values));
  sections.push(section7(options.values, bits));
  const payload = sections.reduce((total, section) => total + section.length, 0);
  const totalLength = 16 + payload + 4;
  const message = new Uint8Array(totalLength);
  const view = new DataView(message.buffer);
  message.set([0x47, 0x52, 0x49, 0x42, 0, 0, 0, 2], 0);
  view.setBigUint64(8, BigInt(totalLength));
  let offset = 16;
  for (const section of sections) {
    message.set(section, offset);
    offset += section.length;
  }
  message.set([0x37, 0x37, 0x37, 0x37], offset);
  return message.buffer;
}

function section1(options: TestGrib2Options): Uint8Array {
  const bytes = new Uint8Array(21);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 21);
  bytes[4] = 1;
  view.setUint16(5, 9);
  view.setUint16(7, 0);
  bytes[9] = 2;
  bytes[10] = 1;
  bytes[11] = 1;
  view.setUint16(12, options.year ?? 2026);
  bytes[14] = options.month ?? 12;
  bytes[15] = options.day ?? 7;
  bytes[16] = options.hour ?? 14;
  bytes[17] = 20;
  bytes[18] = 0;
  bytes[19] = 0;
  bytes[20] = 0;
  return bytes;
}

function section3(options: TestGrib2Options, scanMode: number): Uint8Array {
  const bytes = new Uint8Array(72);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 72);
  bytes[4] = 3;
  bytes[5] = 0;
  view.setUint32(6, options.ni * options.nj);
  view.setUint16(12, 0);
  bytes[14] = 6;
  const rowStep = (scanMode & 0x40) === 0 ? -1 : 1;
  const columnStep = (scanMode & 0x80) === 0 ? 1 : -1;
  view.setUint32(30, options.ni);
  view.setUint32(34, options.nj);
  view.setUint32(46, Math.round(options.la1 * 1e6));
  view.setUint32(50, Math.round(options.lo1 * 1e6));
  view.setUint32(55, Math.round((options.la1 + rowStep * (options.nj - 1) * options.dj) * 1e6));
  view.setUint32(59, Math.round((options.lo1 + columnStep * (options.ni - 1) * options.di) * 1e6));
  view.setUint32(63, Math.round(options.di * 1e6));
  view.setUint32(67, Math.round(options.dj * 1e6));
  bytes[71] = scanMode;
  return bytes;
}

function section4(options: TestGrib2Options): Uint8Array {
  const bytes = new Uint8Array(34);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 34);
  bytes[4] = 4;
  view.setUint16(7, 0);
  bytes[9] = 2;
  bytes[17] = 1;
  view.setUint32(18, options.forecastHour ?? 1);
  bytes[22] = 103;
  bytes[28] = 255;
  return bytes;
}

function section5(options: TestGrib2Options, bits: number): Uint8Array {
  const bytes = new Uint8Array(21);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 21);
  bytes[4] = 5;
  view.setUint32(5, options.values.length);
  view.setUint16(9, options.dataTemplate ?? 0);
  view.setFloat32(11, options.reference ?? 0);
  view.setInt16(15, options.binaryScale ?? 0);
  view.setInt16(17, options.decimalScale ?? 0);
  bytes[19] = bits;
  return bytes;
}

function section6(values: Array<number | null>): Uint8Array {
  const length = 6 + Math.ceil(values.length / 8);
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, length);
  bytes[4] = 6;
  bytes[5] = 0;
  values.forEach((value, index) => {
    if (value === null) return;
    bytes[6 + (index >> 3)] |= 1 << (7 - (index & 7));
  });
  return bytes;
}

function section7(values: Array<number | null>, bits: number): Uint8Array {
  const present = values.filter((value): value is number => value !== null);
  const payload = bits === 8 ? present.length : Math.ceil((present.length * bits) / 8);
  const bytes = new Uint8Array(5 + payload);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length);
  bytes[4] = 7;
  if (bits === 8) {
    bytes.set(present, 5);
    return bytes;
  }
  let bit = 0;
  for (const value of present) {
    for (let step = bits - 1; step >= 0; step -= 1) {
      const position = 5 * 8 + bit;
      if (((value >> step) & 1) === 1) bytes[position >> 3] |= 1 << (7 - (position & 7));
      bit += 1;
    }
  }
  return bytes;
}
