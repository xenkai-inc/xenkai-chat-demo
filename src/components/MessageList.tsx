/**
 * MessageList — チャットメッセージ一覧
 *
 * 自前の ChatMessage 型（id / role / content）を受け取ってレンダリングする。
 * useChat 廃止（T0328 Step 5）に伴い UIMessage 依存を撤去。
 * ストリーミング中は末尾にカーソルアニメーションを表示。
 */

import { useEffect, useRef } from 'react';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface MessageListProps {
  messages: ChatMessage[];
  isStreaming: boolean;
}

export function MessageList({ messages, isStreaming }: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement>(null);

  // 新しいメッセージが来たら最下部にスクロール
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isStreaming]);

  if (messages.length === 0) {
    return (
      <div className="message-list message-list--empty" role="log" aria-label="チャット履歴">
        <div className="message-list__empty">
          <div className="message-list__empty-icon" aria-hidden="true">💬</div>
          <p className="message-list__empty-title">Xenkai Chat</p>
          <p className="message-list__empty-desc">
            Claude か Gemini にメッセージを送ってみてください。
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="message-list" role="log" aria-label="チャット履歴" aria-live="polite">
      {messages.map((message, index) => {
        const isLastMessage = index === messages.length - 1;
        const isAssistantStreaming = isStreaming && isLastMessage && message.role === 'assistant';
        const text = message.content;

        return (
          <div
            key={message.id}
            className={`message message--${message.role}`}
            role="article"
            aria-label={`${message.role === 'user' ? 'あなた' : 'AI'}: ${text.slice(0, 50)}`}
          >
            <div className="message__bubble">
              {text}
              {isAssistantStreaming && (
                <span className="message__streaming-cursor" aria-hidden="true" />
              )}
            </div>
          </div>
        );
      })}
      <div ref={bottomRef} aria-hidden="true" />
    </div>
  );
}
