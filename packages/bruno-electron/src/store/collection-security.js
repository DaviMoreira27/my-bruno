const _ = require('lodash');
const Store = require('electron-store');

class CollectionSecurityStore {
  constructor() {
    this.store = new Store({
      name: 'collection-security',
      clearInvalidConfig: true
    });
  }

  setSecurityConfigForCollection(collectionPathname, securityConfig) {
    const collections = this.store.get('collections') || [];
    const collection = _.find(collections, (c) => c.path === collectionPathname);
    // Each setting is saved on its own, so the ones not given keep their value
    const changes = _.omitBy(securityConfig, _.isUndefined);

    if (!collection) {
      collections.push({
        path: collectionPathname,
        securityConfig: changes
      });

      this.store.set('collections', collections);
      return;
    }

    collection.securityConfig = { ...collection.securityConfig, ...changes };
    this.store.set('collections', collections);
  }

  getSecurityConfigForCollection(collectionPathname) {
    const collections = this.store.get('collections') || [];
    const collection = _.find(collections, (c) => c.path === collectionPathname);
    return collection?.securityConfig || {};
  }

  // The sandbox mode is left out: trusting scripts with developer access is decided per location
  copyAttentionMode(fromPathname, toPathname) {
    const { attentionMode = false } = this.getSecurityConfigForCollection(fromPathname);
    this.setSecurityConfigForCollection(toPathname, { attentionMode });
  }
}

module.exports = CollectionSecurityStore;
