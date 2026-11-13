// preload.js — the one thing the page needs from Electron: the local path of
// a file picked in Send File (browsers never reveal it), so the Deliveries
// panel can open a quick view of the copy that was sent.
'use strict';

const { contextBridge, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ortooHost', {
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
});
