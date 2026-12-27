const fs = require('node:fs');
const path = require('node:path');

jest.mock('electron', () => {
  const mockUserData = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'bruno-attention-'));
  return {
    ipcMain: { handle: jest.fn(), on: jest.fn() },
    app: { getPath: () => mockUserData, getVersion: () => '1.0.0', on: jest.fn() }
  };
});

const mockGrpc = {
  startConnection: jest.fn(async () => {}),
  loadMethodsFromReflection: jest.fn(async () => []),
  sendMessage: jest.fn(),
  isConnectionActive: () => true
};
const mockWs = {
  startConnection: jest.fn(async () => {}),
  queueMessage: jest.fn(),
  sendMessage: jest.fn(),
  connectionStatus: jest.fn(() => 'connected')
};
jest.mock('@usebruno/requests', () => ({
  ...jest.requireActual('@usebruno/requests'),
  GrpcClient: jest.fn(() => mockGrpc),
  WsClient: jest.fn(() => mockWs)
}));

const { app, ipcMain } = require('electron');
const registerGrpcEventHandlers = require('../../src/ipc/network/grpc-event-handlers');
const { registerWsEventHandlers } = require('../../src/ipc/network/ws-event-handlers');
const { settle, setAttentionWindow } = require('../../src/utils/attention-mode');
const CollectionSecurityStore = require('../../src/store/collection-security');

const NOT_CONFIRMED = expect.stringMatching(/was not confirmed/);

describe('gRPC and WebSocket under attention mode', () => {
  let handlers;
  let questions;
  let decide;
  let collection;

  const mainWindow = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel, payload) => {
        if (channel !== 'main:attention-confirm') return;
        questions.push(payload);
        setImmediate(() => settle(payload.id, decide(payload)));
      }
    }
  };

  const invoke = (channel, ...args) => handlers.get(channel)({}, ...args);

  beforeAll(() => {
    setAttentionWindow(mainWindow);
    registerGrpcEventHandlers(mainWindow);
    registerWsEventHandlers(mainWindow);
    handlers = new Map(ipcMain.handle.mock.calls);
  });

  afterAll(() => fs.rmSync(app.getPath(), { recursive: true, force: true }));

  beforeEach(() => {
    jest.clearAllMocks();
    questions = [];
    decide = () => 'confirmar';
    const pathname = fs.mkdtempSync(path.join(app.getPath(), 'collection-'));
    fs.writeFileSync(path.join(pathname, 'bruno.json'), '{}');
    collection = {
      uid: path.basename(pathname),
      name: 'api',
      pathname,
      items: [],
      root: {},
      brunoConfig: { proxy: { disabled: true } },
      runtimeVariables: {},
      globalEnvironmentVariables: {}
    };
    new CollectionSecurityStore().setSecurityConfigForCollection(pathname, { attentionMode: true });
  });

  describe('gRPC', () => {
    const payload = () => ({
      request: {
        uid: 'grpc-1',
        type: 'grpc-request',
        request: {
          url: 'grpc://localhost:50051',
          method: '/hello.Greeter/SayHello',
          methodType: 'unary',
          headers: [{ name: 'x-meta', value: '1', enabled: true }],
          body: { mode: 'grpc', grpc: [{ name: 'message 1', content: '{"greeting":"hi"}' }] },
          auth: { mode: 'none' },
          vars: {}
        }
      },
      collection,
      runtimeVariables: {}
    });

    it('opens the call only when confirmed', async () => {
      decide = () => null;
      await expect(invoke('grpc:start-connection', payload()))
        .resolves.toEqual({ success: false, error: NOT_CONFIRMED, isNotConfirmed: true });
      expect(mockGrpc.startConnection).not.toHaveBeenCalled();
      expect(questions[0]).toMatchObject({
        url: 'grpc://localhost:50051',
        headers: [{ name: 'x-meta', value: '1' }],
        body: '{"greeting":"hi"}'
      });

      decide = () => 'confirmar';
      await expect(invoke('grpc:start-connection', payload())).resolves.toEqual({ success: true });
      expect(mockGrpc.startConnection).toHaveBeenCalledTimes(1);
    });

    it('asks for each message of an open stream', async () => {
      await invoke('grpc:start-connection', payload());
      decide = () => null;

      await expect(invoke('grpc:send-message', 'grpc-1', collection.uid, '{"greeting":"again"}'))
        .resolves.toEqual({ success: false, error: NOT_CONFIRMED });
      expect(questions[1].body).toContain('again');
      expect(mockGrpc.sendMessage).not.toHaveBeenCalled();
    });

    it('asks before server reflection', async () => {
      decide = () => null;

      await expect(invoke('grpc:load-methods-reflection', payload()))
        .resolves.toEqual({ success: false, error: NOT_CONFIRMED });
      expect(mockGrpc.loadMethodsFromReflection).not.toHaveBeenCalled();
    });
  });

  describe('WebSocket', () => {
    const item = () => ({
      uid: 'ws-1',
      type: 'ws-request',
      request: {
        url: 'ws://localhost:8081/ws',
        headers: [],
        body: { mode: 'ws', ws: [{ name: 'message 1', type: 'json', content: '{"n":1}' }] },
        auth: { mode: 'none' },
        vars: {}
      }
    });
    const connect = () =>
      invoke('renderer:ws:start-connection', {
        request: item(),
        collection,
        runtimeVariables: {},
        settings: { timeout: 0, keepAliveInterval: 0 },
        options: { connectOnly: true }
      });
    const queue = () =>
      invoke('renderer:ws:queue-message', { item: item(), collection, runtimeVariables: {}, selectedMessageIndex: 0 });

    it('connects only when confirmed', async () => {
      decide = () => null;
      await expect(connect()).resolves.toEqual({ success: false, error: NOT_CONFIRMED });
      expect(mockWs.startConnection).not.toHaveBeenCalled();

      decide = () => 'confirmar';
      await expect(connect()).resolves.toEqual({ success: true });
      expect(mockWs.startConnection).toHaveBeenCalledTimes(1);
    });

    it('asks for each message', async () => {
      decide = () => null;
      await expect(queue()).resolves.toEqual({ success: false, error: NOT_CONFIRMED });
      expect(mockWs.queueMessage).not.toHaveBeenCalled();
      expect(questions[0].body).toBe('{"n":1}');

      decide = () => 'confirmar';
      await expect(queue()).resolves.toEqual({ success: true });
      expect(mockWs.queueMessage).toHaveBeenCalledTimes(1);
    });

    it('does not leave a confirmed message queued for the next connection when this one closed', async () => {
      mockWs.connectionStatus.mockReturnValueOnce('disconnected');

      await expect(queue()).resolves.toMatchObject({ success: false });
      expect(mockWs.queueMessage).not.toHaveBeenCalled();
    });
  });
});
