import React from 'react';
import { BottleGroup } from '../domain/sortAndGroup';
import { getGroupSelectionSummary } from '../domain/bulkOpen';
import { PhotoRecord } from '../types/sake';
import { BottleCard } from './BottleCard';

const EMPTY_SELECTED_IDS = new Set<string>();

export interface BottleGridProps {
  groups: BottleGroup[];
  primaryPhotoMap: ReadonlyMap<string, PhotoRecord>;
  onSelectGroup: (group: BottleGroup) => void;
  emptyMessage?: string;
  selectionMode?: boolean;
  selectedBottleIds?: ReadonlySet<string>;
}

export const BottleGrid: React.FC<BottleGridProps> = ({
  groups,
  primaryPhotoMap,
  onSelectGroup,
  emptyMessage = '該当するお酒がありません',
  selectionMode = false,
  selectedBottleIds = EMPTY_SELECTED_IDS,
}) => {
  if (groups.length === 0) {
    return (
      <div className="py-16 text-center text-stone-500">
        <p className="text-sm font-medium">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
      {groups.map((group) => {
        const photo = group.primaryPhotoId
          ? primaryPhotoMap.get(group.primaryPhotoId)
          : undefined;
        const selectionSummary = selectionMode
          ? getGroupSelectionSummary(group, selectedBottleIds)
          : undefined;
        return (
          <BottleCard
            key={group.groupKey}
            group={group}
            photo={photo}
            onClick={onSelectGroup}
            selectionMode={selectionMode}
            selectionSummary={selectionSummary}
          />
        );
      })}
    </div>
  );
};
