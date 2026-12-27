const fs = require('node:fs');
const path = require('node:path');

jest.mock('electron', () => {
  const mockUserData = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'bruno-attention-'));
  return {
    ipcMain: { handle: jest.fn(), on: jest.fn(), emit: jest.fn() },
    app: { getPath: () => mockUserData, getVersion: () => '1.0.0', on: jest.fn() },
    dialog: {},
    BrowserWindow: { getAllWindows: () => [] }
  };
});

let mockCollectionPath;
jest.mock('../../src/app/collection-watcher', () => ({ getAllWatcherPaths: () => [mockCollectionPath] }));
jest.mock('../../src/utils/constants', () => ({ REQUEST_TYPES: [] }));

const { app, ipcMain } = require('electron');
const { parseEnvironment } = require('@usebruno/filestore');
const { hasAttentionMode } = require('@usebruno/common/utils');
const registerCollectionsIpc = require('../../src/ipc/collection');

const unmarked = {
  bru: 'vars {\n  host: x\n}\nvars:secret [\n  token\n]\n',
  yml: 'name: production\nvariables:\n  - name: host\n    value: x\n  - secret: true\n    name: token\n'
};

afterAll(() => fs.rmSync(app.getPath(), { recursive: true, force: true }));

describe.each(['bru', 'yml'])('Attention Mode in a .%s environment file', (format) => {
  const environmentPath = (name) => path.join(mockCollectionPath, 'environments', `${name}.${format}`);
  const read = (name) => fs.readFileSync(environmentPath(name), 'utf8');
  const isMarked = (name) => hasAttentionMode(parseEnvironment(read(name), { format }).variables);
  const invoke = (channel, ...args) =>
    ipcMain.handle.mock.calls.find(([name]) => name === channel)[1]({}, mockCollectionPath, ...args);

  beforeAll(() => {
    if (!ipcMain.handle.mock.calls.length) registerCollectionsIpc({ webContents: { send: jest.fn() }, on: jest.fn() }, {});
  });

  beforeEach(() => {
    mockCollectionPath = fs.mkdtempSync(path.join(app.getPath(), 'collection-'));
    if (format === 'bru') {
      fs.writeFileSync(path.join(mockCollectionPath, 'bruno.json'), '{"version":"1","name":"api","type":"collection"}');
    } else {
      fs.writeFileSync(path.join(mockCollectionPath, 'opencollection.yml'), 'opencollection: 1.0.0\ninfo:\n  name: api\n');
    }
    fs.mkdirSync(path.join(mockCollectionPath, 'environments'));
    fs.writeFileSync(environmentPath('production'), unmarked[format]);
  });

  afterEach(() => fs.rmSync(mockCollectionPath, { recursive: true, force: true }));

  it('marks the environment and gives back the same file when unmarked', async () => {
    await invoke('renderer:save-environment-attention-mode', 'production', true);
    expect(isMarked('production')).toBe(true);

    await invoke('renderer:save-environment-attention-mode', 'production', false);
    expect(read('production')).toBe(unmarked[format]);
  });

  it('keeps the mark when the variables are saved from a copy without it', async () => {
    await invoke('renderer:save-environment-attention-mode', 'production', true);
    await invoke('renderer:save-environment', {
      name: 'production',
      variables: [{ name: 'host', value: 'y', type: 'text', enabled: true, secret: false }]
    });

    expect(isMarked('production')).toBe(true);
    expect(read('production')).toContain('y');
  });

  it('keeps the mark through a rename and into a copy', async () => {
    await invoke('renderer:save-environment-attention-mode', 'production', true);
    const { variables } = parseEnvironment(read('production'), { format });

    await invoke('renderer:create-environment', 'copy', variables);
    await invoke('renderer:rename-environment', 'production', 'live');

    expect(isMarked('copy')).toBe(true);
    expect(isMarked('live')).toBe(true);
  });

  it('keeps the mark when the parent or the color changes', async () => {
    await invoke('renderer:save-environment-attention-mode', 'production', true);
    await invoke('renderer:save-environment-extends', 'production', 'base');
    await invoke('renderer:update-environment-color', 'production', '#ff0000');

    expect(isMarked('production')).toBe(true);
  });
});
