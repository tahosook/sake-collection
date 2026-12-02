import { useState, useMemo, useCallback } from 'react';
import { BottleRecord, BottleStatus } from '../types/sake';
import { BottleGroup } from '../domain/sortAndGroup';
import {
  BulkOpenResult,
  isBottleBulkOpenEligible,
  resolveSelectedBottlesForPreview,
  sanitizeSelectedBottleIds,
  selectAllEligibleBottles,
  toggleBottleSelection,
  toggleGroupUnopenedSelection,
} from '../domain/bulkOpen';

export interface UseBulkOpenSelectionOptions {
  bottles: BottleRecord[];
  inventoryBottles: BottleRecord[];
  filteredInventoryBottles: BottleRecord[];
  inventoryStatusFilter: BottleStatus | 'all';
  onInventoryStatusFilterChange: (status: BottleStatus | 'all') => void;
  onBulkOpenBottles: (
    bottleIds: string[],
    openedDate?: string | null
  ) => Promise<BulkOpenResult>;
  onBeforeEnterSelectionMode: () => void;
  onAfterExitSelectionMode: () => void;
}

export interface UseBulkOpenSelectionReturn {
  isSelectionMode: boolean;
  isBulkOpenConfirmOpen: boolean;
  setIsBulkOpenConfirmOpen: (open: boolean) => void;
  bulkOpenNotice: string | null;
  dismissBulkOpenNotice: () => void;
  hasUnopenedInInventory: boolean;
  effectiveSelectedBottleIds: Set<string>;
  selectedBottlesForPreview: BottleRecord[];
  visibleUnopenedCount: number;
  enterSelectionMode: () => void;
  exitSelectionMode: (options?: { restoreStatusFilter?: boolean }) => void;
  clearPreviousStatusFilter: () => void;
  selectAllVisibleUnopened: () => void;
  clearSelection: () => void;
  toggleBottle: (bottle: BottleRecord) => void;
  toggleGroupUnopened: (group: BottleGroup) => void;
  confirmBulkOpen: (openedDate: string | null) => Promise<void>;
}

/**
 * まとめて開封（選択モード）の状態管理と選択操作を提供するカスタムフック
 */
export function useBulkOpenSelection({
  bottles,
  inventoryBottles,
  filteredInventoryBottles,
  inventoryStatusFilter,
  onInventoryStatusFilterChange,
  onBulkOpenBottles,
  onBeforeEnterSelectionMode,
  onAfterExitSelectionMode,
}: UseBulkOpenSelectionOptions): UseBulkOpenSelectionReturn {
  const [isSelectionMode, setIsSelectionMode] = useState<boolean>(false);
  const [selectedBottleIds, setSelectedBottleIds] = useState<Set<string>>(() => new Set());
  const [isBulkOpenConfirmOpen, setIsBulkOpenConfirmOpen] = useState<boolean>(false);
  const [previousStatusFilterBeforeSelection, setPreviousStatusFilterBeforeSelection] = useState<
    BottleStatus | 'all' | null
  >(null);
  const [bulkOpenNotice, setBulkOpenNotice] = useState<string | null>(null);

  const hasUnopenedInInventory = useMemo(
    () => inventoryBottles.some(isBottleBulkOpenEligible),
    [inventoryBottles]
  );

  const effectiveSelectedBottleIds = useMemo(
    () => sanitizeSelectedBottleIds(selectedBottleIds, bottles),
    [selectedBottleIds, bottles]
  );

  const selectedBottlesForPreview = useMemo(
    () => resolveSelectedBottlesForPreview(bottles, effectiveSelectedBottleIds),
    [bottles, effectiveSelectedBottleIds]
  );

  const visibleUnopenedCount = useMemo(
    () => filteredInventoryBottles.filter(isBottleBulkOpenEligible).length,
    [filteredInventoryBottles]
  );

  const enterSelectionMode = useCallback(() => {
    if (!hasUnopenedInInventory) return;
    setBulkOpenNotice(null);
    onBeforeEnterSelectionMode();
    setSelectedBottleIds(new Set());
    if (inventoryStatusFilter === 'opened') {
      setPreviousStatusFilterBeforeSelection('opened');
      onInventoryStatusFilterChange('unopened');
    } else {
      setPreviousStatusFilterBeforeSelection(null);
    }
    setIsSelectionMode(true);
  }, [
    hasUnopenedInInventory,
    inventoryStatusFilter,
    onBeforeEnterSelectionMode,
    onInventoryStatusFilterChange,
  ]);

  const exitSelectionMode = useCallback(
    (options: { restoreStatusFilter?: boolean } = {}) => {
      setIsSelectionMode(false);
      setSelectedBottleIds(new Set());
      setIsBulkOpenConfirmOpen(false);
      onAfterExitSelectionMode();
      if (options.restoreStatusFilter && previousStatusFilterBeforeSelection !== null) {
        onInventoryStatusFilterChange(previousStatusFilterBeforeSelection);
      }
      setPreviousStatusFilterBeforeSelection(null);
    },
    [onAfterExitSelectionMode, onInventoryStatusFilterChange, previousStatusFilterBeforeSelection]
  );

  const clearPreviousStatusFilter = useCallback(() => {
    setPreviousStatusFilterBeforeSelection(null);
  }, []);

  const selectAllVisibleUnopened = useCallback(() => {
    setSelectedBottleIds((prev) => selectAllEligibleBottles(prev, filteredInventoryBottles));
  }, [filteredInventoryBottles]);

  const clearSelection = useCallback(() => {
    setSelectedBottleIds(new Set());
  }, []);

  const toggleBottle = useCallback((bottle: BottleRecord) => {
    setSelectedBottleIds((prev) => toggleBottleSelection(prev, bottle));
  }, []);

  const toggleGroupUnopened = useCallback((group: BottleGroup) => {
    setSelectedBottleIds((prev) => toggleGroupUnopenedSelection(prev, group));
  }, []);

  const confirmBulkOpen = useCallback(
    async (openedDate: string | null) => {
      const targetIds = selectedBottlesForPreview.map((b) => b.id);
      const result = await onBulkOpenBottles(targetIds, openedDate);
      const updatedCount = result.updatedBottles.length;
      exitSelectionMode({ restoreStatusFilter: true });
      if (updatedCount > 0) {
        setBulkOpenNotice(
          `${updatedCount}本を開封済みに変更しました（開封日: ${openedDate ?? '未設定'}）`
        );
      } else {
        setBulkOpenNotice('対象となる未開封のボトルがありませんでした');
      }
    },
    [exitSelectionMode, onBulkOpenBottles, selectedBottlesForPreview]
  );

  const dismissBulkOpenNotice = useCallback(() => {
    setBulkOpenNotice(null);
  }, []);

  return {
    isSelectionMode,
    isBulkOpenConfirmOpen,
    setIsBulkOpenConfirmOpen,
    bulkOpenNotice,
    dismissBulkOpenNotice,
    hasUnopenedInInventory,
    effectiveSelectedBottleIds,
    selectedBottlesForPreview,
    visibleUnopenedCount,
    enterSelectionMode,
    exitSelectionMode,
    clearPreviousStatusFilter,
    selectAllVisibleUnopened,
    clearSelection,
    toggleBottle,
    toggleGroupUnopened,
    confirmBulkOpen,
  };
}
