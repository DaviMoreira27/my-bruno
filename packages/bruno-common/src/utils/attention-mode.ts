import type { EnvironmentVariable } from './environment-variables';

/**
 * An environment is marked for Attention Mode by a disabled variable with this name and the value
 * "true". It is a variable, and not a field of its own, because every Bruno version reads and keeps
 * disabled variables in .bru, .yml and .json files, while a new field breaks the .bru parser of the
 * versions that do not know it.
 */
export const ATTENTION_MODE_VARIABLE = '__bruno_attention_mode';

export const isAttentionModeVariable = (variable?: EnvironmentVariable | null): boolean =>
  variable?.name === ATTENTION_MODE_VARIABLE;

/** Whether the variable is enabled is ignored: ticking it in another Bruno version must not turn the mode off. */
const isMark = (variable: EnvironmentVariable): boolean =>
  isAttentionModeVariable(variable) && String(variable.value).trim().toLowerCase() === 'true';

export const hasAttentionMode = (variables?: EnvironmentVariable[] | null): boolean => (variables || []).some(isMark);

export const withoutAttentionModeVariable = <T extends EnvironmentVariable>(variables?: T[] | null): T[] =>
  (variables || []).filter((variable) => !isAttentionModeVariable(variable));

/**
 * The mark goes first, so it stays in the same place when other variables are added or reordered.
 */
export const setAttentionMode = <T extends EnvironmentVariable>(variables: T[] | null | undefined, isEnabled: boolean) => {
  const others = withoutAttentionModeVariable(variables);
  if (!isEnabled) return others;
  return [{ name: ATTENTION_MODE_VARIABLE, value: 'true', type: 'text', enabled: false, secret: false }, ...others];
};

/**
 * Puts back the mark of the saved variables when the ones about to replace them lost it. The variables
 * table does not show the mark and a script can delete it, so neither may turn the mode off.
 */
export const keepAttentionMode = <T extends EnvironmentVariable>(variables: T[], savedVariables?: T[] | null): T[] => {
  const mark = savedVariables?.find(isMark);
  if (!mark || hasAttentionMode(variables)) return variables;
  return [mark, ...withoutAttentionModeVariable(variables)];
};
