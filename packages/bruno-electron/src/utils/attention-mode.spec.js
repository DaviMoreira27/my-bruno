const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let mockSecurityConfig = {};

jest.mock('../store/collection-security', () =>
  jest.fn().mockImplementation(() => ({ getSecurityConfigForCollection: () => mockSecurityConfig }))
);

const attention = require('./attention-mode');

const window = { isDestroyed: () => false, webContents: { send: jest.fn() } };
const lastQuestion = () => window.webContents.send.mock.calls.filter(([channel]) => channel === 'main:attention-confirm').at(-1)?.[1];
const answer = (confirmation) => attention.settle(lastQuestion().id, confirmation);
const questionSent = () => new Promise(setImmediate);

describe('attention mode', () => {
  let collection;

  beforeEach(() => {
    window.webContents.send.mockClear();
    attention.setAttentionWindow(window);
    mockSecurityConfig = { attentionMode: true };
    collection = {
      name: 'api',
      pathname: fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-attention-')),
      environments: [{ uid: 'env-prod', name: 'production' }, { uid: 'env-local', name: 'local' }],
      activeEnvironmentUid: 'env-local'
    };
    fs.writeFileSync(path.join(collection.pathname, 'bruno.json'), '{}');
  });

  afterEach(() => {
    attention.refuseAll();
    fs.rmSync(collection.pathname, { recursive: true, force: true });
  });

  it('lets a request through without asking when the mode is off', async () => {
    mockSecurityConfig = {};

    await expect(attention.confirmSend(collection, { url: 'http://x' })).resolves.toBe(true);
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it('sends what is about to leave to the window', async () => {
    attention.confirmSend(collection, {
      method: 'post',
      url: 'http://x',
      headers: { 'a': 1, 'content-type': false, 'b': ['x', 'y'] },
      body: { n: 1 }
    });
    await questionSent();

    expect(lastQuestion()).toMatchObject({
      method: 'POST',
      url: 'http://x',
      headers: [{ name: 'a', value: '1' }, { name: 'b', value: 'x, y' }],
      body: '{\n  "n": 1\n}'
    });
  });

  it('confirms only with the exact word', async () => {
    const accepted = attention.confirmSend(collection, { url: 'http://x' });
    await questionSent();
    answer('confirmar');
    await expect(accepted).resolves.toBe(true);

    const refused = attention.confirmSend(collection, { url: 'http://x' });
    await questionSent();
    answer('Confirmar ');
    await expect(refused).resolves.toBe(false);
  });

  it('answers each of several pending questions on its own', async () => {
    const first = attention.confirmSend(collection, { url: 'http://first' });
    await questionSent();
    const { id: firstId } = lastQuestion();
    const second = attention.confirmSend(collection, { url: 'http://second' });
    await questionSent();

    answer('confirmar');
    await expect(second).resolves.toBe(true);
    attention.settle(firstId, null);
    await expect(first).resolves.toBe(false);
  });

  it('refuses when there is no window to ask', async () => {
    attention.setAttentionWindow(null);
    await expect(attention.confirmSend(collection, { url: 'http://x' })).resolves.toBe(false);
  });

  it('takes the question back when the request is cancelled', async () => {
    const controller = new AbortController();
    const promise = attention.assertConfirmed(collection, { url: 'http://x', signal: controller.signal });
    await questionSent();
    const { id } = lastQuestion();
    controller.abort();

    await expect(promise).rejects.toMatchObject({ __CANCEL__: true });
    expect(window.webContents.send).toHaveBeenLastCalledWith('main:attention-confirm-withdrawn', { id });
  });

  it('reads the signal of the request when the script sends, not when the gate is created', async () => {
    const request = {};
    const beforeSend = attention.createBeforeSend(collection, request);
    request.signal = AbortSignal.abort();

    await expect(beforeSend({ url: 'http://x' })).rejects.toMatchObject({ __CANCEL__: true });
    expect(window.webContents.send).not.toHaveBeenCalled();
  });

  it('asks for the messages of a connection opened under the mode', async () => {
    attention.rememberConnection('req-1', collection, { kind: 'ws', method: 'message', url: 'ws://x' });
    const promise = attention.confirmMessage('req-1', 'hello');
    await questionSent();

    expect(lastQuestion()).toMatchObject({ url: 'ws://x', body: 'hello' });
    answer(null);
    await expect(promise).resolves.toBe(false);
  });

  describe('marked environments', () => {
    const mark = { name: '__bruno_attention_mode', value: 'true', enabled: false };
    const writeEnvironment = (name, content) => {
      const directory = path.join(collection.pathname, 'environments');
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(path.join(directory, `${name}.bru`), content);
    };
    const activate = (activeEnvironmentUid) => ({ ...collection, activeEnvironmentUid });

    beforeEach(() => {
      mockSecurityConfig = {};
      collection.environments = [
        { uid: 'env-prod', name: 'production', variables: [] },
        { uid: 'env-local', name: 'local', variables: [] }
      ];
      writeEnvironment('production', 'vars {\n  ~__bruno_attention_mode: true\n}\n');
      writeEnvironment('local', 'vars {\n  host: x\n}\n');
    });

    it('asks only while the marked environment is active', async () => {
      attention.confirmSend(activate('env-prod'), { url: 'http://x' });
      await questionSent();
      expect(lastQuestion()).toMatchObject({ environmentName: 'production', markedBy: 'production' });

      await expect(attention.isAttentionModeEnabled(activate('env-local'))).resolves.toBe(false);
      await expect(attention.isAttentionModeEnabled(activate(null))).resolves.toBe(false);
    });

    it('follows the file, not the copy the renderer has', async () => {
      writeEnvironment('production', 'vars {\n  host: x\n}\n');
      collection.environments[0].variables = [mark];
      await expect(attention.isAttentionModeEnabled(activate('env-prod'))).resolves.toBe(false);

      writeEnvironment('production', 'vars {\n  __bruno_attention_mode: true\n}\n');
      collection.environments[0].variables = [];
      await expect(attention.isAttentionModeEnabled(activate('env-prod'))).resolves.toBe(true);
    });

    it('uses the renderer copy while the file is not there', async () => {
      fs.rmSync(path.join(collection.pathname, 'environments'), { recursive: true });
      collection.environments[0].variables = [mark];
      await expect(attention.isAttentionModeEnabled(activate('env-prod'))).resolves.toBe(true);
    });

    it('asks when the file has the mark but cannot be parsed', async () => {
      writeEnvironment('production', '<<<<<<< HEAD\nvars {\n  ~__bruno_attention_mode: true\n}\n');
      await expect(attention.isAttentionModeEnabled(activate('env-prod'))).resolves.toBe(true);
    });

    it('asks because of an inherited environment, and survives a cycle', async () => {
      writeEnvironment('local', 'extends: production\nvars {\n  host: x\n}\n');
      attention.confirmSend(activate('env-local'), { url: 'http://x' });
      await questionSent();
      expect(lastQuestion()).toMatchObject({ environmentName: 'local', markedBy: 'production' });

      writeEnvironment('production', 'extends: local\nvars {\n  host: x\n}\n');
      await expect(attention.isAttentionModeEnabled(activate('env-local'))).resolves.toBe(false);
    });
  });
});
