const { app, BrowserWindow, ipcMain, screen } = require('electron');
const fs = require('fs');
const path = require('path');

let mainWindow = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  const defaults = { width: 1320, height: 860, isMaximized: false };
  try {
    const raw = fs.readFileSync(getWindowStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    const width = Math.max(1024, Number(parsed.width) || defaults.width);
    const height = Math.max(700, Number(parsed.height) || defaults.height);
    const state = {
      width,
      height,
      x: typeof parsed.x === 'number' ? parsed.x : undefined,
      y: typeof parsed.y === 'number' ? parsed.y : undefined,
      isMaximized: Boolean(parsed.isMaximized),
    };

    if (typeof state.x === 'number' && typeof state.y === 'number') {
      const display = screen.getDisplayMatching({
        x: state.x,
        y: state.y,
        width: state.width,
        height: state.height,
      });
      const area = display.workArea;
      const visibleX = state.x + 80 > area.x && state.x < area.x + area.width - 80;
      const visibleY = state.y + 40 > area.y && state.y < area.y + area.height - 40;
      if (!visibleX || !visibleY) {
        delete state.x;
        delete state.y;
      }
    }
    return state;
  } catch {
    return defaults;
  }
}

function saveWindowState(win) {
  if (!win || win.isDestroyed()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      getWindowStatePath(),
      JSON.stringify({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        isMaximized,
      }),
      'utf8',
    );
  } catch {
    // Pencere konumu yazılamazsa sessiz geç
  }
}

function isAllowedNavigation(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (process.env.VITE_DEV_SERVER_URL) {
      const devOrigin = new URL(process.env.VITE_DEV_SERVER_URL).origin;
      return parsed.origin === devOrigin;
    }
    return parsed.protocol === 'file:';
  } catch {
    return false;
  }
}

function loadAppEntry(win) {
  if (process.env.VITE_DEV_SERVER_URL) {
    return win.loadURL(process.env.VITE_DEV_SERVER_URL);
  }
  return win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

function createWindow() {
  const state = loadWindowState();
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1024,
    minHeight: 700,
    title: 'Tech City — Kalite Kontrol İstasyonu',
    backgroundColor: '#f6f8fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  if (state.isMaximized) {
    win.maximize();
  }

  let saveTimer = null;
  const scheduleSave = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveWindowState(win), 250);
  };
  win.on('resize', scheduleSave);
  win.on('move', scheduleSave);
  win.on('close', () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveWindowState(win);
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    const html = `<!doctype html><html lang="tr"><head><meta charset="utf-8"/><title>Yükleme Hatası</title></head>
      <body style="font-family:Inter,system-ui,sans-serif;background:#f6f8fb;color:#0f172a;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;">
        <div style="max-width:440px;background:#fff;border:1px solid #eaecf0;border-top:3px solid #1d4ed8;border-radius:8px;padding:24px;">
          <h1 style="margin:0 0 8px;font-size:17px;">Uygulama Arayüzü Yüklenemedi</h1>
          <p style="margin:0 0 16px;font-size:13px;color:#475569;">Hata kodu: ${errorCode} (${String(errorDescription || 'Bilinmeyen hata').replace(/</g, '&lt;')})</p>
          <button onclick="location.reload()" style="background:#1d4ed8;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-weight:600;cursor:pointer;">Yeniden Dene</button>
        </div>
      </body></html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  void loadAppEntry(win);
  mainWindow = win;
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });
}

if (gotLock) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  ipcMain.handle('qc:get-meta', () => ({
    platform: process.platform,
    version: app.getVersion(),
    isPackaged: app.isPackaged,
  }));

  app.whenReady().then(() => {
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
