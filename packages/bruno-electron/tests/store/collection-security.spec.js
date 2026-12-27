jest.mock('electron-store', () => {
  return class InMemoryStore {
    data = {};
    get(key) {
      return this.data[key];
    }

    set(key, value) {
      this.data[key] = value;
    }
  };
});

const CollectionSecurityStore = require('../../src/store/collection-security');

describe('CollectionSecurityStore', () => {
  const collectionPath = '/collections/api';
  let store;

  beforeEach(() => {
    store = new CollectionSecurityStore();
  });

  it('keeps the other settings when one is saved', () => {
    store.setSecurityConfigForCollection(collectionPath, { jsSandboxMode: 'developer' });
    store.setSecurityConfigForCollection(collectionPath, { jsSandboxMode: undefined, attentionMode: true });

    expect(store.getSecurityConfigForCollection(collectionPath)).toEqual({ jsSandboxMode: 'developer', attentionMode: true });
  });

  it('copies Attention Mode, but not the sandbox mode, to a moved or cloned collection', () => {
    store.setSecurityConfigForCollection(collectionPath, { jsSandboxMode: 'developer', attentionMode: true });
    store.copyAttentionMode(collectionPath, '/collections/copy');

    expect(store.getSecurityConfigForCollection('/collections/copy')).toEqual({ attentionMode: true });
  });
});
