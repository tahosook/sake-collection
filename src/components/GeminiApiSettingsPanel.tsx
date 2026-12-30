import React, { useState } from 'react';
import {
  GEMINI_MODEL_ID,
  GEMINI_MODEL_LABEL,
} from '../storage/geminiSettingsStorage';
import {
  type GeminiProxyStatusResult,
  fetchGeminiProxyStatus,
} from '../services/geminiApiService';
import { CheckIcon, SparklesIcon } from './Icons';

export interface GeminiApiSettingsPanelProps {
  idPrefix?: string;
  compact?: boolean;
}

export const GeminiApiSettingsPanel: React.FC<GeminiApiSettingsPanelProps> = ({
  idPrefix = 'gemini-api',
  compact = false,
}) => {
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [status, setStatus] = useState<GeminiProxyStatusResult | null>(null);

  const handleCheckStatus = async () => {
    if (isChecking) return;
    setIsChecking(true);
    try {
      const res = await fetchGeminiProxyStatus();
      setStatus(res);
    } finally {
      setIsChecking(false);
    }
  };

  const freeEnabled =
    status !== null &&
    status.ok &&
    (status.tiers?.freeConfigured ?? status.enabledActions.includes('food_pairing'));

  const paidRefPriceEnabled =
    status !== null &&
    status.ok &&
    status.enabledActions.includes('reference_price');

  const paidRegistrationEnabled =
    status !== null &&
    status.ok &&
    status.enabledActions.includes('bottle_registration');

  const paidEnabled =
    status !== null &&
    status.ok &&
    (status.tiers?.paidGroundedEnabled ?? (paidRefPriceEnabled || paidRegistrationEnabled));

  const badgeClass =
    status === null
      ? 'bg-stone-100 text-stone-600 border-stone-200'
      : status.ok
        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
        : 'bg-amber-50 text-amber-900 border-amber-200';

  const badgeText =
    status === null
      ? '未確認'
      : status.ok
        ? freeEnabled && paidEnabled
          ? '利用可能'
          : '一部利用可能'
        : status.reason === 'unconfigured'
          ? '未設定'
          : status.reason === 'offline'
            ? 'オフライン'
            : '利用不可';

  return (
    <div
      id={`${idPrefix}-status-card`}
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
            <h3
              className={
                compact ? 'text-xs font-bold text-stone-900' : 'text-sm font-bold text-stone-900'
              }
            >
              Gemini API 連携ステータス
            </h3>
            <p className="text-xs text-stone-500 mt-0.5 leading-relaxed">
              利用モデル:{' '}
              <strong className="font-bold text-stone-800">{GEMINI_MODEL_LABEL}</strong>（
              <code className="font-mono text-[11px]">{GEMINI_MODEL_ID}</code> 固定）
            </p>
            <p className="text-[11px] text-stone-500 mt-0.5 leading-relaxed">
              認証済みサーバー経由（Cloudflare Pages Functions）で無料枠（食事相談）と有料枠・Web 検索（相場再推定／登録）を分離して利用します。説明修正（URL 指定）はコピー方式専用です。
            </p>
          </div>
        </div>

        <span
          className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border ${badgeClass}`}
        >
          {status?.ok && <CheckIcon className="w-3 h-3" />}
          <span>{badgeText}</span>
        </span>
      </div>

      {/* 2 系統の稼働状態表示 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
        <div className="p-3 rounded-xl border border-stone-200 bg-stone-50 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-stone-800">無料枠（食事相談）</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                status === null
                  ? 'bg-white text-stone-500 border-stone-200'
                  : freeEnabled
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-amber-50 text-amber-900 border-amber-200'
              }`}
            >
              {status === null ? '未確認' : freeEnabled ? '利用可能' : '未設定'}
            </span>
          </div>
          <p className="text-[11px] text-stone-500">
            Web 検索なし・無料枠キーで動作
          </p>
        </div>

        <div className="p-3 rounded-xl border border-stone-200 bg-stone-50 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-stone-800">有料枠・Web 検索</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                status === null
                  ? 'bg-white text-stone-500 border-stone-200'
                  : paidEnabled
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-stone-100 text-stone-600 border-stone-300'
              }`}
            >
              {status === null ? '未確認' : paidEnabled ? '利用可能' : '無効 / 未設定'}
            </span>
          </div>
          <p className="text-[11px] text-stone-500">
            相場再推定（有効化時に API 可）／登録 UI は順次対応
          </p>
        </div>
      </div>

      <p className="text-[11px] text-stone-600 leading-relaxed bg-stone-50 border border-stone-200 rounded-xl p-2.5">
        API キー（無料枠・有料枠とも）はサーバー側の非公開設定（Production Secrets）でのみ別プロジェクト管理され、この端末のブラウザ（<code className="font-mono">localStorage</code> / IndexedDB）やバックアップには一切保存されません。
      </p>

      {status && (
        <div
          role={status.ok ? 'status' : 'alert'}
          className={`p-3 rounded-xl text-xs leading-relaxed border ${
            status.ok
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-amber-50 text-amber-950 border-amber-200'
          }`}
        >
          {status.ok
            ? `接続確認に成功しました（${GEMINI_MODEL_LABEL} / ${status.modelId}・有効機能: ${
                status.enabledActions.length > 0 ? status.enabledActions.join(', ') : 'なし'
              }）。`
            : status.message}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleCheckStatus}
          disabled={isChecking}
          className="min-h-touch py-2 px-4 bg-stone-100 hover:bg-stone-200 text-stone-800 border border-stone-300 font-bold text-xs rounded-xl transition disabled:opacity-50"
        >
          {isChecking ? '接続状態を確認中...' : '接続状態を確認'}
        </button>
      </div>
    </div>
  );
};
