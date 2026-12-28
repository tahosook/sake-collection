/**
 * Gemini の食事ペアリング相談応答テキストを安全な構造化ブロック配列へ変換する純粋関数
 *
 * 設計方針:
 * - dangerouslySetInnerHTML を使わず、React の通常テキストノードで描画するための AST を返す。
 * - 生 HTML タグは一切解釈せず、そのまま text トークンとして保持する。
 * - 過度な正規表現ネストを避け、単一パスで軽量にパースする。
 */

export type PairingResponseInline =
  | { type: 'text'; text: string }
  | { type: 'strong'; text: string };

export type PairingResponseBlock =
  | { type: 'heading'; level: 1 | 2 | 3; inlines: PairingResponseInline[] }
  | { type: 'bullet_list'; items: PairingResponseInline[][] }
  | { type: 'ordered_list'; items: Array<{ index: number; inlines: PairingResponseInline[] }> }
  | { type: 'paragraph'; inlines: PairingResponseInline[] };

/**
 * 単一行内の太字（**...**）のみを安全にインライントークンへ分割する
 */
export function parsePairingResponseInlines(line: string): PairingResponseInline[] {
  if (line.length === 0) {
    return [];
  }

  const tokens: PairingResponseInline[] = [];
  let cursor = 0;

  while (cursor < line.length) {
    const startIdx = line.indexOf('**', cursor);
    if (startIdx === -1) {
      tokens.push({ type: 'text', text: line.slice(cursor) });
      break;
    }

    const endIdx = line.indexOf('**', startIdx + 2);
    if (endIdx === -1) {
      tokens.push({ type: 'text', text: line.slice(cursor) });
      break;
    }

    if (startIdx > cursor) {
      tokens.push({ type: 'text', text: line.slice(cursor, startIdx) });
    }

    const boldText = line.slice(startIdx + 2, endIdx);
    if (boldText.length > 0) {
      tokens.push({ type: 'strong', text: boldText });
    } else {
      tokens.push({ type: 'text', text: '****' });
    }

    cursor = endIdx + 2;
  }

  return tokens;
}

const HEADING_REGEX = /^(#{1,6})\s+(.*)$/;
const BULLET_LIST_REGEX = /^[-*・]\s+(.*)$/;
const ORDERED_LIST_REGEX = /^(\d{1,3})[.)]\s+(.*)$/;
const HORIZONTAL_RULE_REGEX = /^(?:---+|\*\*\*+|___+)$/;

/**
 * 応答テキスト全体を見出し・箇条書き・番号付きリスト・段落の構造化ブロックへ変換する
 */
export function parsePairingResponseBlocks(rawText: string): PairingResponseBlock[] {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  if (normalized.trim().length === 0) {
    return [];
  }

  const lines = normalized.split('\n');
  const blocks: PairingResponseBlock[] = [];

  let paragraphLines: string[] = [];
  let bulletItems: PairingResponseInline[][] = [];
  let orderedItems: Array<{ index: number; inlines: PairingResponseInline[] }> = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const text = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (text.length > 0) {
      blocks.push({ type: 'paragraph', inlines: parsePairingResponseInlines(text) });
    }
  };

  const flushBulletList = () => {
    if (bulletItems.length === 0) return;
    blocks.push({ type: 'bullet_list', items: bulletItems });
    bulletItems = [];
  };

  const flushOrderedList = () => {
    if (orderedItems.length === 0) return;
    blocks.push({ type: 'ordered_list', items: orderedItems });
    orderedItems = [];
  };

  const flushAll = () => {
    flushParagraph();
    flushBulletList();
    flushOrderedList();
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (trimmed.length === 0 || HORIZONTAL_RULE_REGEX.test(trimmed)) {
      flushAll();
      continue;
    }

    const headingMatch = HEADING_REGEX.exec(trimmed);
    if (headingMatch && headingMatch[1] !== undefined && headingMatch[2] !== undefined) {
      flushAll();
      const rawLevel = headingMatch[1].length;
      const level: 1 | 2 | 3 = rawLevel <= 1 ? 1 : rawLevel === 2 ? 2 : 3;
      const content = headingMatch[2].trim();
      if (content.length > 0) {
        blocks.push({ type: 'heading', level, inlines: parsePairingResponseInlines(content) });
      }
      continue;
    }

    const bulletMatch = BULLET_LIST_REGEX.exec(trimmed);
    if (bulletMatch && bulletMatch[1] !== undefined) {
      flushParagraph();
      flushOrderedList();
      const content = bulletMatch[1].trim();
      if (content.length > 0) {
        bulletItems.push(parsePairingResponseInlines(content));
      }
      continue;
    }

    const orderedMatch = ORDERED_LIST_REGEX.exec(trimmed);
    if (orderedMatch && orderedMatch[1] !== undefined && orderedMatch[2] !== undefined) {
      flushParagraph();
      flushBulletList();
      const index = Number.parseInt(orderedMatch[1], 10);
      const content = orderedMatch[2].trim();
      if (content.length > 0 && Number.isFinite(index)) {
        orderedItems.push({ index, inlines: parsePairingResponseInlines(content) });
      }
      continue;
    }

    flushBulletList();
    flushOrderedList();
    paragraphLines.push(trimmed);
  }

  flushAll();
  return blocks;
}
