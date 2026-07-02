/**
 * GET/DELETE /api/sessions/:id — Pages Functions ハンドラ
 *
 * v1.1: Worker proxy を廃止し、lib/db.ts 経由で Supabase 直接 R/W に変更。
 * v1.2 (T0351 Step 2): GET（セッション詳細取得）を追加。
 *
 * セキュリティ:
 *   - extractVerifiedEmail() で JWT を検証し VerifiedUserEmail を取得（G2 ガードレール）
 *   - lib/db.ts の getSession()/deleteSession() は WHERE user_email = userEmail AND id = sessionId を必須付与（G1/G2）
 *   - Service Role Key は lib/db.ts 内のみで参照（G1）
 *   - GET は不存在 / 他人所有のいずれも 404 で統一し、存在有無を秘匿する（決定 C）
 */

import { extractVerifiedEmail, AccessJwtError } from '@xenkai-inc/cf-access';
import { getSession, deleteSession, DbError } from '../../lib/db.js';
import type { MessageRow } from '../../lib/db.js';
import type { Env } from '../../types.js';

/**
 * 決定 F（tie-break）: created_at が同値の場合、user を assistant より前にする安定ソート。
 * user+assistant を 1 回の insert で入れるため created_at が同値になり得るための対策。
 * getSession() 自体の ORDER BY（created_at 昇順）は変更しない（AC-8）。
 */
function sortMessagesWithTieBreak(messages: MessageRow[]): MessageRow[] {
  const rolePriority: Record<MessageRow['role'], number> = { user: 0, assistant: 1, system: 2 };
  return [...messages].sort((a, b) => {
    const timeDiff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    if (timeDiff !== 0) return timeDiff;
    return rolePriority[a.role] - rolePriority[b.role];
  });
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env, params }) => {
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
    const detail = await getSession(env, userEmail, sessionId);

    if (!detail) {
      // 不存在 / 他人所有のいずれも 404 で統一（決定 C: 存在有無を秘匿）
      return new Response(JSON.stringify({ error: 'Session not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({
      session: detail.session,
      messages: sortMessagesWithTieBreak(detail.messages),
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof DbError) {
      console.error('[pages/api/sessions/[id]] GET failed:', err.message, err.code);
    } else {
      console.error('[pages/api/sessions/[id]] GET unexpected error:', err);
    }
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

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
