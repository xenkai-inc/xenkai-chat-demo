/**
 * DELETE /api/sessions/:id — Pages Functions ハンドラ
 *
 * v1.1: Worker proxy を廃止し、lib/db.ts 経由で Supabase 直接削除に変更。
 *
 * セキュリティ:
 *   - extractVerifiedEmail() で JWT を検証し VerifiedUserEmail を取得（G2 ガードレール）
 *   - lib/db.ts の deleteSession() は WHERE user_email = userEmail AND id = sessionId を必須付与（G1/G2）
 *   - Service Role Key は lib/db.ts 内のみで参照（G1）
 */

import { extractVerifiedEmail, AccessJwtError } from '@xenkai-inc/cf-access';
import { deleteSession, DbError } from '../../lib/db.js';
import type { Env } from '../../types.js';

export const onRequestDelete: PagesFunction<Env> = async ({ request, env, params }) => {
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const sessionId = params.id as string;
  if (!sessionId || sessionId.trim() === '') {
    return new Response(JSON.stringify({ error: 'Session ID is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let userEmail;
  try {
    userEmail = await extractVerifiedEmail(jwt, env.CF_ACCESS_TEAM_DOMAIN, env.CF_ACCESS_AUD);
  } catch (err) {
    if (err instanceof AccessJwtError) {
      console.error('[pages/api/sessions/[id]] JWT verification failed:', err.code);
      switch (err.code) {
        case 'JWT_MISSING':
        case 'JWT_EXPIRED':
        case 'JWT_NOT_YET_VALID':
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        case 'JWT_INVALID_SIGNATURE':
        case 'JWT_INVALID_AUD':
        case 'JWT_INVALID_ISS':
        case 'JWT_MALFORMED':
        case 'JWT_EMAIL_MISSING':
          return new Response(JSON.stringify({ error: 'Forbidden' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        default:
          return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
      }
    }
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const deleted = await deleteSession(env, userEmail, sessionId);

    if (!deleted) {
      return new Response(JSON.stringify({ error: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof DbError) {
      console.error('[pages/api/sessions/[id]] DELETE failed:', err.message, err.code);
    } else {
      console.error('[pages/api/sessions/[id]] DELETE unexpected error:', err);
    }
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
