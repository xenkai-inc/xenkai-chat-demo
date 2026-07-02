/**
 * POST /api/chat — Pages Functions ハンドラのユニットテスト
 *
 * テスト対象:
 *   - C-1: body.sessionId が渡された場合の LLM 呼び出し前 verifySessionOwner
 *     - 他人の sessionId → 403 を返す（LLM 呼び出しは発生しない）
 *     - 自分の sessionId → LLM 呼び出しに進む
 *   - W-4: messages 数超過 → 400
 *   - W-4: message content 長さ超過 → 413
 *   - JWT 欠落 → 401
 *   - T0351 BUG-1: v7 UIMessage SSE（text-delta の delta）から assistant text を組み立てて insertMessages に渡す
 *     （chunk 分断ケース含む）
 *   - T0351 BUG-2: 新規セッション作成時は X-Session-Id ヘッダが付く、既存セッション時は付かない
 *   - T0351 Step 3: 新規セッション作成時にタイトル生成結果が createSession に渡る
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// @xenkai-inc/cf-access をモック
vi.mock('@xenkai-inc/cf-access', () => ({
  extractVerifiedEmail: vi.fn(),
  AccessJwtError: class AccessJwtError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'AccessJwtError';
      this.code = code;
    }
  },
}));

// lib/db.ts をモック
vi.mock('../../../functions/lib/db.js', () => ({
  getSession: vi.fn(),
  createSession: vi.fn(),
  touchSession: vi.fn(),
  insertMessages: vi.fn(),
  DbError: class DbError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'DbError';
      this.code = code;
    }
  },
}));

// @xenkai-inc/llm をモック
// stream は module scope の共有 vi.fn() にして、テストごとに mockResolvedValueOnce で
// ストリーム内容（v7 SSE fixture 等）を差し替えられるようにする
const mockLlmStream = vi.fn().mockResolvedValue(
  new Response('data: {"type":"done"}\n\n', {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  }),
);

vi.mock('@xenkai-inc/llm', () => ({
  XenkaiLLM: class XenkaiLLM {
    stream = mockLlmStream;
  },
  XenkaiLLMError: class XenkaiLLMError extends Error {
    status: number;
    body: unknown;
    retryAfter?: string;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
      this.body = message;
    }
  },
}));

// ai をモック
vi.mock('ai', () => ({
  convertToModelMessages: vi.fn().mockResolvedValue([
    { role: 'user', content: 'Hello' },
  ]),
}));

import * as cfAccess from '@xenkai-inc/cf-access';
import * as db from '../../../functions/lib/db.js';
import { onRequestPost } from '../../../functions/api/chat.js';

const mockExtractVerifiedEmail = vi.mocked(cfAccess.extractVerifiedEmail);
const mockGetSession = vi.mocked(db.getSession);
const mockCreateSession = vi.mocked(db.createSession);

// 型付き VerifiedUserEmail（branded type のモック）
const testEmail = 'test@xenkai.jp' as ReturnType<typeof cfAccess.extractVerifiedEmail> extends Promise<infer T> ? T : never;

// テスト用 Env
const mockEnv = {
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_SECRET_KEY: 'test-secret-key',
  CF_ACCESS_TEAM_DOMAIN: 'xenkai',
  CF_ACCESS_AUD: 'test-aud',
};

// テスト用 PagesFunction コンテキスト作成ヘルパー
// waitUntilPromises を呼び出し側に公開し、非同期の保存処理（savePromise）を待機できるようにする
function makeContext(body: unknown, jwtToken = 'valid-jwt') {
  const waitUntilPromises: Promise<unknown>[] = [];
  const request = new Request('https://chat.xenkai.jp/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Cf-Access-Jwt-Assertion': jwtToken,
    },
    body: JSON.stringify(body),
  });

  const ctx = {
    request,
    env: mockEnv,
    waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p),
    params: {},
    data: {},
    next: vi.fn(),
    functionPath: '/api/chat',
    pluginArgs: undefined,
  } as unknown as Parameters<typeof onRequestPost>[0];

  return { ctx, waitUntilPromises };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/chat', () => {
  describe('C-1: sessionId 所有権確認（LLM 呼び出し前）', () => {
    it('他人の sessionId を渡すと 403 を返す（LLM 呼び出しは発生しない）', async () => {
      // JWT 検証は通過
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      // getSession が null を返す = 他人の sessionId or 存在しない
      mockGetSession.mockResolvedValueOnce(null);

      const { ctx } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
        sessionId: 'other-users-session-id',
      });

      const res = await onRequestPost(ctx);

      expect(res.status).toBe(403);
      const body = await res.json() as { error: string };
      expect(body.error).toMatch(/access denied/i);

      // getSession が呼ばれている
      expect(mockGetSession).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'other-users-session-id',
      );
      // createSession は呼ばれていない
      expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it('自分の sessionId を渡すと所有権確認後に LLM 呼び出しに進む', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      // getSession がセッションデータを返す = 所有権確認 OK
      mockGetSession.mockResolvedValueOnce({
        session: {
          id: 'my-session-id',
          title: 'Test',
          defaultModel: 'claude-sonnet-4-6',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        messages: [],
      });

      const { ctx } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
        sessionId: 'my-session-id',
      });

      const res = await onRequestPost(ctx);

      // 403 ではない（LLM 呼び出しが走る）
      expect(res.status).not.toBe(403);
      // getSession が呼ばれている
      expect(mockGetSession).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'my-session-id',
      );
      // createSession は呼ばれていない（既存セッション）
      expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it('sessionId なしの場合は createSession が呼ばれる（getSession は呼ばれない）', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      mockCreateSession.mockResolvedValueOnce('new-session-id');

      const { ctx } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
        // sessionId なし
      });

      await onRequestPost(ctx);

      expect(mockGetSession).not.toHaveBeenCalled();
      expect(mockCreateSession).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'claude-sonnet-4-6',
        'Hello',
      );
    });
  });

  describe('W-4: messages 数・長さ制限', () => {
    it('messages が 101 件を超えると 400 を返す', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);

      const messages = Array.from({ length: 101 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: 'x',
        id: `msg${i}`,
        parts: [{ type: 'text', text: 'x' }],
      }));

      const { ctx } = makeContext({ messages });
      const res = await onRequestPost(ctx);

      expect(res.status).toBe(400);
      const body = await res.json() as { error: string };
      expect(body.error).toMatch(/too many messages/i);
    });

    it('message content が 32000 文字を超えると 413 を返す', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);

      const longContent = 'a'.repeat(32001);
      const { ctx } = makeContext({
        messages: [{
          role: 'user',
          content: longContent,
          id: 'msg1',
          parts: [{ type: 'text', text: longContent }],
        }],
      });

      const res = await onRequestPost(ctx);

      expect(res.status).toBe(413);
      const body = await res.json() as { error: string };
      expect(body.error).toMatch(/too long/i);
    });
  });

  describe('auth エラー', () => {
    it('JWT ヘッダが欠落していると 401 を返す', async () => {
      const request = new Request('https://chat.xenkai.jp/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [] }),
      });

      const ctx = {
        request,
        env: mockEnv,
        waitUntil: vi.fn(),
        params: {},
        data: {},
        next: vi.fn(),
        functionPath: '/api/chat',
        pluginArgs: undefined,
      } as unknown as Parameters<typeof onRequestPost>[0];

      const res = await onRequestPost(ctx);
      expect(res.status).toBe(401);
    });
  });

  describe('T0351 BUG-1: v7 UIMessage SSE パース', () => {
    /**
     * 指定した文字列チャンクの配列を、そのままの分割単位で ReadableStream<Uint8Array> に変換する。
     * chunk 境界を明示的に制御して SSE の行跨ぎ（分断）ケースを再現するために使う。
     */
    function makeChunkedStream(chunks: string[]): ReadableStream<Uint8Array> {
      const encoder = new TextEncoder();
      let index = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (index >= chunks.length) {
            controller.close();
            return;
          }
          controller.enqueue(encoder.encode(chunks[index]));
          index += 1;
        },
      });
    }

    it('text-start/text-delta(複数)/text-end/finish から assistant text を組み立てて insertMessages に渡す', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      mockCreateSession.mockResolvedValueOnce('new-session-id');

      const sseBody =
        'data: {"type":"start"}\n\n' +
        'data: {"type":"text-start","id":"t1"}\n\n' +
        'data: {"type":"text-delta","id":"t1","delta":"Hello"}\n\n' +
        'data: {"type":"text-delta","id":"t1","delta":", "}\n\n' +
        'data: {"type":"text-delta","id":"t1","delta":"world!"}\n\n' +
        'data: {"type":"text-end","id":"t1"}\n\n' +
        'data: {"type":"finish"}\n\n';

      mockLlmStream.mockResolvedValueOnce(
        new Response(makeChunkedStream([sseBody]), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );

      const { ctx, waitUntilPromises } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
      });

      const res = await onRequestPost(ctx);
      // フロントへの pass-through body を消費しきる（tee のもう片方を進めるため）
      await res.text();
      await Promise.all(waitUntilPromises);

      expect(db.insertMessages).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'new-session-id',
        [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hello, world!', model: 'claude-sonnet-4-6' },
        ],
      );
    });

    it('text-delta 以外の type イベントは assistantText に混入しない（negative case）', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      mockCreateSession.mockResolvedValueOnce('new-session-id-negative');

      // start/text-start/text-end/finish-step/finish/error 相当のフィールドを持つイベントを混ぜる。
      // "delta" 以外のテキストらしきフィールド（例: error, id）が誤って連結されないことを確認する。
      const sseBody =
        'data: {"type":"start"}\n\n' +
        'data: {"type":"start-step"}\n\n' +
        'data: {"type":"text-start","id":"IGNORE_ME"}\n\n' +
        'data: {"type":"text-delta","id":"t1","delta":"OnlyThis"}\n\n' +
        'data: {"type":"text-end","id":"IGNORE_ME_TOO"}\n\n' +
        'data: {"type":"finish-step"}\n\n' +
        'data: {"type":"finish"}\n\n';

      mockLlmStream.mockResolvedValueOnce(
        new Response(makeChunkedStream([sseBody]), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );

      const { ctx, waitUntilPromises } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
      });

      const res = await onRequestPost(ctx);
      await res.text();
      await Promise.all(waitUntilPromises);

      expect(db.insertMessages).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'new-session-id-negative',
        [
          { role: 'user', content: 'Hello' },
          // "IGNORE_ME" 等の id フィールド値が混入せず、text-delta の delta のみが採用されている
          { role: 'assistant', content: 'OnlyThis', model: 'claude-sonnet-4-6' },
        ],
      );
    });

    it('SSE の "data: {...}" 行が chunk 境界で分断されても正しく組み立てる', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      mockCreateSession.mockResolvedValueOnce('new-session-id-2');

      // 1つの text-delta イベントを chunk 境界で分断する
      const chunks = [
        'data: {"type":"text-start","id":"t1"}\n\n' + 'data: {"type":"text-de',
        'lta","id":"t1","delta":"Hel',
        'lo"}\n\n' + 'data: {"type":"text-delta","id":"t1","delta":" world"}\n\n',
        'data: {"type":"text-end","id":"t1"}\n\ndata: {"type":"finish"}\n\n',
      ];

      mockLlmStream.mockResolvedValueOnce(
        new Response(makeChunkedStream(chunks), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );

      const { ctx, waitUntilPromises } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
      });

      const res = await onRequestPost(ctx);
      await res.text();
      await Promise.all(waitUntilPromises);

      expect(db.insertMessages).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'new-session-id-2',
        [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hello world', model: 'claude-sonnet-4-6' },
        ],
      );
    });
  });

  describe('T0351 BUG-2: X-Session-Id ヘッダ', () => {
    it('新規セッション作成時はレスポンスに X-Session-Id ヘッダが付く', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      mockCreateSession.mockResolvedValueOnce('brand-new-session-id');
      mockLlmStream.mockResolvedValueOnce(
        new Response('data: {"type":"finish"}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );

      const { ctx, waitUntilPromises } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
        // sessionId なし = 新規作成
      });

      const res = await onRequestPost(ctx);
      await res.text();
      await Promise.all(waitUntilPromises);

      expect(res.headers.get('X-Session-Id')).toBe('brand-new-session-id');
    });

    it('既存セッション継続時は X-Session-Id ヘッダが付かない', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      mockGetSession.mockResolvedValueOnce({
        session: {
          id: 'existing-session-id',
          title: 'Test',
          defaultModel: 'claude-sonnet-4-6',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        messages: [],
      });
      mockLlmStream.mockResolvedValueOnce(
        new Response('data: {"type":"finish"}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );

      const { ctx, waitUntilPromises } = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
        sessionId: 'existing-session-id',
      });

      const res = await onRequestPost(ctx);
      await res.text();
      await Promise.all(waitUntilPromises);

      expect(res.headers.get('X-Session-Id')).toBeNull();
    });
  });

  describe('T0351 Step 3: タイトル自動生成', () => {
    it('新規セッション作成時、最後の user メッセージから生成したタイトルが createSession に渡る', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
      vi.mocked(await import('ai')).convertToModelMessages.mockResolvedValueOnce([
        { role: 'user', content: '  今日の天気は？\n\n明日は？  ' },
      ] as never);
      mockCreateSession.mockResolvedValueOnce('titled-session-id');

      const { ctx } = makeContext({
        messages: [{ role: 'user', content: '今日の天気は？', id: 'msg1', parts: [{ type: 'text', text: '今日の天気は？' }] }],
      });

      await onRequestPost(ctx);

      expect(mockCreateSession).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'claude-sonnet-4-6',
        '今日の天気は？ 明日は？',
      );
    });
  });
});
