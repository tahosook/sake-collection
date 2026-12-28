import React, { useState, useEffect, useRef } from 'react';
import { PhotoRecord, SakeCategory } from '../types/sake';
import {
  MAX_GEMINI_BATCH_SIZE,
  buildGeminiConsultationPrompt,
  parseAndValidateGeminiInput,
  GeminiImportPayload,
  GeminiBatchValidationResult,
} from '../domain/geminiPrompt';
import { getTodayDateString } from '../domain/bottleUtils';
import { copyTextToClipboard } from '../utils/clipboard';
import { formatBottleFieldLabel } from '../utils/format';
import { CopyIcon, CheckIcon, SparklesIcon } from './Icons';

export interface GeminiConsultSectionProps {
  onImportPayload: (payload: GeminiImportPayload) => { skippedFields: string[] };
  onImportBatch?: (
    batchResult: GeminiBatchValidationResult,
    sourcePhotoId?: string | null
  ) => void;
  draftPhotos?: PhotoRecord[];
  primaryPhotoId?: string | null;
  photosBusy?: boolean;
  currentCategory?: SakeCategory;
  isEditing?: boolean;
  disabled?: boolean;
  onApiBusyChange?: (isBusy: boolean) => void;
}

/**
 * ボトル登録・編集時の Gemini 相談プロンプトコピー＆JSON 取り込みセクション
 *
 * 案 B（docs/gemini-proxy-design.md §6.2 / §7）ではコピー方式のみを提供し、
 * geminiApiService.ts からの実行・状態確認呼び出しは一切持たない。
 */
