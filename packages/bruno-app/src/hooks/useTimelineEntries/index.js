import { useCallback, useMemo } from 'react';
import usePagedEntries from 'hooks/usePagedEntries';
import { TIMELINE_ENTRIES_PER_REQUEST, getTimelineEntry, listTimelineEntries } from 'utils/request-logs';

const useTimelineEntries = ({ collectionUid, itemUid, pageLength, enabled = true }) => {
  const list = useCallback((page) => listTimelineEntries({ collectionUid, itemUid }, page), [collectionUid, itemUid]);
  const get = useCallback((requestUid) => getTimelineEntry({ collectionUid, itemUid }, requestUid), [collectionUid, itemUid]);
  const { rows, ...paging } = usePagedEntries({ list, get, enabled, pageLength });
  // A new entry evicts the oldest one from the store without announcing it.
  const keptRows = useMemo(() => rows?.slice(0, TIMELINE_ENTRIES_PER_REQUEST), [rows]);
  return { rows: keptRows, ...paging };
};

export default useTimelineEntries;
