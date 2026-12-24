// Gives the page one desktop feature: saving a document as a PDF file. Chromium's own PDF
// maker writes Bangla correctly, which PDF libraries inside the page cannot do.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('meetingmindDesktop', {
  /** Opens a "Save as" dialog and saves the HTML document as a PDF. Resolves to the path, or null if cancelled. */
  savePdf: (html, fileName) => ipcRenderer.invoke('meetingmind:save-pdf', String(html), String(fileName)),
});
