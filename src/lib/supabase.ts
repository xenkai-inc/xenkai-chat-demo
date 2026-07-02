/**
 * このファイルは意図的に空にしています。
 *
 * 設計原則（spec §4.1）:
 *   フロントは認証情報を持たない。Supabase への直接接続はしない。
 *   全ての DB 操作は Pages Functions server-side（`functions/lib/db.ts`）が担当する。
 *
 * v1.1 責務分離後の位置づけ:
 *   @supabase/supabase-js は apps/chat の dependencies に保持している。
 *   ただし利用箇所は `functions/lib/db.ts`（Pages Functions server-side）のみ。
 *   フロント React コード（src/ 配下）では使わない。
 */

export {};
