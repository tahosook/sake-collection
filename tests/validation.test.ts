import { describe, it, expect } from 'vitest';
import {
  BOTTLE_TEXT_MAX_LENGTHS,
  isValidCalendarDate,
  isValidIsoUtc,
  validateBackupData,
  validateBottleRecord,
  validatePhotoRecord,
  validatePhotoSyncMeta,
  validateSyncMetadataPhotoIntegrity,
} from '../src/domain/validation';
import { SAMPLE_BOTTLES, SAMPLE_PHOTOS } from '../src/data/sampleData';
import { BackupData, BottleRecord, PhotoSyncMeta } from '../src/types/sake';

describe('validation ドメインロジックテスト', () => {
  const validBackup: BackupData = {
    schemaVersion: 1,
    exportedAt: '2026-11-08T12:00:00.000Z',
    bottles: SAMPLE_BOTTLES,
    photos: SAMPLE_PHOTOS,
  };

  describe('isValidCalendarDate', () => {
    it('実在する日付に対して true を返すこと', () => {
      expect(isValidCalendarDate('2026-02-28')).toBe(true);
      expect(isValidCalendarDate('2026-10-25')).toBe(true);
      expect(isValidCalendarDate('2024-02-29')).toBe(true); // うるう年
    });

    it('実在しない日付（うるう年以外の2月29日、2月30日、小の月の31日、月や日の範囲外）を拒否すること', () => {
      expect(isValidCalendarDate('2026-02-29')).toBe(false); // 2026年はうるう年ではない
      expect(isValidCalendarDate('2026-02-30')).toBe(false);
      expect(isValidCalendarDate('2026-04-31')).toBe(false); // 4月は30日まで
      expect(isValidCalendarDate('2026-06-31')).toBe(false); // 6月は30日まで
      expect(isValidCalendarDate('2026-09-31')).toBe(false); // 9月は30日まで
      expect(isValidCalendarDate('2026-11-31')).toBe(false); // 11月は30日まで
      expect(isValidCalendarDate('2026-13-01')).toBe(false); // 13月
      expect(isValidCalendarDate('2026-00-10')).toBe(false); // 0月
      expect(isValidCalendarDate('2026-05-00')).toBe(false); // 0日
      expect(isValidCalendarDate('2026-05-32')).toBe(false); // 32日
      expect(isValidCalendarDate('invalid-date')).toBe(false);
      expect(isValidCalendarDate('2026/05/10')).toBe(false);
    });
  });

  describe('isValidIsoUtc', () => {
    it('実在する ISO 8601 UTC 日時を受け入れ、2月30日や範囲外時刻を拒否すること', () => {
      expect(isValidIsoUtc('2026-11-29T12:34:56.789Z')).toBe(true);
      expect(isValidIsoUtc('2024-02-29T00:00:00Z')).toBe(true);
      expect(isValidIsoUtc('2026-02-30T00:00:00.000Z')).toBe(false);
      expect(isValidIsoUtc('2026-99-99T99:99:99Z')).toBe(false);
      expect(isValidIsoUtc('2026-01-01T25:00:00Z')).toBe(false);
    });
  });

  describe('validateBackupData', () => {
    it('正常なバックアップデータオブジェクトの検証が成功すること', () => {
      const result = validateBackupData(validBackup);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.schemaVersion).toBe(1);
        expect(result.data.bottles).toHaveLength(SAMPLE_BOTTLES.length);
        expect(result.data.photos).toHaveLength(SAMPLE_PHOTOS.length);
      }
    });

    it('JSON 文字列として渡された場合もパースして検証が成功すること', () => {
      const jsonStr = JSON.stringify(validBackup);
      const result = validateBackupData(jsonStr);
      expect(result.success).toBe(true);
    });

    it('壊れた JSON 文字列を渡した場合は日本語エラーで拒否されること', () => {
      const brokenJson = '{ "schemaVersion": 1, invalid json';
      const result = validateBackupData(brokenJson);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('バックアップファイルのJSON形式が正しくありません');
      }
    });

    it('未対応の schemaVersion は拒否されること', () => {
      const invalid = { ...validBackup, schemaVersion: 2 };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('未対応のスキーマバージョンです');
      }
    });

    it('未開封ボトルに開封日・飲み切り日・手放した日が入っている場合はアトミックに拒否されること', () => {
      const corruptedBottles = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      const unopened = corruptedBottles.find((b) => b.status === 'unopened')!;
      unopened.openedDate = '2026-10-01'; // 不正

      const invalid = { ...validBackup, bottles: corruptedBottles };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('未開封ボトルの開封日・飲み切り日・手放した日はすべて null である必要があります');
      }
    });

    it('未知の種類が含まれる場合は拒否されること', () => {
      const corruptedBottles = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as Record<string, unknown>[];
      corruptedBottles[0]!['category'] = 'テキーラ'; // 未知の種類

      const invalid = { ...validBackup, bottles: corruptedBottles };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('未知の種類です');
      }
    });

    it('購入価格と相場目安が構造上完全に分離されていることを検証すること', () => {
      const corruptedBottles = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as Record<string, unknown>[];
      // purchaseInfo に不正な価格型
      (corruptedBottles[0]!['purchaseInfo'] as Record<string, unknown>)['purchasePriceYen'] = -500;

      const invalid = { ...validBackup, bottles: corruptedBottles };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('購入価格 (purchasePriceYen) は 0 以上の数値または null である必要があります');
      }
    });

    it('写真の親ボトルがバックアップ内に存在しない場合は拒否されること', () => {
      const corruptedPhotos = JSON.parse(JSON.stringify(SAMPLE_PHOTOS)) as Record<string, unknown>[];
      corruptedPhotos[0]!['bottleId'] = '00000000-9999-4000-8000-000000000000'; // 存在しない親

      const invalid = { ...validBackup, photos: corruptedPhotos };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('親ボトル');
      }
    });

    it('ボトルの photoIds に別ボトルに紐づく写真が含まれている場合は拒否されること（双方向照合）', () => {
      const corruptedBottles = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      // 写真3 (00000000-0001-4000-8000-000000000002 に紐づく) を ボトル1 (00000000-0001-4000-8000-000000000001) の photoIds に追加
      const photo3Id = SAMPLE_PHOTOS[2]!.id;
      corruptedBottles[0]!.photoIds.push(photo3Id);

      const invalid = { ...validBackup, bottles: corruptedBottles };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('持ち主（bottleId:');
      }
    });

    it('ボトルの photoId に対応する写真レコードが存在しない場合は拒否されること', () => {
      const corruptedBottles = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      corruptedBottles[0]!.photoIds.push('11111111-9999-4000-8000-000000000000');

      const invalid = { ...validBackup, bottles: corruptedBottles };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('対応する写真レコードが存在しません');
      }
    });

    it('実在しない日付（2026-02-30 や 2026-13-01）が含まれる場合は拒否されること', () => {
      // 1. 開封日に 2026-02-30 (実在しない)
      const c1 = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      const openedBottle = c1.find((b) => b.status === 'opened')!;
      openedBottle.openedDate = '2026-02-30';
      const res1 = validateBackupData({ ...validBackup, bottles: c1 });
      expect(res1.success).toBe(false);
      if (!res1.success) {
        expect(res1.error).toContain('openedDate は実在する有効な日付');
      }

      // 2. 飲み切り日に 2026-13-01 (13月)
      const c2 = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      const finishedBottle = c2.find((b) => b.status === 'finished')!;
      finishedBottle.finishedDate = '2026-13-01';
      const res2 = validateBackupData({ ...validBackup, bottles: c2 });
      expect(res2.success).toBe(false);
      if (!res2.success) {
        expect(res2.error).toContain('finishedDate は実在する有効な日付');
      }

      // 3. 手放した日に 2026-04-31 (4月31日)
      const c3 = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      const disposedBottle = c3.find((b) => b.status === 'disposed')!;
      disposedBottle.disposedDate = '2026-04-31';
      const res3 = validateBackupData({ ...validBackup, bottles: c3 });
      expect(res3.success).toBe(false);
      if (!res3.success) {
        expect(res3.error).toContain('disposedDate は実在する有効な日付');
      }

      // 4. 購入日に 2026-02-29 (平年の2月29日)
      const c4 = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      c4[0]!.purchaseInfo.purchaseDate = '2026-02-29';
      const res4 = validateBackupData({ ...validBackup, bottles: c4 });
      expect(res4.success).toBe(false);
      if (!res4.success) {
        expect(res4.error).toContain('購入日 (purchaseDate) は実在する有効な日付');
      }

      // 5. 相場目安取得日に 2026-00-10 (0月)
      const c5 = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      c5[0]!.referencePrice = {
        estimatedPriceYen: 3000,
        fetchedDate: '2026-00-10',
      };
      const res5 = validateBackupData({ ...validBackup, bottles: c5 });
      expect(res5.success).toBe(false);
      if (!res5.success) {
        expect(res5.error).toContain('相場目安取得日 (fetchedDate) は実在する有効な日付');
      }
    });

    it('1件でも不正があれば部分取り込みを行わず全体が拒否されること (アトミック性)', () => {
      const corruptedBottles = JSON.parse(JSON.stringify(SAMPLE_BOTTLES)) as BottleRecord[];
      corruptedBottles[SAMPLE_BOTTLES.length - 1]!.name = ''; // 最後の1件の名前を空に

      const invalid = { ...validBackup, bottles: corruptedBottles };
      const result = validateBackupData(invalid);

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain('名前は空にできません');
      }
    });
  });

  describe('validateBottleRecord', () => {
    it('正常なボトルレコードを検証通過すること', () => {
      const res = validateBottleRecord(SAMPLE_BOTTLES[0]);
      expect(res.success).toBe(true);
    });

    it('UUID 以外の ID は拒否されること', () => {
      const corrupted = { ...SAMPLE_BOTTLES[0], id: 'not-a-uuid' };
      const res = validateBottleRecord(corrupted);
      expect(res.success).toBe(false);
    });

    it('description が null の場合は検証通過すること', () => {
      const b = { ...SAMPLE_BOTTLES[0], description: null };
      const res = validateBottleRecord(b);
      expect(res.success).toBe(true);
    });

    it('新設2種（スパークリングワイン・梅酒・果実酒）と既存泡ワインデータが検証通過し、許可外属性キーは拒否されること', () => {
      const sparkling = SAMPLE_BOTTLES.find((b) => b.category === 'スパークリングワイン')!;
      const umeshu = SAMPLE_BOTTLES.find((b) => b.category === '梅酒・果実酒')!;
      expect(validateBottleRecord(sparkling).success).toBe(true);
      expect(validateBottleRecord(umeshu).success).toBe(true);

      // 旧10種時代の泡ワイン（wineType: '泡'）も後方互換で通過すること
      const legacyBubbleWine = {
        ...SAMPLE_BOTTLES.find((b) => b.category === 'ワイン')!,
        categoryAttributes: {
          grapeVarieties: 'シャルドネ',
          region: 'シャンパーニュ',
          wineType: '泡',
          vintageYear: 2018,
        },
      };
      expect(validateBottleRecord(legacyBubbleWine).success).toBe(true);

      // スパークリングワインに wineType を入れると拒否されること
      const badSparkling = {
        ...sparkling,
        categoryAttributes: { wineType: '泡' },
      };
      const badSparklingRes = validateBottleRecord(badSparkling);
      expect(badSparklingRes.success).toBe(false);
      if (!badSparklingRes.success) {
        expect(badSparklingRes.error).toContain("許可されていない属性キー 'wineType'");
      }

      // 梅酒・果実酒に brewery を入れると拒否されること
      const badUmeshu = {
        ...umeshu,
        categoryAttributes: { brewery: '誤ったキー' },
      };
      const badUmeshuRes = validateBottleRecord(badUmeshu);
      expect(badUmeshuRes.success).toBe(false);
      if (!badUmeshuRes.success) {
        expect(badUmeshuRes.error).toContain("許可されていない属性キー 'brewery'");
      }

      // プロトタイプ由来のキー（constructor / toString / __proto__）が拒否されること
      for (const protoKey of ['constructor', 'toString', '__proto__']) {
        const rawWithProto = JSON.parse(
          JSON.stringify({ ...SAMPLE_BOTTLES[0] })
        ) as Record<string, unknown>;
        rawWithProto['categoryAttributes'] = JSON.parse(`{"${protoKey}":"evil"}`);
        const protoRes = validateBottleRecord(rawWithProto);
        expect(protoRes.success).toBe(false);
        if (!protoRes.success) {
          expect(protoRes.error).toContain(`許可されていない属性キー '${protoKey}'`);
        }
      }
    });

    it('description の 4部構成フィールドが文字列でない場合は拒否されること', () => {
      const b1 = { ...SAMPLE_BOTTLES[0], description: 'not-an-object' };
      expect(validateBottleRecord(b1).success).toBe(false);

      const b2 = {
        ...SAMPLE_BOTTLES[0],
        description: {
          summary: '要約',
          tasteProfile: 123, // 不正
          background: '背景',
          servingSuggestion: '飲み方',
        },
      };
      const res2 = validateBottleRecord(b2);
      expect(res2.success).toBe(false);
      if (!res2.success) {
        expect(res2.error).toContain('解説 (description) の 4部構成フィールド');
      }
    });

    it('sources が配列でない、または url が不正な場合は拒否されること', () => {
      const b1 = { ...SAMPLE_BOTTLES[0], sources: 'not-an-array' };
      expect(validateBottleRecord(b1).success).toBe(false);

      // 不正なスキーム (ftp, httpx)
      const bFtp = {
        ...SAMPLE_BOTTLES[0],
        sources: [{ title: 'テスト', url: 'ftp://invalid-url.com' }],
      };
      const resFtp = validateBottleRecord(bFtp);
      expect(resFtp.success).toBe(false);
      if (!resFtp.success) {
        expect(resFtp.error).toContain('出典URL');
      }

      const bHttpx = {
        ...SAMPLE_BOTTLES[0],
        sources: [{ title: 'テスト', url: 'httpx://invalid' }],
      };
      expect(validateBottleRecord(bHttpx).success).toBe(false);

      // 単体文字列やホストなし URL
      const bHttpOnly = {
        ...SAMPLE_BOTTLES[0],
        sources: [{ title: 'テスト', url: 'http' }],
      };
      expect(validateBottleRecord(bHttpOnly).success).toBe(false);

      const bNoHost = {
        ...SAMPLE_BOTTLES[0],
        sources: [{ title: 'テスト', url: 'http://' }],
      };
      expect(validateBottleRecord(bNoHost).success).toBe(false);

      // title が不正型
      const b3 = {
        ...SAMPLE_BOTTLES[0],
        sources: [{ title: 123, url: 'https://example.com' }],
      };
      expect(validateBottleRecord(b3).success).toBe(false);

      // 正常な http および https URL は通過すること
      const bValid = {
        ...SAMPLE_BOTTLES[0],
        sources: [
          { title: 'HTTP', url: 'http://example.com' },
          { title: 'HTTPS', url: 'https://example.com/item/1' },
        ],
      };
      expect(validateBottleRecord(bValid).success).toBe(true);
    });

    it('referencePrice の estimationBasis（market / inferred / 省略）・note・整合性制約を正しく検証すること', () => {
      // 1. market / inferred / 省略 / null がすべて通過すること
      const bMarket = {
        ...SAMPLE_BOTTLES[0],
        referencePrice: {
          estimatedPriceYen: 4000,
          fetchedDate: '2026-11-29',
          estimationBasis: 'market' as const,
          note: '720ml 国内酒販店の税込実売目安',
        },
      };
      expect(validateBottleRecord(bMarket).success).toBe(true);

      const bInferred = {
        ...SAMPLE_BOTTLES[0],
        referencePrice: {
          estimatedPriceYen: 5800,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred' as const,
          note: '750ml メーカー希望小売価格（税込定価）から推測',
        },
      };
      expect(validateBottleRecord(bInferred).success).toBe(true);

      const bLegacy = {
        ...SAMPLE_BOTTLES[0],
        referencePrice: {
          estimatedPriceYen: 5000,
          fetchedDate: '2026-11-29',
        },
      };
      expect(validateBottleRecord(bLegacy).success).toBe(true);

      const bNull = {
        ...SAMPLE_BOTTLES[0],
        referencePrice: null,
      };
      expect(validateBottleRecord(bNull).success).toBe(true);

      // 2. 未知の estimationBasis や非文字列は拒否されること
      for (const badBasis of ['unknown', 123, true]) {
        const resBadBasis = validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          referencePrice: {
            estimatedPriceYen: 3000,
            fetchedDate: '2026-11-29',
            estimationBasis: badBasis,
          },
        });
        expect(resBadBasis.success).toBe(false);
        if (!resBadBasis.success) {
          expect(resBadBasis.error).toContain('根拠区分 (estimationBasis) が不正');
        }
      }

      // 3. estimatedPriceYen === null のときに estimationBasis を持つ矛盾レコードは拒否されること
      const resNullWithBasis = validateBottleRecord({
        ...SAMPLE_BOTTLES[0],
        referencePrice: {
          estimatedPriceYen: null,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
        },
      });
      expect(resNullWithBasis.success).toBe(false);
      if (!resNullWithBasis.success) {
        expect(resNullWithBasis.error).toContain('相場目安推定値が null の場合');
        expect(resNullWithBasis.error).toContain('estimationBasis');
      }

      // 4. note が文字列以外の型の場合は拒否されること
      const resBadNote = validateBottleRecord({
        ...SAMPLE_BOTTLES[0],
        referencePrice: {
          estimatedPriceYen: 3000,
          fetchedDate: '2026-11-29',
          note: 12345,
        },
      });
      expect(resBadNote.success).toBe(false);
      if (!resBadNote.success) {
        expect(resBadNote.error).toContain('相場目安の補足 (note) は文字列');
      }

      // 5. estimatedPriceYen が NaN / Infinity の場合は拒否されること
      for (const badYen of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const resBadYen = validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          referencePrice: {
            estimatedPriceYen: badYen,
            fetchedDate: '2026-11-29',
          },
        });
        expect(resBadYen.success).toBe(false);
      }

      // 6. purchaseInfo との分離が維持されること（referencePrice 変更が purchaseInfo 検証と独立）
      const resSeparated = validateBottleRecord({
        ...SAMPLE_BOTTLES[0],
        purchaseInfo: {
          purchaseDate: '2026-11-01',
          purchasePlace: '酒屋',
          purchasePriceYen: 3500,
        },
        referencePrice: {
          estimatedPriceYen: 4800,
          fetchedDate: '2026-11-29',
          estimationBasis: 'inferred',
          note: '同格類似銘柄相場から推測',
        },
      });
      expect(resSeparated.success).toBe(true);
      if (resSeparated.success) {
        expect(resSeparated.data.purchaseInfo.purchasePriceYen).toBe(3500);
        expect(resSeparated.data.referencePrice?.estimatedPriceYen).toBe(4800);
        expect(resSeparated.data.referencePrice?.estimationBasis).toBe('inferred');
      }
    });

    it('NaN/Infinity・配列偽装・属性値型不正・userEditedFields要素不正・実在しないISO日時を拒否すること', () => {
      expect(validateBottleRecord({ ...SAMPLE_BOTTLES[0], abv: Number.NaN }).success).toBe(false);
      expect(validateBottleRecord({ ...SAMPLE_BOTTLES[0], volumeMl: Number.POSITIVE_INFINITY }).success).toBe(false);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          purchaseInfo: { ...SAMPLE_BOTTLES[0]!.purchaseInfo, purchasePriceYen: Number.NaN },
        }).success
      ).toBe(false);
      expect(validateBottleRecord({ ...SAMPLE_BOTTLES[0], categoryAttributes: [] }).success).toBe(false);
      expect(validateBottleRecord({ ...SAMPLE_BOTTLES[0], purchaseInfo: [] }).success).toBe(false);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          categoryAttributes: { brewery: 123 },
        }).success
      ).toBe(false);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          categoryAttributes: { brewery: ['朝日酒造'] },
        }).success
      ).toBe(false);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          categoryAttributes: { brewery: { name: '朝日酒造' } },
        }).success
      ).toBe(false);

      const wine = SAMPLE_BOTTLES.find((b) => b.category === 'ワイン')!;
      expect(
        validateBottleRecord({
          ...wine,
          categoryAttributes: { grapeVarieties: null },
        }).success
      ).toBe(true);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          categoryAttributes: { brewery: null },
        }).success
      ).toBe(true);
      expect(
        validateBottleRecord({
          ...wine,
          categoryAttributes: { grapeVarieties: ['ピノ・ノワール'] },
        }).success
      ).toBe(false);
      expect(
        validateBottleRecord({
          ...wine,
          categoryAttributes: { vintageYear: '2020' },
        }).success
      ).toBe(false);
      expect(
        validateBottleRecord({
          ...wine,
          categoryAttributes: { vintageYear: 2020.5 },
        }).success
      ).toBe(false);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          userEditedFields: [123],
        }).success
      ).toBe(false);
      expect(
        validateBottleRecord({
          ...SAMPLE_BOTTLES[0],
          createdAt: '2026-02-30T00:00:00.000Z',
        }).success
      ).toBe(false);
    });

    it('自由記述フィールドが採用上限以内であれば従来どおり通過すること', () => {
      const base = SAMPLE_BOTTLES.find((b) => b.category === '日本酒')!;
      const maxUrl = `https://example.com/${'a'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText - 'https://example.com/'.length)}`;
      const atMaxBottle: BottleRecord = {
        ...base,
        name: '名'.repeat(BOTTLE_TEXT_MAX_LENGTHS.name),
        categoryAttributes: { brewery: '蔵'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText) },
        purchaseInfo: {
          ...base.purchaseInfo,
          purchasePlace: '店'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText),
        },
        referencePrice: {
          estimatedPriceYen: 3000,
          fetchedDate: '2026-12-01',
          note: '補'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText),
        },
        tastingNote: '味'.repeat(BOTTLE_TEXT_MAX_LENGTHS.tastingNote),
        userEditedFields: ['k'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText)],
        description: {
          summary: '要'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection),
          tasteProfile: '香'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection),
          background: '背'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection),
          servingSuggestion: '飲'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection),
        },
        sources: [
          {
            url: maxUrl,
            title: '題'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText),
          },
        ],
      };

      expect(validateBottleRecord(atMaxBottle).success).toBe(true);
    });

    it.each([
      {
        label: '名前が上限超過',
        mutate: (b: BottleRecord) => ({ ...b, name: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.name + 1) }),
      },
      {
        label: '種類別文字列属性が上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          categoryAttributes: { brewery: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText + 1) },
        }),
      },
      {
        label: '購入場所が上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          purchaseInfo: {
            ...b.purchaseInfo,
            purchasePlace: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText + 1),
          },
        }),
      },
      {
        label: '相場目安メモが上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          referencePrice: {
            estimatedPriceYen: 3000,
            fetchedDate: '2026-12-01',
            note: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText + 1),
          },
        }),
      },
      {
        label: '感想メモが上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          tastingNote: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.tastingNote + 1),
        }),
      },
      {
        label: 'userEditedFields 要素が上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          userEditedFields: ['a'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText + 1)],
        }),
      },
      {
        label: '解説 summary が上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          description: {
            ...(b.description ?? { summary: '', tasteProfile: '', background: '', servingSuggestion: '' }),
            summary: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection + 1),
          },
        }),
      },
      {
        label: '解説 background が上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          description: {
            ...(b.description ?? { summary: '', tasteProfile: '', background: '', servingSuggestion: '' }),
            background: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.descriptionSection + 1),
          },
        }),
      },
      {
        label: '出典 URL が上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          sources: [
            {
              url: `https://example.com/${'a'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText)}`,
            },
          ],
        }),
      },
      {
        label: '出典タイトルが上限超過',
        mutate: (b: BottleRecord) => ({
          ...b,
          sources: [
            {
              url: 'https://example.com/sake',
              title: 'あ'.repeat(BOTTLE_TEXT_MAX_LENGTHS.generalText + 1),
            },
          ],
        }),
      },
    ])('自由記述フィールドの上限超過（$label）を拒否すること', ({ mutate }) => {
      const base = SAMPLE_BOTTLES.find((b) => b.category === '日本酒')!;
      expect(validateBottleRecord(mutate(base)).success).toBe(false);
    });
  });

  describe('validatePhotoRecord', () => {
    it('正常な写真レコードを検証通過すること', () => {
      const res = validatePhotoRecord(SAMPLE_PHOTOS[0]);
      expect(res.success).toBe(true);
    });

    it('contentHash が 64桁 hex でない場合は拒否されること', () => {
      const corrupted = { ...SAMPLE_PHOTOS[0], contentHash: 'short-hash' };
      const res = validatePhotoRecord(corrupted);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error).toContain('contentHash は64桁の16進数文字列 (SHA-256) である必要があります');
      }
    });

    it('width / height / byteSize が正の整数でない場合は拒否されること', () => {
      const p1 = { ...SAMPLE_PHOTOS[0], width: 0 };
      expect(validatePhotoRecord(p1).success).toBe(false);

      const p2 = { ...SAMPLE_PHOTOS[0], height: -10 };
      expect(validatePhotoRecord(p2).success).toBe(false);

      const p3 = { ...SAMPLE_PHOTOS[0], byteSize: 12.5 }; // 小数
      expect(validatePhotoRecord(p3).success).toBe(false);

      const p4 = { ...SAMPLE_PHOTOS[0], byteSize: '100' };
      expect(validatePhotoRecord(p4).success).toBe(false);
    });

    it('driveFileId が非空文字列または null の場合は通過し、空文字や不正な型は拒否されること', () => {
      const pValidNull = { ...SAMPLE_PHOTOS[0], driveFileId: null };
      expect(validatePhotoRecord(pValidNull).success).toBe(true);

      const pValidStr = { ...SAMPLE_PHOTOS[0], driveFileId: 'drive-file-id-123' };
      expect(validatePhotoRecord(pValidStr).success).toBe(true);

      const pEmptyStr = { ...SAMPLE_PHOTOS[0], driveFileId: '' };
      expect(validatePhotoRecord(pEmptyStr).success).toBe(false);

      const pWhitespace = { ...SAMPLE_PHOTOS[0], driveFileId: '   ' };
      expect(validatePhotoRecord(pWhitespace).success).toBe(false);

      const pNumber = { ...SAMPLE_PHOTOS[0], driveFileId: 12345 };
      expect(validatePhotoRecord(pNumber).success).toBe(false);
    });
  });

  describe('validatePhotoSyncMeta', () => {
    const createMeta = (overrides: Partial<PhotoSyncMeta> = {}): PhotoSyncMeta => {
      const base = SAMPLE_PHOTOS[0]!;
      return {
        id: base.id,
        bottleId: base.bottleId,
        mimeType: base.mimeType,
        width: base.width,
        height: base.height,
        byteSize: base.byteSize,
        contentHash: base.contentHash,
        driveFileId: null,
        createdAt: base.createdAt,
        updatedAt: base.updatedAt,
        deleted: false,
        ...overrides,
      };
    };

    it('正常な PhotoSyncMeta（driveFileId: null / 文字列）を通過し、入力に dataUrl があっても返却値に含めないこと', () => {
      const resNull = validatePhotoSyncMeta({
        ...createMeta({ driveFileId: null }),
        dataUrl: SAMPLE_PHOTOS[0]!.dataUrl,
      });
      expect(resNull.success).toBe(true);
      if (resNull.success) {
        expect('dataUrl' in resNull.data).toBe(false);
        expect(resNull.data.driveFileId).toBeNull();
      }

      const resWebp = validatePhotoSyncMeta(
        createMeta({ mimeType: 'image/webp', driveFileId: 'drive-id-1' })
      );
      expect(resWebp.success).toBe(true);
    });

    it.each([
      { label: 'null', input: null },
      { label: '不正 id', input: createMeta({ id: 'invalid-uuid' }) },
      { label: '不正 bottleId', input: createMeta({ bottleId: 'invalid-uuid' }) },
      { label: '不正 mimeType', input: { ...createMeta(), mimeType: 'image/png' } },
      { label: '不正 contentHash', input: createMeta({ contentHash: 'abc123' }) },
      { label: 'width が 0', input: createMeta({ width: 0 }) },
      { label: 'height が小数', input: createMeta({ height: 100.5 }) },
      { label: 'byteSize が負数', input: createMeta({ byteSize: -1 }) },
      { label: 'driveFileId が空文字', input: createMeta({ driveFileId: '' }) },
      { label: 'driveFileId が空白のみ', input: createMeta({ driveFileId: '   ' }) },
      { label: 'driveFileId が undefined', input: { ...createMeta(), driveFileId: undefined } },
      { label: '不正 createdAt', input: createMeta({ createdAt: '2026-02-30T00:00:00.000Z' }) },
      { label: '不正 updatedAt', input: createMeta({ updatedAt: 'invalid-date' }) },
      { label: 'deleted が非真偽値', input: { ...createMeta(), deleted: 'false' } },
    ])('不正な入力（$label）を拒否すること', ({ input }) => {
      expect(validatePhotoSyncMeta(input).success).toBe(false);
    });
  });

  describe('validateSyncMetadataPhotoIntegrity', () => {
    const b1Id = '00000000-0000-4000-8000-000000000101';
    const b2Id = '00000000-0000-4000-8000-000000000102';
    const p1Id = '11111111-0000-4000-8000-000000000101';
    const p2Id = '11111111-0000-4000-8000-000000000102';
    const p3Id = '11111111-0000-4000-8000-000000000103';

    const makeBottle = (overrides: Partial<BottleRecord> = {}): BottleRecord => ({
      ...(SAMPLE_BOTTLES[0]! as BottleRecord),
      id: b1Id,
      photoIds: [],
      primaryPhotoId: null,
      deleted: false,
      ...overrides,
    } as BottleRecord);

    const makeMeta = (overrides: Partial<PhotoSyncMeta> = {}): PhotoSyncMeta => ({
      id: p1Id,
      bottleId: b1Id,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
      byteSize: 1024,
      contentHash: 'a'.repeat(64),
      driveFileId: 'drive-101',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      deleted: false,
      ...overrides,
    });

    it('正常な相互参照・未アップロード(driveFileId: null)・削除済みトームストーン・旧削除済みボトル互換を通過すること', () => {
      const activeBottle = makeBottle({
        id: b1Id,
        photoIds: [p1Id],
        primaryPhotoId: p1Id,
      });
      const legacyDeletedBottle = makeBottle({
        id: b2Id,
        deleted: true,
        photoIds: [p2Id],
        primaryPhotoId: p2Id,
      });

      const activePendingMeta = makeMeta({ id: p1Id, bottleId: b1Id, driveFileId: null, deleted: false });
      const deletedTombstoneMeta = makeMeta({ id: p2Id, bottleId: b2Id, deleted: true });
      const orphanTombstoneMeta = makeMeta({
        id: p3Id,
        bottleId: '00000000-0000-4000-8000-000000000999',
        deleted: true,
      });

      expect(
        validateSyncMetadataPhotoIntegrity(
          [activeBottle, legacyDeletedBottle],
          [activePendingMeta, deletedTombstoneMeta, orphanTombstoneMeta]
        ).success
      ).toBe(true);

      // 旧削除済みボトルが photoMetas 未収載の photoId を持っていても正規化を阻害しないこと
      expect(validateSyncMetadataPhotoIntegrity([legacyDeletedBottle], []).success).toBe(true);
    });

    it('重複 ID（bottle.id / photoMeta.id / bottle.photoIds 内重複）を拒否すること', () => {
      const b1 = makeBottle({ id: b1Id, photoIds: [p1Id], primaryPhotoId: p1Id });
      const m1 = makeMeta({ id: p1Id, bottleId: b1Id });

      expect(validateSyncMetadataPhotoIntegrity([b1, b1], [m1]).success).toBe(false);
      expect(validateSyncMetadataPhotoIntegrity([b1], [m1, m1]).success).toBe(false);
      expect(
        validateSyncMetadataPhotoIntegrity(
          [makeBottle({ id: b1Id, photoIds: [p1Id, p1Id], primaryPhotoId: p1Id })],
          [m1]
        ).success
      ).toBe(false);
    });

    it.each([
      {
        label: '孤立した有効写真メタ（親ボトル不在）',
        bottles: [] as BottleRecord[],
        metas: [makeMeta({ id: p1Id, bottleId: b1Id, deleted: false })],
      },
      {
        label: '削除済みボトルに紐付く有効写真メタ',
        bottles: [makeBottle({ id: b1Id, deleted: true, photoIds: [], primaryPhotoId: null })],
        metas: [makeMeta({ id: p1Id, bottleId: b1Id, deleted: false })],
      },
      {
        label: '親ボトルの photoIds に未収載の有効写真メタ',
        bottles: [makeBottle({ id: b1Id, deleted: false, photoIds: [], primaryPhotoId: null })],
        metas: [makeMeta({ id: p1Id, bottleId: b1Id, deleted: false })],
      },
      {
        label: '有効ボトルの photoIds に対応する写真メタ欠損',
        bottles: [makeBottle({ id: b1Id, deleted: false, photoIds: [p1Id], primaryPhotoId: p1Id })],
        metas: [] as PhotoSyncMeta[],
      },
      {
        label: '有効ボトルが削除済み写真メタを参照',
        bottles: [makeBottle({ id: b1Id, deleted: false, photoIds: [p1Id], primaryPhotoId: p1Id })],
        metas: [makeMeta({ id: p1Id, bottleId: b1Id, deleted: true })],
      },
      {
        label: '有効ボトルの photoIds 参照先の bottleId 不一致',
        bottles: [
          makeBottle({ id: b1Id, deleted: false, photoIds: [p1Id], primaryPhotoId: p1Id }),
          makeBottle({ id: b2Id, deleted: false, photoIds: [p1Id], primaryPhotoId: p1Id }),
        ],
        metas: [makeMeta({ id: p1Id, bottleId: b1Id, deleted: false })],
      },
      {
        label: '旧削除済みボトルの photoIds 参照先の bottleId 不一致',
        bottles: [
          makeBottle({ id: b1Id, deleted: false, photoIds: [], primaryPhotoId: null }),
          makeBottle({ id: b2Id, deleted: true, photoIds: [p1Id], primaryPhotoId: p1Id }),
        ],
        metas: [makeMeta({ id: p1Id, bottleId: b1Id, deleted: true })],
      },
    ])('相互参照不整合（$label）を拒否すること', ({ bottles, metas }) => {
      expect(validateSyncMetadataPhotoIntegrity(bottles, metas).success).toBe(false);
    });
  });
});
