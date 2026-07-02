/**
 * GET /api/sessions — Pages Functions ハンドラ
 *
 * v1.1: Worker proxy を廃止し、lib/db.ts 経由で Supabase 直接 R/W に変更。
 *
 * セキュリティ:
 *   - extractVerifiedEmail() で JWT を検証し VerifiedUserEmail を取得（G2 ガードレール）
 *   - lib/db.ts の getSessions() は全クエリで WHERE user_email = userEmail を必須付与（G1/G2）
 *   - Service Role Key は lib/db.ts 内のみで参照（G1）
 */

import { extractVerifiedEmail, AccessJwtError } from '@xenkai-inc/cf-access';
import { getSessions, DbError } from '../lib/db.js';
import type { Env } from '../types.js';

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let userEmail;
  try {
    userEmail = await extractVerifiedEmail(jwt, env.CF_ACCESS_TEAM_DOMAIN, env.CF_ACCESS_AUD);
  } catch (err) {
    if (err instanceof AccessJwtError) {
      console.error('[pages/api/sessions] JWT verification failed:', err.code);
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
    const sessions = await getSessions(env, userEmail);
    return new Response(JSON.stringify({ sessions }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof DbError) {
      console.error('[pages/api/sessions] GET failed:', err.message, err.code);
    } else {
      console.error('[pages/api/sessions] GET unexpected error:', err);
    }
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
