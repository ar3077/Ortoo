// preload.js — what the page needs from Electron:
//  - the local path of a file picked in Send File (browsers never reveal it),
//    so the Deliveries panel can open a quick view of the copy that was sent;
//  - the folder picker for Settings > "Save received files to" (main.js), which
//    opens in front of the app window.
'use strict';

const { contextBridge, webUtils, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ortooHost', {
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
  // Resolves the chosen folder, or null if cancelled.
  pickFolder: (current) => ipcRenderer.invoke('pick-folder', typeof current === 'string' ? current : ''),
});
