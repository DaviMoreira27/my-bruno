const { ipcMain } = require('electron');
const { settle, refuseAll, setAttentionWindow } = require('../utils/attention-mode');

const respondToAttentionConfirm = (_event, { id, confirmation } = {}) => settle(id, confirmation);

const registerAttentionModeIpc = (mainWindow) => {
  setAttentionWindow(mainWindow);
  ipcMain.handle('renderer:attention-response', respondToAttentionConfirm);

  // A reload or crash takes the dialog with it, so whatever was waiting on it is not sent
  mainWindow.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) refuseAll();
  });
  mainWindow.webContents.on('render-process-gone', refuseAll);
  mainWindow.webContents.on('destroyed', refuseAll);
};

module.exports = { registerAttentionModeIpc };
