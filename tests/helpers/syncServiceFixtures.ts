import { beforeEach, afterEach, vi } from 'vitest';
import { closeDb, clearDatabase } from '../../src/storage/db';
import { createNewBottle } from '../../src/domain/bottleUtils';
import { BottleRecord, PhotoRecord, SyncConnectionConfig } from '../../src/types/sake';
import { SAMPLE_PHOTOS } from '../../src/data/sampleData';

export const dummyConfig: SyncConnectionConfig = {
  gasUrl: 'https://mock-gas.local/sync',
  passphrase: 'test-secret-passphrase-123',
  source: 'manual',
  updatedAt: '2026-11-10T10:00:00.000Z',
};

export function createTestBottle(overrides: Partial<BottleRecord<'日本酒'>> = {}): BottleRecord {
  const base = createNewBottle(
    {
      name: overrides.name ?? 'テスト酒',
      category: '日本酒',
      status: overrides.status ?? 'unopened',
      photoIds: overrides.photoIds ? [...overrides.photoIds] : [],
      primaryPhotoId: overrides.primaryPhotoId ?? null,
      tastingNote: overrides.tastingNote ?? '',
      wantToBuyAgain: overrides.wantToBuyAgain ?? false,
    },
    {
      id: overrides.id ?? '00000000-0000-4000-8000-000000000001',
      nowIso: overrides.updatedAt ?? overrides.createdAt ?? '2026-11-10T10:00:00.000Z',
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

export function createTestPhotoRecord(overrides: Partial<PhotoRecord> = {}): PhotoRecord {
  return {
    id: overrides.id ?? '11111111-0000-4000-8000-000000000001',
    bottleId: overrides.bottleId ?? '00000000-0000-4000-8000-000000000001',
    mimeType: overrides.mimeType ?? 'image/jpeg',
    dataUrl: overrides.dataUrl ?? SAMPLE_PHOTOS[0]!.dataUrl,
    width: overrides.width ?? 400,
    height: overrides.height ?? 500,
    byteSize: overrides.byteSize ?? 1024,
    contentHash: overrides.contentHash ?? '5b5fb70ef1caa9e30dc86acc6ace2cc51950471127e5e8f40b86e578de09da3d',
    driveFileId: overrides.driveFileId ?? null,
    createdAt: overrides.createdAt ?? '2026-11-10T10:00:00.000Z',
    updatedAt: overrides.updatedAt ?? '2026-11-10T10:00:00.000Z',
    deleted: overrides.deleted ?? false,
  };
}

export function setupSyncServiceTestHooks(): void {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    closeDb();
    await clearDatabase();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    closeDb();
    await clearDatabase();
    globalThis.fetch = originalFetch;
  });
}
