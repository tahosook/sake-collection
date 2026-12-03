import { createNewBottle } from '../../src/domain/bottleUtils';
import { BottleRecord, PhotoRecord, PhotoSyncMeta } from '../../src/types/sake';
import { SAMPLE_PHOTOS } from '../../src/data/sampleData';
import { GasHarness } from './gasTestHarness';

export const TEST_PASSPHRASE = 'super-secret-test-passphrase-32chars';
export const VALID_HASH_1 = '5b5fb70ef1caa9e30dc86acc6ace2cc51950471127e5e8f40b86e578de09da3d';

export function makeBottleUuid(n: number): string {
  const suffix = String(n).padStart(12, '0');
  return `00000000-0000-4000-8000-${suffix}`;
}

export function makePhotoUuid(n: number): string {
  const suffix = String(n).padStart(12, '0');
  return `11111111-0000-4000-8000-${suffix}`;
}

export function makeBottle(n: number, overrides: Partial<BottleRecord<'日本酒'>> = {}): BottleRecord {
  const base = createNewBottle(
    {
      name: overrides.name ?? `テスト銘柄 ${n}`,
      category: '日本酒',
      status: overrides.status ?? 'unopened',
      photoIds: overrides.photoIds ? [...overrides.photoIds] : [],
      primaryPhotoId: overrides.primaryPhotoId ?? null,
      tastingNote: overrides.tastingNote ?? '',
      wantToBuyAgain: overrides.wantToBuyAgain ?? false,
    },
    {
      id: overrides.id ?? makeBottleUuid(n),
      nowIso: overrides.updatedAt ?? overrides.createdAt ?? '2026-11-18T10:00:00.000Z',
    }
  );
  return {
    ...base,
    ...overrides,
    createdAt: overrides.createdAt ?? base.createdAt,
    updatedAt: overrides.updatedAt ?? base.updatedAt,
    deleted: overrides.deleted ?? base.deleted,
  };
}

export function makePhotoMeta(
  n: number,
  bottleId: string,
  overrides: Partial<PhotoSyncMeta> = {}
): PhotoSyncMeta {
  return {
    id: overrides.id ?? makePhotoUuid(n),
    bottleId,
    mimeType: overrides.mimeType ?? 'image/jpeg',
    width: overrides.width ?? 400,
    height: overrides.height ?? 500,
    byteSize: overrides.byteSize ?? 144,
    contentHash: overrides.contentHash ?? VALID_HASH_1,
    driveFileId: overrides.driveFileId !== undefined ? overrides.driveFileId : null,
    createdAt: overrides.createdAt ?? '2026-11-18T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-11-18T10:00:00.000Z',
    deleted: overrides.deleted ?? false,
  };
}

export function makePhotoRecord(
  n: number,
  bottleId: string,
  overrides: Partial<PhotoRecord> = {}
): PhotoRecord {
  const meta = makePhotoMeta(n, bottleId, overrides);
  return {
    ...meta,
    dataUrl: overrides.dataUrl ?? SAMPLE_PHOTOS[0]!.dataUrl,
  };
}

export function seedBottlesOnServer(
  harness: GasHarness,
  bottles: BottleRecord[],
  photoMetas: PhotoSyncMeta[] = []
): Record<string, unknown> {
  return harness.post({
    action: 'sync_metadata',
    passphrase: TEST_PASSPHRASE,
    isInitialEmptyClient: false,
    bottles,
    photoMetas,
  });
}
