import { describeEnvironment, getAttentionMode } from './attention-mode';

const mark = { name: '__bruno_attention_mode', value: 'true', enabled: false };

const collectionWith = ({ attentionMode, activeEnvironmentUid = null } = {}) => ({
  securityConfig: { attentionMode },
  activeEnvironmentUid,
  environments: [
    { uid: 'env-prod', name: 'production', variables: [mark] },
    { uid: 'env-eu', name: 'production-eu', variables: [], extends: 'production' },
    { uid: 'env-local', name: 'local', variables: [] }
  ]
});

describe('getAttentionMode', () => {
  it('is off without the collection switch and without a marked environment', () => {
    expect(getAttentionMode(collectionWith()).isEnabled).toBe(false);
    expect(getAttentionMode(collectionWith({ activeEnvironmentUid: 'env-local' })).isEnabled).toBe(false);
    expect(getAttentionMode(undefined).isEnabled).toBe(false);
  });

  it('is on because of the collection switch', () => {
    expect(getAttentionMode(collectionWith({ attentionMode: true })))
      .toEqual({ isEnabled: true, isCollectionEnabled: true, environmentName: null, markedBy: null });
  });

  it('is on because of the active environment or one it inherits from', () => {
    expect(getAttentionMode(collectionWith({ activeEnvironmentUid: 'env-prod' })))
      .toEqual({ isEnabled: true, isCollectionEnabled: false, environmentName: 'production', markedBy: 'production' });
    expect(getAttentionMode(collectionWith({ activeEnvironmentUid: 'env-eu' })))
      .toEqual({ isEnabled: true, isCollectionEnabled: false, environmentName: 'production-eu', markedBy: 'production' });
  });
});

describe('describeEnvironment', () => {
  it('names the parent only when it is the one marked', () => {
    expect(describeEnvironment('production', 'production')).toBe('"production"');
    expect(describeEnvironment('production-eu', 'production')).toBe('"production-eu", which inherits from "production"');
  });
});
