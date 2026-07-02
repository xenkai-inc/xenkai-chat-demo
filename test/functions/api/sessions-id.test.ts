/**
 * GET /api/sessions/:id — Pages Functions ハンドラのユニットテスト（T0351 Step 2）
 *
 * テスト対象:
 *   - 200: 所有セッションの詳細を返す（決定 F の tie-break ソート含む）
 *   - 400: params.id が空
 *   - 401: JWT 欠落・期限切れ
 *   - 403: JWT 署名・AUD 不正
 *   - 404: 不存在 / 他人所有（秘匿、getSession が null を返すケース）
 *
 * DELETE ハンドラの既存テストパターン（vi.mock + makeContext ヘルパー）を踏襲。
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
  deleteSession: vi.fn(),
  DbError: class DbError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'DbError';
      this.code = code;
    }
  },
}));

import * as cfAccess from '@xenkai-inc/cf-access';
import * as db from '../../../functions/lib/db.js';
import { onRequestGet } from '../../../functions/api/sessions/[id].js';

const mockExtractVerifiedEmail = vi.mocked(cfAccess.extractVerifiedEmail);
const mockGetSession = vi.mocked(db.getSession);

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
function makeContext(sessionId: string | undefined, jwtToken: string | null = 'valid-jwt') {
  const headers: Record<string, string> = {};
  if (jwtToken !== null) {
    headers['Cf-Access-Jwt-Assertion'] = jwtToken;
  }
  const request = new Request(`https://chat.xenkai.jp/api/sessions/${sessionId ?? ''}`, {
    method: 'GET',
    headers,
  });

  return {
    request,
    env: mockEnv,
    waitUntil: vi.fn(),
    params: sessionId === undefined ? {} : { id: sessionId },
    data: {},
    next: vi.fn(),
    functionPath: '/api/sessions/[id]',
    pluginArgs: undefined,
  } as unknown as Parameters<typeof onRequestGet>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GET /api/sessions/:id', () => {
  it('200: 所有セッションの詳細を返す（session + messages）', async () => {
    mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
    mockGetSession.mockResolvedValueOnce({
      session: {
        id: 'session-1',
        title: 'My Chat',
        defaultModel: 'claude-sonnet-4-6',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:01:00.000Z',
      },
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'Hello',
          model: null,
          inputTokens: null,
          outputTokens: null,
          createdAt: '2026-07-01T00:00:30.000Z',
        },
        {
          id: 'm2',
          role: 'assistant',
          content: 'Hi there',
          model: 'claude-sonnet-4-6',
          inputTokens: 10,
          outputTokens: 5,
          createdAt: '2026-07-01T00:00:31.000Z',
        },
      ],
    });

    const ctx = makeContext('session-1');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/application\/json/);
    const body = await res.json() as {
      session: { id: string; title: string };
      messages: Array<{ id: string; role: string }>;
    };
    expect(body.session.id).toBe('session-1');
    expect(body.session.title).toBe('My Chat');
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('user');
    expect(body.messages[1].role).toBe('assistant');

    expect(mockGetSession).toHaveBeenCalledWith(mockEnv, testEmail, 'session-1');
  });

  it('200: created_at が同値の場合は tie-break で user を assistant より前にする（決定 F）', async () => {
    mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
    const sameTimestamp = '2026-07-01T00:00:30.000Z';
    mockGetSession.mockResolvedValueOnce({
      session: {
        id: 'session-1',
        title: 'My Chat',
        defaultModel: 'claude-sonnet-4-6',
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-01T00:01:00.000Z',
      },
      messages: [
        // DB からは assistant が先に返るケースを想定（順序不定を再現）
        {
          id: 'm2',
          role: 'assistant',
          content: 'Hi there',
          model: 'claude-sonnet-4-6',
          inputTokens: 10,
          outputTokens: 5,
          createdAt: sameTimestamp,
        },
        {
          id: 'm1',
          role: 'user',
          content: 'Hello',
          model: null,
          inputTokens: null,
          outputTokens: null,
          createdAt: sameTimestamp,
        },
      ],
    });

    const ctx = makeContext('session-1');
    const res = await onRequestGet(ctx);

    const body = await res.json() as { messages: Array<{ id: string; role: string }> };
    expect(body.messages[0].id).toBe('m1');
    expect(body.messages[0].role).toBe('user');
    expect(body.messages[1].id).toBe('m2');
    expect(body.messages[1].role).toBe('assistant');
  });

  it('400: params.id が空文字だと 400 を返す', async () => {
    const ctx = makeContext('');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(400);
    expect(mockExtractVerifiedEmail).not.toHaveBeenCalled();
  });

  it('401: JWT ヘッダが欠落していると 401 を返す', async () => {
    const ctx = makeContext('session-1', null);
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(401);
    expect(mockExtractVerifiedEmail).not.toHaveBeenCalled();
  });

  it('401: JWT が期限切れの場合は 401 を返す', async () => {
    const { AccessJwtError } = await import('@xenkai-inc/cf-access');
    mockExtractVerifiedEmail.mockRejectedValueOnce(new AccessJwtError('expired', 'JWT_EXPIRED'));

    const ctx = makeContext('session-1');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(401);
  });

  it('403: JWT の署名が不正な場合は 403 を返す', async () => {
    const { AccessJwtError } = await import('@xenkai-inc/cf-access');
    mockExtractVerifiedEmail.mockRejectedValueOnce(new AccessJwtError('bad sig', 'JWT_INVALID_SIGNATURE'));

    const ctx = makeContext('session-1');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(403);
  });

  it('403: AUD が不正な場合は 403 を返す', async () => {
    const { AccessJwtError } = await import('@xenkai-inc/cf-access');
    mockExtractVerifiedEmail.mockRejectedValueOnce(new AccessJwtError('bad aud', 'JWT_INVALID_AUD'));

    const ctx = makeContext('session-1');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(403);
  });

  it('404: セッションが存在しない場合は 404 を返す', async () => {
    mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
    mockGetSession.mockResolvedValueOnce(null);

    const ctx = makeContext('nonexistent-session-id');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(404);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/not found/i);
  });

  it('404: 他人所有のセッションも 404 を返す（存在有無を秘匿、不存在と同じメッセージ）', async () => {
    mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
    // getSession は他人所有の場合も null を返す設計（db.ts 側で秘匿済み）
    mockGetSession.mockResolvedValueOnce(null);

    const ctx = makeContext('other-users-session-id');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(404);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('Session not found');
  });

  it('500: DbError が throw された場合は 500 を返す', async () => {
    mockExtractVerifiedEmail.mockResolvedValueOnce(testEmail);
    const { DbError } = await import('../../../functions/lib/db.js');
    mockGetSession.mockRejectedValueOnce(new DbError('connection failed', 'CONN_ERROR'));

    const ctx = makeContext('session-1');
    const res = await onRequestGet(ctx);

    expect(res.status).toBe(500);
  });
});
