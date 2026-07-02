/**
 * ModelSelector — Claude / Gemini モデル切替ドロップダウン
 *
 * 前回のモデルを localStorage で記憶（spec OQ-8）。
 */

import type { ModelId } from '@xenkai-inc/llm';
import { MODELS, DEFAULT_MODEL_ID, isModelId } from '@xenkai-inc/llm';

const MODEL_OPTIONS: { value: ModelId; label: string }[] = MODELS.map((m) => ({
  value: m.id,
  label: m.label,
}));

const LOCAL_STORAGE_KEY = 'xenkai-chat-model';

/**
 * localStorage からモデルを読み込む（デフォルト: DEFAULT_MODEL_ID）
 */
export function loadSavedModel(): ModelId {
  try {
    const saved = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (isModelId(saved)) return saved;
  } catch {
    // localStorage 利用不可（プライベートブラウズ等）
  }
  return DEFAULT_MODEL_ID;
}

/**
 * モデルを localStorage に保存する
 */
export function saveModel(model: ModelId): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, model);
  } catch {
    // localStorage 利用不可の場合は無視
  }
}

interface ModelSelectorProps {
  value: ModelId;
  onChange: (model: ModelId) => void;
  disabled?: boolean;
}

export function ModelSelector({ value, onChange, disabled = false }: ModelSelectorProps) {
  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const model = e.target.value as ModelId;
    saveModel(model);
    onChange(model);
  };

  return (
    <div className="model-selector">
      <label className="model-selector__label" htmlFor="model-select">
        モデル:
      </label>
      <select
        id="model-select"
        className="model-selector__select"
        value={value}
        onChange={handleChange}
        disabled={disabled}
        aria-label="LLM モデルを選択"
      >
        {MODEL_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
