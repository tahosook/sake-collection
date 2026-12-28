import { describe, expect, it } from 'vitest';
import {
  parsePairingResponseBlocks,
  parsePairingResponseInlines,
} from '../src/domain/pairingResponseFormat';

describe('pairingResponseFormat（安全な構造化整形）', () => {
  it('空入力では空配列を返すこと', () => {
    expect(parsePairingResponseBlocks('')).toEqual([]);
    expect(parsePairingResponseBlocks('   \n\r\n  ')).toEqual([]);
    expect(parsePairingResponseInlines('')).toEqual([]);
  });

  it('見出し・番号付きリスト・箇条書き・段落・太字を構造化すること', () => {
    const raw = [
      '## おすすめの5本',
      '',
      '1. **テスト日本酒A**（開封済み）',
      '2. テストワインB（未開封）',
      '',
      '---',
      '',
      '- 冷酒でどうぞ',
      '・ 塩味が合います',
      '',
      'まずは1本目から**ゆっくり**試してください。',
      '温度変化も楽しめます。',
    ].join('\r\n');

    const blocks = parsePairingResponseBlocks(raw);
    expect(blocks).toEqual([
      { type: 'heading', level: 2, inlines: [{ type: 'text', text: 'おすすめの5本' }] },
      {
        type: 'ordered_list',
        items: [
          {
            index: 1,
            inlines: [
              { type: 'strong', text: 'テスト日本酒A' },
              { type: 'text', text: '（開封済み）' },
            ],
          },
          { index: 2, inlines: [{ type: 'text', text: 'テストワインB（未開封）' }] },
        ],
      },
      {
        type: 'bullet_list',
        items: [
          [{ type: 'text', text: '冷酒でどうぞ' }],
          [{ type: 'text', text: '塩味が合います' }],
        ],
      },
      {
        type: 'paragraph',
        inlines: [
          { type: 'text', text: 'まずは1本目から' },
          { type: 'strong', text: 'ゆっくり' },
          { type: 'text', text: '試してください。\n温度変化も楽しめます。' },
        ],
      },
    ]);
  });

  it('生 HTML タグや閉じ忘れた太字記法を解釈せずそのまま text として保持すること', () => {
    const raw = '<script>alert(1)</script> **閉じ忘れテキスト';
    expect(parsePairingResponseBlocks(raw)).toEqual([
      {
        type: 'paragraph',
        inlines: [{ type: 'text', text: '<script>alert(1)</script> **閉じ忘れテキスト' }],
      },
    ]);
  });
});
