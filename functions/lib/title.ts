/**
 * セッションタイトル生成ユーティリティ（T0351 決定 E）
 *
 * 初回 user メッセージの先頭 30 文字（code point 単位）をタイトルとして採用する。
 * `String.prototype.slice` はサロゲートペア（絵文字等）を半壊させるため使用禁止。
 * `Array.from(text)` は文字列を code point 単位でイテレートするため、
 * サロゲートペアを壊さずに安全に切り詰められる（grapheme クラスタ単位ではない点は許容）。
 */

const TITLE_MAX_LENGTH = 30;
const FALLBACK_TITLE = 'New Chat';

/**
 * 任意のテキストからセッションタイトルを生成する
 *
 * 手順:
 *   1. 改行・連続空白を単一の半角スペースに正規化し、前後の空白を trim
 *   2. code point 単位で先頭 30 文字に切り詰め（超過時は "…" を付与）
 *   3. 空文字になった場合は 'New Chat' にフォールバック
 */
export function generateSessionTitle(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();

  if (!normalized) {
    return FALLBACK_TITLE;
  }

  const codePoints = Array.from(normalized);
  if (codePoints.length <= TITLE_MAX_LENGTH) {
    return normalized;
  }

  return `${codePoints.slice(0, TITLE_MAX_LENGTH).join('')}…`;
}
