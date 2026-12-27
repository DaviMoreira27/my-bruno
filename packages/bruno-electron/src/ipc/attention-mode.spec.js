jest.mock('electron', () => ({ ipcMain: { handle: jest.fn() } }));
jest.mock('../store/collection-security', () =>
  jest.fn().mockImplementation(() => ({ getSecurityConfigForCollection: () => ({ attentionMode: true }) }))
);

const { ipcMain } = require('electron');
const { registerAttentionModeIpc } = require('./attention-mode');
const { confirmSend } = require('../utils/attention-mode');

const collection = { name: 'api', pathname: '/collections/api' };
const events = {};
const mainWindow = {
  isDestroyed: () => false,
  webContents: { send: jest.fn(), on: (name, handler) => (events[name] = handler) }
};

const questionSent = () => new Promise(setImmediate);

describe('attention mode ipc', () => {
  let respond;

  beforeAll(() => {
    registerAttentionModeIpc(mainWindow);
    respond = ipcMain.handle.mock.calls.find(([channel]) => channel === 'renderer:attention-response')[1];
  });

  it('settles the question the window answered', async () => {
    const promise = confirmSend(collection, { url: 'http://x' });
    await questionSent();
    respond({}, { id: mainWindow.webContents.send.mock.calls.at(-1)[1].id, confirmation: 'confirmar' });
    await expect(promise).resolves.toBe(true);
  });

  it('refuses what is pending when the window reloads, but not when a frame inside it loads', async () => {
    const promise = confirmSend(collection, { url: 'http://x' });
    await questionSent();

    events['did-start-navigation']({ isMainFrame: false, isSameDocument: false });
    respond({}, { id: 'unknown', confirmation: 'confirmar' });
    events['did-start-navigation']({ isMainFrame: true, isSameDocument: false });

    await expect(promise).resolves.toBe(false);
  });
});
