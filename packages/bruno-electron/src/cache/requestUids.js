/**
 * we maintain a cache of request uids to ensure that we
 * preserve the same uid for a request even when the request
 * moves to a different location
 *
 * In the past, we used to generate unique ids based on the
 * pathname of the request, but we faced problems when implementing
 * functionality where the user can move the request to a different
 * location. In that case, the uid would change, and we would
 * lose the request's draft state if the user has made some changes
 */

const path = require('node:path');
const requestUids = new Map();
const exampleUids = new Map();
const { uuid } = require('../utils/common');

/**
 * Remembers across sessions which uid the request at a path had, so that whatever is stored under
 * that uid still belongs to the request after a restart. Set at startup, once the database is open.
 */
let uidStore = { findItemUid: () => undefined, moveItem: () => {} };

const setRequestUidStore = (store) => {
  uidStore = store;
};

const findStoredUid = (pathname) => {
  try {
    return uidStore.findItemUid(pathname);
  } catch (error) {
    console.error('Error looking up the stored uid of a request:', error);
  }
};

const getRequestUid = (pathname) => {
  let uid = requestUids.get(pathname);

  if (!uid) {
    uid = findStoredUid(pathname) || uuid();
    requestUids.set(pathname, uid);
  }

  return uid;
};

const moveRequestUid = (oldPathname, newPathname) => {
  const uid = requestUids.get(oldPathname);

  if (uid) {
    requestUids.delete(oldPathname);
    requestUids.set(newPathname, uid);
  }

  try {
    uidStore.moveItem(oldPathname, newPathname);
  } catch (error) {
    console.error('Error moving the stored uid of a request:', error);
  }
};

const deleteRequestUid = (pathname) => {
  requestUids.delete(pathname);
};

/**
 * Purges every cached uid (request + example) that lives under a collection's
 * root path. Called on collection removal so a later re add at the same path
 * (same deterministic collectionUid) starts from a clean slate instead of
 * inheriting uids tied to files that may no longer exist or mean something else.
 * A request whose timeline is still stored gets its uid back from the uid store.
 */
const clearRequestUidsForCollection = (collectionPath) => {
  const root = path.resolve(collectionPath);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;

  for (const key of requestUids.keys()) {
    if (key === root || key.startsWith(prefix)) {
      requestUids.delete(key);
    }
  }

  for (const key of exampleUids.keys()) {
    if (key === root || key.startsWith(prefix)) {
      exampleUids.delete(key);
    }
  }
};

const getExampleUid = (pathname, index) => {
  let uid = exampleUids.get(`${pathname}-${index}`);

  if (!uid) {
    uid = uuid();
    exampleUids.set(`${pathname}-${index}`, uid);
  }

  return uid;
};

/**
 * Syncs the example UID cache with the current state of examples being saved.
 * This ensures the cache stays consistent when examples are added, deleted, or reordered.
 *
 * @param {string} pathname - The file path of the request
 * @param {Array} examples - The examples array being saved (each with a uid property)
 */
const syncExampleUidsCache = (pathname, examples = []) => {
  // Clear all existing cache entries for this pathname
  for (const key of exampleUids.keys()) {
    if (key.startsWith(`${pathname}-`)) {
      exampleUids.delete(key);
    }
  }

  // Rebuild cache with current example UIDs at their new indices
  examples.forEach((example, index) => {
    if (example.uid) {
      exampleUids.set(`${pathname}-${index}`, example.uid);
    }
  });
};

module.exports = {
  setRequestUidStore,
  getRequestUid,
  moveRequestUid,
  deleteRequestUid,
  getExampleUid,
  syncExampleUidsCache,
  clearRequestUidsForCollection
};