export const GeminiConsultSection: React.FC<GeminiConsultSectionProps> = ({
  onImportPayload,
  onImportBatch,
  currentCategory,
  isEditing = false,
  disabled = false,
}) => {
  const [isOpen, setIsOpen] = useState<boolean>(!isEditing);
  const [allowBatch, setAllowBatch] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [clipboardError, setClipboardError] = useState<string | null>(null);
  const [jsonText, setJsonText] = useState<string>('');
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [skippedFields, setSkippedFields] = useState<string[]>([]);
  const [lastImportedName, setLastImportedName] = useState<string | null>(null);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const effectiveAllowBatch = !isEditing && allowBatch;

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setIsOpen(!isEditing);
    if (isEditing) {
      setAllowBatch(false);
    }
  }, [isEditing]);

  const handleCopyPrompt = async () => {
    setClipboardError(null);
    const today = getTodayDateString();
    const prompt = buildGeminiConsultationPrompt({
      todayDate: today,
      allowBatch: effectiveAllowBatch,
    });

    if (copiedTimerRef.current !== null) {
      clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = null;
    }

    const didCopy = await copyTextToClipboard(prompt);
    if (didCopy) {
      setCopied(true);
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 3000);
    } else {
      setCopied(false);
      setClipboardError(
        'プロンプトの自動コピーに失敗しました。ブラウザのクリップボード権限をご確認のうえ、もう一度お試しください。'
      );
    }
  };

  const handleImport = () => {
    setErrors([]);
    setWarnings([]);
    setSkippedFields([]);
    setLastImportedName(null);

    const trimmed = jsonText.trim();
    if (!trimmed) {
      setErrors(['Gemini の回答から出力された JSON を貼り付けてください。']);
      return;
    }

    const todayDate = getTodayDateString();
    const result = parseAndValidateGeminiInput(trimmed, { todayDate });

    if (result.kind === 'batch') {
      if (isEditing) {
        setErrors([
          '複数銘柄の配列データは新規登録時のみ取り込めます。既存ボトルの編集では単一のお酒データを取り込んでください。',
        ]);
        return;
      }

      if (result.result.globalErrors.length > 0) {
        setErrors(result.result.globalErrors);
        return;
      }

      if (result.result.validCount === 0) {
        const itemErrors = result.result.items
          .filter((it): it is typeof it & { success: false } => !it.success)
          .flatMap((it) => it.errors.map((e) => `${it.index + 1}本目: ${e}`));
        setErrors([
          '登録可能なデータがありません。各要素の内容を確認してください。',
          ...result.result.globalWarnings,
          ...itemErrors,
        ]);
        return;
      }

      onImportBatch?.(result.result, null);
      setJsonText('');
      return;
    }

    if (!result.result.success) {
      setErrors(result.result.errors);
      return;
    }

    const res = onImportPayload(result.result.data);
    setLastImportedName(result.result.data.name);
    setWarnings(result.result.warnings);
    setSkippedFields(res.skippedFields);
    setJsonText('');
  };

  return (
    <div className="rounded-2xl border border-stone-200 bg-stone-50 overflow-hidden transition shadow-xs">
      {/* アコーディオンヘッダー */}
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full px-4 py-3 bg-stone-100 hover:bg-stone-200/80 flex items-center justify-between text-left transition"
      >
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-amber-100 text-amber-900 rounded-lg">
            <SparklesIcon className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-xs font-bold text-stone-900">
              Gemini 相談で自動入力（プロンプト・JSON取り込み）
            </h3>
            <p className="text-[11px] text-stone-500">
              {isEditing
                ? '写真からの再抽出用（解説・相場のみの再取得は各専用ボタンが軽量です）'
                : '写真から銘柄・スペック・4部構成解説・相場目安を抽出'}
            </p>
          </div>
        </div>
        <span className="text-xs font-bold text-stone-500">
          {isOpen ? '閉じる ▲' : '開く ▼'}
        </span>
      </button>

      {isOpen && (
        <div className="p-4 space-y-4 bg-white border-t border-stone-200">
          {/* 読み取り本数選択（新規時のみ） */}
          {!isEditing && (
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="読み取り対象の本数">
              <button
                type="button"
                disabled={disabled}
                aria-pressed={!allowBatch}
                onClick={() => {
                  setAllowBatch(false);
                  setCopied(false);
                }}
                className={`min-h-touch px-3 py-2 rounded-xl text-xs font-bold border transition ${
                  !allowBatch
                    ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                1本（標準）
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={allowBatch}
                onClick={() => {
                  setAllowBatch(true);
                  setCopied(false);
                }}
                className={`min-h-touch px-3 py-2 rounded-xl text-xs font-bold border transition ${
                  allowBatch
                    ? 'bg-stone-900 text-white border-stone-900 shadow-xs'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                複数本まとめて（最大{MAX_GEMINI_BATCH_SIZE}本）
              </button>
            </div>
          )}

          {/* 1. プロンプトコピー部 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-stone-800">
                ① プロンプトをコピーして Gemini に写真と送信
              </span>
              <span className="text-[11px] text-stone-500 shrink-0">
                種類は写真から自動判定
              </span>
            </div>

            {/* 背景写り込みへの注意表示（必須要件: コピーボタン直上） */}
            <p className="text-xs text-amber-800 bg-amber-50 p-2.5 rounded-xl border border-amber-200 leading-relaxed font-medium">
              ※Geminiに写真を添付する際は、部屋の様子や個人情報・反射の写り込みにご注意ください
            </p>

            <button
              type="button"
              disabled={disabled}
              onClick={handleCopyPrompt}
              className={`min-h-touch w-full py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition shadow-xs ${
                copied
                  ? 'bg-emerald-600 text-white'
                  : 'bg-stone-900 hover:bg-stone-800 text-white'
              }`}
            >
              {copied ? (
                <>
                  <CheckIcon className="w-4 h-4" />
                  <span>プロンプトをコピーしました！Geminiに写真と貼り付けてください</span>
                </>
              ) : (
                <>
                  <CopyIcon className="w-4 h-4" />
                  <span>相談プロンプトをコピー</span>
                </>
              )}
            </button>

            <p className="text-[11px] text-stone-500 leading-relaxed">
              {effectiveAllowBatch
                ? `※集合写真は${MAX_GEMINI_BATCH_SIZE}本以内を目安にしてください（7本以上は先頭${MAX_GEMINI_BATCH_SIZE}本のみ取り込み対象）。`
                : '※まずは正面ラベル1枚でOKです（読み取れない場合のみ裏ラベルを追加してください）。'}
            </p>

            {clipboardError && (
              <p className="p-2.5 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl font-medium">
                {clipboardError}
              </p>
            )}
          </div>

          <hr className="border-stone-100" />

          {/* 2. JSON取り込み部 */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-stone-800">
              ② Gemini が返した結果 JSON を貼り付けて取り込む
            </label>
            <textarea
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              disabled={disabled}
              placeholder={'```json\n{\n  "name": "銘柄名",\n  "category": "種類（自動判定）",\n  ...\n}\n```'}
              rows={4}
              className="w-full px-3 py-2 bg-stone-50 border border-stone-300 focus:border-stone-900 focus:bg-white rounded-xl text-xs font-mono outline-hidden transition"
            />

            <button
              type="button"
              disabled={disabled || !jsonText.trim()}
              onClick={handleImport}
              className="min-h-touch w-full py-2.5 px-4 bg-amber-500 hover:bg-amber-600 disabled:bg-stone-200 text-white disabled:text-stone-400 font-bold text-xs rounded-xl transition shadow-xs flex items-center justify-center gap-1.5"
            >
              <SparklesIcon className="w-4 h-4" />
              <span>結果JSONを取り込む</span>
            </button>
          </div>

          {/* 3. 取り込み結果フィードバック */}
          {errors.length > 0 && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl space-y-1 font-medium">
              <div className="font-bold">取り込みエラー（内容を確認して修正してください）:</div>
              <ul className="list-disc list-inside space-y-0.5">
                {errors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {lastImportedName && errors.length === 0 && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl space-y-1 font-medium">
              <div className="font-bold flex items-center gap-1.5">
                <CheckIcon className="w-4 h-4 text-emerald-600" />
                <span>「{lastImportedName}」の属性・解説・相場目安を取り込みました！</span>
              </div>
              <p className="text-[11px] text-emerald-700">
                下のフォームで取り込まれた内容を確認・必要に応じて修正してください。
              </p>
            </div>
          )}

          {(warnings.length > 0 || skippedFields.length > 0) && (
            <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl space-y-1.5 font-medium">
              {skippedFields.length > 0 && (
                <div>
                  <span className="font-bold block">手編集項目の上書き保護:</span>
                  <p className="text-[11px] text-amber-800">
                    ユーザーが手入力・編集済みの項目（
                    {skippedFields
                      .map((key) => formatBottleFieldLabel(key, currentCategory))
                      .join('、')}
                    ）は上書きせず保持しました。
                  </p>
                </div>
              )}
              {warnings.length > 0 && (
                <div>
                  <span className="font-bold block">取り込み時の注意事項・補正:</span>
                  <ul className="list-disc list-inside space-y-0.5 text-[11px] text-amber-800">
                    {warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
