/**
 * generateSessionTitle（functions/lib/title.ts）のユニットテスト
 *
 * テスト対象（T0351 決定 E）:
 *   - 空白正規化（改行・連続空白 → 単一半角スペース、trim）
 *   - 30 文字境界（ちょうど30文字は切り詰めなし、31文字は "…" 付与）
 *   - マルチバイト・絵文字（サロゲートペア）を code point 単位で安全に切り詰め
 *   - 空文字（正規化後に空になるケース含む）は 'New Chat' へフォールバック
 */

import { describe, it, expect } from 'vitest';
import { generateSessionTitle } from '../../../functions/lib/title.js';

describe('generateSessionTitle', () => {
  it('空白正規化: 改行・連続空白を単一の半角スペースにし、前後を trim する', () => {
    expect(generateSessionTitle('  今日の天気は？\n\n明日は？  ')).toBe('今日の天気は？ 明日は？');
    expect(generateSessionTitle('hello\t\tworld\n\nfoo')).toBe('hello world foo');
  });

  it('空文字は New Chat にフォールバックする', () => {
    expect(generateSessionTitle('')).toBe('New Chat');
  });

  it('空白のみのテキストは正規化後に空文字になり New Chat にフォールバックする', () => {
    expect(generateSessionTitle('   \n\n\t  ')).toBe('New Chat');
  });

  it('30 文字ちょうどは切り詰めない（… を付けない）', () => {
    const text = 'a'.repeat(30);
    expect(generateSessionTitle(text)).toBe(text);
    expect(generateSessionTitle(text).endsWith('…')).toBe(false);
  });

  it('31 文字は 30 文字に切り詰めて … を付与する', () => {
    const text = 'a'.repeat(31);
    const result = generateSessionTitle(text);
    expect(result).toBe(`${'a'.repeat(30)}…`);
  });

  it('マルチバイト文字（日本語）は code point 単位で正しく切り詰める', () => {
    const text = 'あ'.repeat(35);
    const result = generateSessionTitle(text);
    expect(result).toBe(`${'あ'.repeat(30)}…`);
  });

  it('サロゲートペア（絵文字）を半壊させずに切り詰める', () => {
    // 😀 は U+1F600（サロゲートペア、UTF-16 で2コードユニット）
    const emoji = '😀';
    const text = emoji.repeat(35);
    const result = generateSessionTitle(text);

    // 30 code point 分の絵文字 + "…" になっているはず
    expect(result).toBe(`${emoji.repeat(30)}…`);
    // 壊れたサロゲート（lone surrogate）が含まれていないことを確認
    // eslint-disable-next-line no-misleading-character-class
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(result)).toBe(false);
  });

  it('絵文字混じりの境界ちょうど（30 code point）は切り詰めない', () => {
    const text = '😀'.repeat(29) + 'a';
    expect(generateSessionTitle(text)).toBe(text);
  });
});
