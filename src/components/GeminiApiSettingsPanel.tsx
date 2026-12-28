import React, { useEffect, useState } from 'react';
import {
  GEMINI_MODEL_ID,
  GEMINI_MODEL_LABEL,
  GeminiApiSettings,
  clearGeminiApiSettings,
  hasConfiguredGeminiApiKey,
  loadGeminiApiSettings,
  saveGeminiApiSettings,
} from '../storage/geminiSettingsStorage';
import { testGeminiApiConnection } from '../services/geminiApiService';
import { CheckIcon, SparklesIcon, TrashIcon } from './Icons';

export interface GeminiApiSettingsPanelProps {
  idPrefix?: string;
  compact?: boolean;
  onSettingsChange?: (settings: GeminiApiSettings | null) => void;
}

export const GeminiApiSettingsPanel: React.FC<GeminiApiSettingsPanelProps> = ({
  idPrefix = 'gemini-api',
  compact = false,
  onSettingsChange,
}) => {
  const [savedSettings, setSavedSettings] = useState<GeminiApiSettings | null>(() =>
    loadGeminiApiSettings()
  );
  const [apiKeyInput, setApiKeyInput] = useState<string>(() => savedSettings?.apiKey ?? '');
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const isConfigured = hasConfiguredGeminiApiKey(savedSettings);
  const inputId = `${idPrefix}-key-input`;

  useEffect(() => {
    const latest = loadGeminiApiSettings();
    setSavedSettings(latest);
    setApiKeyInput(latest?.apiKey ?? '');
  }, []);

  const handleSave = () => {
    setFeedback(null);
    const res = saveGeminiApiSettings({ apiKey: apiKeyInput });
    if (res.ok) {
      setSavedSettings(res.settings);
      setApiKeyInput(res.settings.apiKey);
      setShowApiKey(false);
      setFeedback({
        type: 'success',
        text: `Gemini API キーをこの端末に保存しました（モデル: ${GEMINI_MODEL_LABEL} 固定）。`,
      });
      onSettingsChange?.(res.settings);
    } else {
      setFeedback({
        type: 'error',
        text: res.error,
      });
    }
  };

  const handleTestConnection = async () => {
    if (isTesting) return;
    setFeedback(null);
    setIsTesting(true);
    try {
      const res = await testGeminiApiConnection({ apiKey: apiKeyInput });
      if (res.ok) {
        const modelDisplay = res.displayName ?? GEMINI_MODEL_LABEL;
        setFeedback({
          type: 'success',
          text: `接続確認に成功しました（${modelDisplay} / ${res.modelId}・generateContent 対応）。`,
        });
      } else {
        setFeedback({
          type: 'error',
          text: res.error.message,
        });
      }
    } finally {
      setIsTesting(false);
    }
  };

  const handleClear = () => {
    setFeedback(null);
    const removed = clearGeminiApiSettings();
    if (removed) {
      setSavedSettings(null);
      setApiKeyInput('');
      setShowApiKey(false);
      setFeedback({
        type: 'success',
        text: '保存されていた Gemini API キーを削除しました。',
      });
      onSettingsChange?.(null);
    } else {
      setFeedback({
        type: 'error',
        text: 'API キーの削除に失敗しました。ブラウザの保存設定を確認してください。',
      });
    }
  };

  return (
    <div
      className={
        compact
          ? 'bg-stone-50 p-3.5 rounded-2xl border border-stone-200 space-y-3'
          : 'bg-white p-5 rounded-2xl border border-stone-200 shadow-xs space-y-4'
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          {!compact && (
            <div className="w-9 h-9 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-center justify-center shrink-0">
              <SparklesIcon className="w-5 h-5" />
            </div>
          )}
          <div className="min-w-0">
            <h3 className={compact ? 'text-xs font-bold text-stone-900' : 'text-sm font-bold text-stone-900'}>
              Gemini API 設定（食事相談用）
            </h3>
            <p className="text-xs text-stone-500 mt-0.5 leading-relaxed">
              利用モデル: <strong className="font-bold text-stone-800">{GEMINI_MODEL_LABEL}</strong>（
              <code className="font-mono text-[11px]">{GEMINI_MODEL_ID}</code> 固定）
            </p>
            <p className="text-[11px] text-stone-500 mt-0.5 leading-relaxed">
              ※登録・相場再推定は無料枠で検索グラウンディング不可のため、現在はコピー方式で運用しています。
            </p>
          </div>
        </div>

        <span
          className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
            isConfigured
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-stone-100 text-stone-600 border-stone-200'
          }`}
        >
          {isConfigured && <CheckIcon className="w-3 h-3" />}
          <span>{isConfigured ? '設定済み' : '未設定'}</span>
        </span>
      </div>

      <p className="text-[11px] text-stone-600 leading-relaxed bg-amber-50/60 border border-amber-200/80 rounded-xl p-2.5">
        API キーはこの端末のブラウザ（<code className="font-mono">localStorage</code>）にのみ保存されます。
        バックアップ（JSON）・クラウド同期・DB 初期化の対象外です。
      </p>

      {/* 親フォーム（BottleFormModal 等）内への埋め込みでネスト <form> にならないよう div で構成 */}
      <div className="space-y-3">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={inputId} className="block text-xs font-bold text-stone-700">
              Gemini API キー
            </label>
            <button
              type="button"
              onClick={() => setShowApiKey((prev) => !prev)}
              className="min-h-touch px-2 text-[11px] font-semibold text-stone-500 hover:text-stone-800 rounded-lg transition"
            >
              {showApiKey ? '隠す' : '表示'}
            </button>
          </div>
          <input
            id={inputId}
            type={showApiKey ? 'text' : 'password'}
            autoComplete="off"
            spellCheck={false}
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                if (apiKeyInput.trim().length > 0) {
                  handleSave();
                }
              }
            }}
            placeholder="Google AI Studio の API キーを入力"
            className="w-full min-h-touch text-xs font-mono px-3 py-2.5 rounded-xl border border-stone-300 bg-white focus:outline-hidden focus:ring-2 focus:ring-stone-800"
          />
        </div>

        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`p-3 rounded-xl text-xs leading-relaxed border ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : 'bg-rose-50 text-rose-900 border-rose-200'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={isTesting || apiKeyInput.trim().length === 0}
            className="flex-1 min-w-[120px] min-h-touch py-2 px-3 bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition disabled:opacity-50"
          >
            {isTesting ? '接続確認中...' : '接続テスト'}
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={apiKeyInput.trim().length === 0}
            className="flex-1 min-w-[120px] min-h-touch py-2 px-3 bg-stone-900 hover:bg-stone-800 text-white font-bold text-xs rounded-xl transition disabled:opacity-50"
          >
            キーを保存
          </button>
          {isConfigured && (
            <button
              type="button"
              onClick={handleClear}
              className="min-h-touch py-2 px-3 bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-bold text-xs rounded-xl transition flex items-center justify-center gap-1.5"
            >
              <TrashIcon className="w-4 h-4 shrink-0" />
              <span>キーを削除</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
