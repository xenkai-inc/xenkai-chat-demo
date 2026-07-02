/**
 * ChatInterface — チャットUI コアコンポーネント
 *
 * useChat（@ai-sdk/react）を廃止し、自前 fetch + ReadableStream で
 * AI SDK v7 UIMessage data stream protocol を消費する実装（T0328 Step 5）。
 *
 * 廃止理由:
 *   AI SDK v7 useChat の内部 fetch は credentials 制御が困難で、
 *   Cloudflare Access が POST /api/chat の前段で reject していた。
 *   自前 fetch で credentials: 'same-origin' を確実に指定することで解決。
 *
 * AI SDK v7 UIMessage data stream protocol（SSE 形式）:
 *   toUIMessageStreamResponse() が出力するイベント:
 *   - {"type":"text-start","id":"<id>"}             テキストブロック開始
 *   - {"type":"text-delta","id":"<id>","delta":"…"} テキストデルタ（delta フィールド）
 *   - {"type":"text-end","id":"<id>"}               テキストブロック終了
 *   - {"type":"finish"}                             メッセージ完了
 *   - {"type":"error","error":"…"}                  エラー
 *   各イベントは SSE 形式: "data: <JSON>\n\n"
 *
 * フロー:
 *   1. ユーザーがメッセージを入力して送信
 *   2. 自前 fetch で /api/chat（Pages Functions）に POST（credentials: 'same-origin'）
 *   3. Pages Functions が @xenkai-inc/llm SDK 経由で llm.xenkai.jp を呼び出し
 *   4. AI SDK data stream protocol でストリーミング応答が返る
 *   5. ReadableStream を line-by-line で消費 → messages state を更新
 *
 * エラーハンドリング（spec §4.3）:
 *   - HTTP エラーは ErrorToast で画面上部に表示
 *   - 認証エラー（401/403）は再ログイン誘導（window.location.reload）
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ModelId } from '@xenkai-inc/llm';
import { MODELS, DEFAULT_MODEL_ID, isModelId } from '@xenkai-inc/llm';
import { type ChatMessage, MessageList } from './MessageList.js';
import { saveModel } from './ModelSelector.js';
import { ErrorToast, useToast, getErrorMessage, isAuthError } from './ErrorToast.js';

interface ChatInterfaceProps {
  sessionId: string | undefined;
  onSessionCreated?: (sessionId: string) => void;
}

type StreamStatus = 'idle' | 'submitted' | 'streaming' | 'error';

export function ChatInterface({ sessionId, onSessionCreated }: ChatInterfaceProps) {
  const [model, setModel] = useState<ModelId>(() => {
    try {
      const saved = localStorage.getItem('xenkai-chat-model');
      if (isModelId(saved)) return saved;
    } catch { /* ignore */ }
    return DEFAULT_MODEL_ID;
  });

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<StreamStatus>('idle');
  const [inputText, setInputText] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // messages を ref でも追跡（sendMessage クロージャ内で stale にならないよう）
  const messagesRef = useRef<ChatMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const { toasts, addToast, dismissToast } = useToast();

  // onSessionCreated を ref 経由で保持（fetch クロージャから参照するため）
  const onSessionCreatedRef = useRef(onSessionCreated);
  useEffect(() => {
    onSessionCreatedRef.current = onSessionCreated;
  }, [onSessionCreated]);

  // sessionId を ref 経由で保持（fetch クロージャから参照するため）
  const sessionIdRef = useRef(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  const isStreaming = status === 'streaming';
  const isSubmitting = status === 'submitted' || isStreaming;

  // textarea 自動高さ調整
  const adjustTextareaHeight = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, []);

  useEffect(() => {
    adjustTextareaHeight();
  }, [inputText, adjustTextareaHeight]);

  const sendMessage = useCallback(async (text: string) => {
    if (status === 'streaming' || status === 'submitted') return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
    };

    // ユーザーメッセージ追加 + assistant プレースホルダー挿入
    const assistantMsgId = crypto.randomUUID();
    setMessages(prev => [
      ...prev,
      userMsg,
      { id: assistantMsgId, role: 'assistant', content: '' },
    ]);
    setStatus('submitted');
    setInputText('');

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    // 送信時点の messages を ref から取得（stale closure 回避）
    // userMsg 追加前の状態を snapshot として使う
    const currentMessages = messagesRef.current;

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        credentials: 'same-origin', // Cloudflare Access Cookie を確実に送信
        cache: 'no-store', // 2 回目以降のリクエストで Cookie 再送を確実化（Cloudflare Access の session refresh race condition 対策）
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          // UIMessage 互換形式（Pages Functions の convertToModelMessages で変換）
          messages: [...currentMessages, userMsg].map(m => ({
            id: m.id,
            role: m.role,
            parts: [{ type: 'text', text: m.content }],
          })),
          model,
          sessionId: sessionIdRef.current,
        }),
      });

      if (!response.ok) {
        const errStatus = response.status;
        const retryAfter = response.headers.get('Retry-After');

        // assistant プレースホルダー削除
        setMessages(prev => prev.filter(m => m.id !== assistantMsgId));
        setStatus('error');

        if (isAuthError(errStatus)) {
          addToast({
            type: 'error',
            message: '認証エラーが発生しました。ページを再読み込みしてログインし直してください。',
            retryLabel: '再ログイン',
            onRetry: () => window.location.reload(),
          });
        } else {
          addToast({
            type: 'error',
            message: getErrorMessage(errStatus, retryAfter ?? undefined),
            retryLabel: '再送する',
            onRetry: () => void sendMessage(text),
          });
        }
        return;
      }

      // X-Session-Id を捕捉（新規セッション作成時）
      const newSessionId = response.headers.get('X-Session-Id');
      if (newSessionId && !sessionIdRef.current && onSessionCreatedRef.current) {
        onSessionCreatedRef.current(newSessionId);
      }

      setStatus('streaming');

      if (!response.body) {
        throw new Error('Response body is null');
      }

      // AI SDK v7 UIMessage data stream protocol を ReadableStream で消費
      // SSE 形式: "data: <JSON>\n\n"
      // text-delta イベントのフィールドは delta（textDelta ではない）
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // \n\n 区切りで SSE イベントを分割
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.trim() || line.startsWith(':')) continue;

          // "data: <JSON>" から JSON 部分を抽出
          const dataMatch = /^data:\s*(.*)$/.exec(line);
          if (!dataMatch) continue;

          const dataStr = dataMatch[1].trim();
          if (dataStr === '[DONE]') continue;

          try {
            const event = JSON.parse(dataStr) as Record<string, unknown>;

            switch (event.type) {
              case 'text-delta':
                // AI SDK v7: text-delta のフィールドは "delta"（"textDelta" ではない）
                if (typeof event.delta === 'string') {
                  setMessages(prev => prev.map(m =>
                    m.id === assistantMsgId
                      ? { ...m, content: m.content + event.delta }
                      : m
                  ));
                }
                break;

              case 'error':
                // サーバーサイドエラー
                console.warn('[ChatInterface] stream error event:', event.error);
                setMessages(prev => prev.filter(m => m.id !== assistantMsgId));
                setStatus('error');
                addToast({
                  type: 'error',
                  message: typeof event.error === 'string'
                    ? event.error
                    : 'ストリーミング中にエラーが発生しました。',
                  retryLabel: '再送する',
                  onRetry: () => void sendMessage(text),
                });
                return;

              // AI SDK v7 UIMessage stream の状態遷移 event（コンテンツなし、ignore）
              case 'start':
              case 'start-step':
              case 'text-start':
              case 'text-end':
              case 'finish-step':
              case 'finish':
                break;

              default:
                // 未知の event type は無視（将来の拡張に備えて warn のみ）
                console.warn('[ChatInterface] unknown stream event type:', event.type);
                break;
            }
          } catch {
            // JSON parse 失敗（部分的な chunk）は無視
            console.warn('[ChatInterface] failed to parse SSE line:', line);
          }
        }
      }

      setStatus('idle');
      abortControllerRef.current = null;

    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        // ユーザーによる停止は正常終了
        setStatus('idle');
        return;
      }

      // ネットワークエラー等
      console.error('[ChatInterface] fetch error:', err);
      setMessages(prev => prev.filter(m => m.id !== assistantMsgId));
      setStatus('error');
      addToast({
        type: 'error',
        message: `エラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
        retryLabel: '再送する',
        onRetry: () => void sendMessage(text),
      });
    }
  // messages は messagesRef.current 経由で参照するため deps 不要
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, model, addToast]);

  const stop = useCallback(() => {
    abortControllerRef.current?.abort();
    setStatus('idle');
  }, []);

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const text = inputText.trim();
      if (!text || isSubmitting) return;
      void sendMessage(text);
    },
    [inputText, isSubmitting, sendMessage],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit],
  );

  const handleModelChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const newModel = e.target.value as ModelId;
    saveModel(newModel);
    setModel(newModel);
  }, []);

  return (
    <>
      <ErrorToast toasts={toasts} onDismiss={dismissToast} />

      <div className="chat-main">
        <MessageList messages={messages} isStreaming={isStreaming} />

        <div className="chat-input-area">
          {/* モデル選択（スマホ対応のためインライン配置） */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '8px', maxWidth: '800px', margin: '0 auto 8px' }}>
            <label htmlFor="chat-model-select" style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginRight: '6px', alignSelf: 'center' }}>
              モデル:
            </label>
            <select
              id="chat-model-select"
              value={model}
              onChange={handleModelChange}
              disabled={isSubmitting}
              aria-label="LLM モデルを選択"
              style={{
                fontSize: '0.8rem',
                fontFamily: 'var(--font-sans)',
                color: 'var(--color-text-primary)',
                background: 'var(--color-surface-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: '6px',
                padding: '4px 8px',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </div>

          <form className="chat-input-form" onSubmit={handleSubmit}>
            <textarea
              ref={inputRef}
              className="chat-input"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="メッセージを入力（Enter で送信、Shift+Enter で改行）"
              disabled={isSubmitting}
              rows={1}
              aria-label="メッセージ入力欄"
              aria-multiline="true"
            />
            {isStreaming ? (
              <button
                type="button"
                className="chat-stop-btn"
                onClick={stop}
                aria-label="生成を停止"
              >
                停止
              </button>
            ) : (
              <button
                type="submit"
                className="chat-send-btn"
                disabled={!inputText.trim() || isSubmitting}
                aria-label="送信"
              >
                ↑
              </button>
            )}
          </form>
        </div>
      </div>
    </>
  );
}
