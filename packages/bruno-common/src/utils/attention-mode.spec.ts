import {
  ATTENTION_MODE_VARIABLE,
  hasAttentionMode,
  keepAttentionMode,
  setAttentionMode,
  withoutAttentionModeVariable
} from './attention-mode';

const host = { name: 'host', value: 'http://x', enabled: true, secret: false };

describe('attention mode variable', () => {
  it('marks and unmarks without touching the other variables', () => {
    const marked = setAttentionMode([host], true);

    expect(marked).toEqual([
      { name: ATTENTION_MODE_VARIABLE, value: 'true', type: 'text', enabled: false, secret: false },
      host
    ]);
    expect(setAttentionMode(marked, true)).toEqual(marked);
    expect(setAttentionMode(marked, false)).toEqual([host]);
    expect(withoutAttentionModeVariable(marked)).toEqual([host]);
  });

  it.each([
    ['a disabled "true"', { value: 'true', enabled: false }, true],
    ['an enabled "true"', { value: 'true', enabled: true }, true],
    ['a typed true', { value: true, enabled: false }, true],
    ['"false"', { value: 'false', enabled: true }, false],
    ['an empty value', { value: '', enabled: true }, false]
  ])('reads %s', (_, variable, expected) => {
    expect(hasAttentionMode([host, { name: ATTENTION_MODE_VARIABLE, ...variable }])).toBe(expected);
  });

  it('is off without variables', () => {
    expect(hasAttentionMode(undefined)).toBe(false);
    expect(hasAttentionMode([host])).toBe(false);
  });

  it('puts back a mark that is missing or was turned off, and leaves the rest alone', () => {
    const saved = setAttentionMode([host], true);

    expect(keepAttentionMode([host], saved)).toEqual(saved);
    expect(keepAttentionMode([host, { ...host, name: ATTENTION_MODE_VARIABLE, value: 'false' }], saved)).toEqual(saved);

    const reordered = [host, saved[0]] as typeof saved;
    expect(keepAttentionMode(reordered, saved)).toBe(reordered);

    const unmarked = [host];
    expect(keepAttentionMode(unmarked, [host])).toBe(unmarked);
  });
});
