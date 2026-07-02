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
vi.mock('@xenkai-inc/llm', () => ({
  XenkaiLLM: class XenkaiLLM {
    stream = vi.fn().mockResolvedValue(
      new Response('data: {"type":"done"}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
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

  return {
    request,
    env: mockEnv,
    waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p),
    params: {},
    data: {},
    next: vi.fn(),
    functionPath: '/api/chat',
    pluginArgs: undefined,
  } as unknown as Parameters<typeof onRequestPost>[0];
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

      const ctx = makeContext({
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

      const ctx = makeContext({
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

      const ctx = makeContext({
        messages: [{ role: 'user', content: 'Hello', id: 'msg1', parts: [{ type: 'text', text: 'Hello' }] }],
        // sessionId なし
      });

      await onRequestPost(ctx);

      expect(mockGetSession).not.toHaveBeenCalled();
      expect(mockCreateSession).toHaveBeenCalledWith(
        mockEnv,
        testEmail,
        'claude-sonnet-4-6',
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

      const ctx = makeContext({ messages });
      const res = await onRequestPost(ctx);

      expect(res.status).toBe(400);
      const body = await res.json() as { error: string };
      expect(body.error).toMatch(/too many messages/i);
    });

    it('message content が 32000 文字を超えると 413 を返す', async () => {
      mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);

      const longContent = 'a'.repeat(32001);
      const ctx = makeContext({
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
});
