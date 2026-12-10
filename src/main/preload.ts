import { contextBridge, ipcRenderer } from 'electron';

/** The only surface the UI can use. Every call is validated again in the main process. */
const invoke = (channel: string, payload?: unknown) => ipcRenderer.invoke(channel, payload);
const listen = (channel: string, cb: (data: unknown) => void) => {
  const handler = (_e: unknown, data: unknown) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('forge', { invoke, listen });
