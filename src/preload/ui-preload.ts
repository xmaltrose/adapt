// Preload for the shell UI only. The Autodarts view has no preload at all.

import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { AdaptEventEnvelope } from '../shared/events';
import type { ModLogEntry } from '../shared/mods';
import { IPC, type AdaptUiApi, type FrameView, type UiState } from '../shared/ipc';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: AdaptUiApi = {
  getState: () => ipcRenderer.invoke(IPC.getState) as Promise<UiState>,
  getFrames: () => ipcRenderer.invoke(IPC.getFrames) as Promise<FrameView[]>,
  getEvents: () => ipcRenderer.invoke(IPC.getEvents) as Promise<AdaptEventEnvelope[]>,
  onEvents: (cb) => subscribe<AdaptEventEnvelope[]>(IPC.events, cb),
  copyParserFailures: () => ipcRenderer.invoke(IPC.copyParserFailures),
  getModLogs: () => ipcRenderer.invoke(IPC.getModLogs) as Promise<ModLogEntry[]>,
  onModLogs: (cb) => subscribe<ModLogEntry[]>(IPC.modLogs, cb),
  setModEnabled: (id, enabled) => ipcRenderer.invoke(IPC.modSetEnabled, id, enabled),
  setModSetting: (id, key, value) => ipcRenderer.invoke(IPC.modSetSetting, id, key, value),
  restartMod: (id) => ipcRenderer.invoke(IPC.modRestart, id),
  approveMod: (id) => ipcRenderer.invoke(IPC.modApprove, id),
  rescanMods: () => ipcRenderer.invoke(IPC.modsRescan),
  disableAllMods: () => ipcRenderer.invoke(IPC.modsDisableAll),
  openModFolder: (id) => ipcRenderer.invoke(IPC.modOpenFolder, id),
  runModAction: (id, action) => ipcRenderer.invoke(IPC.modAction, id, action),
  scanWled: () => ipcRenderer.invoke(IPC.wledScan),
  openDisplayWindow: (modId, displayId) => ipcRenderer.invoke(IPC.displayOpen, modId, displayId),
  openModPage: (modId, pageId) => ipcRenderer.invoke(IPC.modOpenPage, modId, pageId),
  installModPick: (kind) => ipcRenderer.invoke(IPC.modInstallPick, kind),
  installModPath: (p) => ipcRenderer.invoke(IPC.modInstallPath, p),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file as Parameters<typeof webUtils.getPathForFile>[0]);
    } catch {
      return '';
    }
  },
  uninstallMod: (id) => ipcRenderer.invoke(IPC.modUninstall, id),
  exportMod: (id) => ipcRenderer.invoke(IPC.modExport, id),
  createBackup: (parts) => ipcRenderer.invoke(IPC.backupCreate, parts),
  restoreBackupPick: () => ipcRenderer.invoke(IPC.backupRestorePick),
  closeDisplayWindow: (modId, displayId) => ipcRenderer.invoke(IPC.displayClose, modId, displayId),
  setDisplayWindowOption: (modId, displayId, option, value) => ipcRenderer.invoke(IPC.displayWindowOption, modId, displayId, option, value),
  copyDisplayUrl: (modId, displayId, lan) => ipcRenderer.invoke(IPC.displayCopyUrl, modId, displayId, lan),
  setDisplaySettings: (settings) => ipcRenderer.invoke(IPC.displaySettings, settings),
  newDisplayToken: () => ipcRenderer.invoke(IPC.displayNewToken),
  setSelf: (userId) => ipcRenderer.invoke(IPC.setSelf, userId),
  setDevTools: (on) => ipcRenderer.invoke(IPC.setDevTools, on),
  setStatsRefresh: (settings) => ipcRenderer.invoke(IPC.setStatsRefresh, settings),
  clearStats: () => ipcRenderer.invoke(IPC.clearStats),
  openUiKit: () => ipcRenderer.invoke(IPC.openUiKit),
  onState: (cb) => subscribe<UiState>(IPC.state, cb),
  onFrames: (cb) => subscribe<FrameView[]>(IPC.frames, cb),
  onFramesCleared: (cb) => subscribe<void>(IPC.framesCleared, () => cb()),
  onToast: (cb) => subscribe<string>(IPC.toast, cb),
  onSelectTab: (cb) => subscribe<string>(IPC.selectTab, cb),
  onInstallBusy: (cb) => subscribe<boolean>(IPC.installBusy, cb),
  setDrawer: (open) => ipcRenderer.invoke(IPC.setDrawer, open),
  setPillSize: (w, h) => ipcRenderer.send(IPC.setPillSize, w, h),
  setPillCorner: (corner) => ipcRenderer.invoke(IPC.setPillCorner, corner),
  startRecording: () => ipcRenderer.invoke(IPC.recStart),
  stopRecording: () => ipcRenderer.invoke(IPC.recStop),
  openFolder: (kind) => ipcRenderer.invoke(IPC.openFolder, kind),
  copyFrames: (req) => ipcRenderer.invoke(IPC.copyFrames, req),
  clearFrames: () => ipcRenderer.invoke(IPC.clearFrames),
  simulateFrontendUpdate: () => ipcRenderer.invoke(IPC.simulateUpdate),
  reenableMods: () => ipcRenderer.invoke(IPC.reenableMods),
  signOut: () => ipcRenderer.invoke(IPC.signOut),
  reloadAutodarts: () => ipcRenderer.invoke(IPC.reloadAutodarts),
  toggleFullscreen: () => ipcRenderer.invoke(IPC.toggleFullscreen),
  setKiosk: (on) => ipcRenderer.invoke(IPC.setKiosk, on),
  setStartup: (settings) => ipcRenderer.invoke(IPC.setStartup, settings),
  setSkipKeyring: (on) => ipcRenderer.invoke(IPC.setSkipKeyring, on),
  openLink: (text) => ipcRenderer.invoke(IPC.openLink, text),
  clipboardLink: () => ipcRenderer.invoke(IPC.clipboardLink),
  linkOffer: (action) => ipcRenderer.invoke(IPC.linkOffer, action),
  setClipboardLinks: (on) => ipcRenderer.invoke(IPC.setClipboardLinks, on),
  dismissNotice: () => ipcRenderer.invoke(IPC.dismissNotice),
  closeModPage: () => ipcRenderer.invoke(IPC.closeModPage),
  onFocusLink: (cb) => subscribe<void>(IPC.focusLink, () => cb()),
};

contextBridge.exposeInMainWorld('adapt', api);
