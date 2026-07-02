/**
 * ErrorToast — 画面上部のトーストコンポーネント（spec §4.3）
 *
 * エラー種別に応じたメッセージと再送ボタンを表示する。
 * - LLM rate limit (429): 混雑メッセージ + 再送ボタン
 * - LLM timeout (504): タイムアウトメッセージ + 再送ボタン
 * - LLM 5xx / AI Gateway 5xx (502): エラーメッセージ + 再送ボタン
 * - AI Gateway 完全不通 (503): 不通メッセージ + 再送ボタン
 * - 認証エラー (401/403): 再ログイン誘導
 * - Supabase 警告: 保存失敗トースト（5秒自動消去）
 */

import { useEffect, useState } from 'react';

export interface ToastItem {
  id: string;
  type: 'error' | 'warning';
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
  autoHide?: boolean; // true なら 5 秒後に自動消去
}

interface ErrorToastProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

/**
 * HTTP ステータスコード別のエラーメッセージ（spec §4.3）
 */
export function getErrorMessage(status: number, retryAfter?: string): string {
  switch (status) {
    case 429: {
      const sec = retryAfter ? `${retryAfter} 秒後に` : '';
      return `現在混雑しています。${sec}再試行してください。`;
    }
    case 504:
      return '応答がタイムアウトしました。もう一度お試しください。';
    case 503:
      return 'サービスが一時的に利用できません。しばらくお待ちください。';
    case 502:
      return 'LLM ゲートウェイで障害が発生しています。しばらくお待ちください。';
    case 500:
      return '内部エラーが発生しました。しばらくお待ちください。';
    case 401:
    case 403:
      return '認証エラーが発生しました。再ログインが必要です。';
    default:
      return `エラーが発生しました（HTTP ${status}）。もう一度お試しください。`;
  }
}

/**
 * 認証エラー（401/403）かどうかを判定
 */
export function isAuthError(status: number): boolean {
  return status === 401 || status === 403;
}

function SingleToast({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  useEffect(() => {
    if (toast.autoHide) {
      const timer = setTimeout(() => onDismiss(toast.id), 5000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [toast.id, toast.autoHide, onDismiss]);

  return (
    <div className={`error-toast${toast.type === 'warning' ? ' error-toast--warning' : ''}`} role="alert">
      <span className="error-toast__icon" aria-hidden="true">
        {toast.type === 'warning' ? '⚠️' : '❌'}
      </span>
      <div className="error-toast__body">
        <p className="error-toast__message">{toast.message}</p>
        {toast.onRetry && (
          <button
            type="button"
            className="error-toast__retry"
            onClick={() => {
              onDismiss(toast.id);
              toast.onRetry?.();
            }}
          >
            {toast.retryLabel ?? '再送する'}
          </button>
        )}
      </div>
      <button
        type="button"
        className="error-toast__close"
        onClick={() => onDismiss(toast.id)}
        aria-label="通知を閉じる"
      >
        ×
      </button>
    </div>
  );
}

export function ErrorToast({ toasts, onDismiss }: ErrorToastProps) {
  if (toasts.length === 0) return null;

  return (
    <div className="error-toast-container" role="region" aria-label="通知">
      {toasts.map((toast) => (
        <SingleToast key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

/**
 * useToast — トースト管理フック
 */
export function useToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const addToast = (item: Omit<ToastItem, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setToasts((prev) => [...prev, { ...item, id }]);
    return id;
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return { toasts, addToast, dismissToast };
}
