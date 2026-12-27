import { getInheritedEnvironments, hasAttentionMode } from '@usebruno/common/utils';
import { findEnvironmentInCollection } from 'utils/collections';

/** The name of the environment that marks this one for Attention Mode: itself or one it inherits from. */
export const getMarkedBy = (environments, environment) => {
  if (!environment) return null;
  const { inheritedEnvironments } = getInheritedEnvironments({ environments, environment });
  return [...inheritedEnvironments, environment].findLast(({ variables }) => hasAttentionMode(variables))?.name ?? null;
};

export const describeEnvironment = (environmentName, markedBy) =>
  markedBy === environmentName ? `"${environmentName}"` : `"${environmentName}", which inherits from "${markedBy}"`;

/**
 * Says whether Attention Mode is on for a collection, and why. Only for display: the main process
 * reads the environment file and its own store to decide whether a request has to be confirmed.
 */
export const getAttentionMode = (collection) => {
  const isCollectionEnabled = collection?.securityConfig?.attentionMode === true;
  const activeEnvironment = collection && findEnvironmentInCollection(collection, collection.activeEnvironmentUid);
  const markedBy = getMarkedBy(collection?.environments, activeEnvironment);

  return {
    isEnabled: isCollectionEnabled || markedBy !== null,
    isCollectionEnabled,
    environmentName: markedBy === null ? null : activeEnvironment.name,
    markedBy
  };
};
