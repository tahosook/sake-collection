import crypto from 'node:crypto';
import { Page, Route } from '@playwright/test';
import type { BottleRecord, PhotoRecord } from '../../src/types/sake';

export const ALLOWED_LOCAL_ORIGIN = 'http://127.0.0.1:4173';
export const MOCK_GAS_URL = 'https://mock-gas.invalid/exec';

export interface NetworkGuardOptions {
  mockGasHandler?: (route: Route) => Promise<void>;
  syncConfigHandler?: (route: Route) => Promise<void>;
  geminiProxyHandler?: (route: Route) => Promise<void>;
}

export interface IdbSnapshot {
  bottles: BottleRecord[];
  photos: PhotoRecord[];
  meta: Record<string, unknown>;
}

export async function installStrictNetworkGuard(
  page: Page,
  blockedUrls: string[],
  options: NetworkGuardOptions = {}
): Promise<void> {
  await page.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    let parsed: URL;
    try {
      parsed = new URL(reqUrl);
    } catch {
      blockedUrls.push(reqUrl);
      await route.abort('blockedbyclient');
      return;
    }

    if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') {
      await route.continue();
      return;
    }

    if (reqUrl === MOCK_GAS_URL && options.mockGasHandler) {
      await options.mockGasHandler(route);
      return;
    }

    if (parsed.origin !== ALLOWED_LOCAL_ORIGIN) {
      blockedUrls.push(reqUrl);
      await route.abort('blockedbyclient');
      return;
    }

    if (parsed.pathname === '/api/gemini') {
      if (options.geminiProxyHandler) {
        await options.geminiProxyHandler(route);
      } else {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            ok: false,
            available: false,
            code: 'proxy_unconfigured',
            error: 'Local E2E mode (proxy unconfigured)',
          }),
        });
      }
      return;
    }

    if (parsed.pathname === '/api/sync-config') {
      if (options.syncConfigHandler) {
        await options.syncConfigHandler(route);
      } else {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: JSON.stringify({ ok: false, error: 'Local E2E mode' }),
        });
      }
      return;
    }

    await route.continue();
  });
}

export async function readIdbSnapshot(page: Page): Promise<IdbSnapshot> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('sake-collection-db', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });

    try {
      const readStore = <T>(storeName: string): Promise<T[]> =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const getReq = store.getAll();
          getReq.onsuccess = () => resolve(getReq.result as T[]);
          getReq.onerror = () => reject(getReq.error ?? new Error(`Failed reading ${storeName}`));
        });

      const [bottles, photos, metaRecords] = await Promise.all([
        readStore<BottleRecord>('bottles'),
        readStore<PhotoRecord>('photos'),
        readStore<{ key: string; value: unknown }>('meta'),
      ]);

      const meta: Record<string, unknown> = {};
      for (const item of metaRecords) {
        meta[item.key] = item.value;
      }

      return { bottles, photos, meta };
    } finally {
      db.close();
    }
  });
}

export async function createSyntheticExifJpegBuffer(
  page: Page,
  width: number,
  height: number,
  exifMarkerText: string
): Promise<Buffer> {
  const base64Jpeg = await page.evaluate(
    ({ w, h }) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Failed to obtain 2D canvas context');
      }
      ctx.fillStyle = '#f5f0e6';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#2c221e';
      ctx.fillRect(Math.round(w * 0.1), Math.round(h * 0.1), Math.round(w * 0.35), Math.round(h * 0.8));
      ctx.fillStyle = '#9b3d2f';
      ctx.fillRect(Math.round(w * 0.55), Math.round(h * 0.1), Math.round(w * 0.35), Math.round(h * 0.8));

      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      const commaIdx = dataUrl.indexOf(',');
      return dataUrl.slice(commaIdx + 1);
    },
    { w: width, h: height }
  );

  const original = Buffer.from(base64Jpeg, 'base64');
  if (original.length < 2 || original[0] !== 0xff || original[1] !== 0xd8) {
    throw new Error('Generated canvas output is not a valid JPEG');
  }

  // Build an APP1 (0xFF 0xE1) EXIF segment containing "Exif\0\0" and mock GPS/device bytes
  const exifHeader = Buffer.from('Exif\0\0', 'ascii');
  const tiffStub = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
  const tagBytes = Buffer.from(`${exifMarkerText}\0`, 'utf8');
  const app1Payload = Buffer.concat([exifHeader, tiffStub, tagBytes]);
  const segmentLength = app1Payload.length + 2;
  const app1Segment = Buffer.alloc(2 + segmentLength);
  app1Segment[0] = 0xff;
  app1Segment[1] = 0xe1;
  app1Segment.writeUInt16BE(segmentLength, 2);
  app1Payload.copy(app1Segment, 4);

  return Buffer.concat([original.subarray(0, 2), app1Segment, original.subarray(2)]);
}

export function decodePhotoDataUrl(dataUrl: string): Buffer {
  const prefix = 'data:image/jpeg;base64,';
  if (!dataUrl.startsWith(prefix)) {
    throw new Error(`Expected JPEG Data URL, got prefix: ${dataUrl.slice(0, 32)}`);
  }
  return Buffer.from(dataUrl.slice(prefix.length), 'base64');
}

export function computeBufferSha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function hasJpegApp1Marker(buffer: Buffer): boolean {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error('Not a valid JPEG buffer');
  }
  let offset = 2;
  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1] ?? 0;
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (marker === 0xe1) {
      return true;
    }
    if (offset + 3 >= buffer.length) {
      break;
    }
    const segLen = buffer.readUInt16BE(offset + 2);
    if (segLen < 2) {
      break;
    }
    offset += 2 + segLen;
  }
  return false;
}
