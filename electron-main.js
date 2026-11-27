/**
 * Desktop shell.
 *
 * Starts the command-centre server as a child Node process on a stable loopback
 * port, then opens it in a native window. Closing the window stops the server.
 *
 *   npm run desktop          (development, uses ./node_modules/electron)
 *   npm run dist             (optional packaged build)
 */
import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

// Keep one identity (and one data folder) for dev runs and the packaged app.
app.setName('AI Command Centre');

/*
 * Desktop only, by default. The iPhone / iPad companion lives in the repo and
 * in the server, but a normal desktop launch never opens a network port and
 * never shows pairing UI: it is opt-in for that run with CC_LAN=1.
 */
const PHONE_COMPANION = process.env.CC_LAN === '1';

let serverProcess = null;
let serverUrl = '';
let mainWindow = null;
let shuttingDown = false;
/** Set once the updater is initialised (installed builds only). */
let updater = null;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

/*
 * The page the window loads is http://127.0.0.1:<port>, and the saved layout,
 * theme, collapsed rail and pasted keys all live in localStorage, which is
 * scoped to that origin. A random port would therefore hand the app a blank
 * origin on every launch, so the port is remembered between runs.
 */
const DEFAULT_PORT = 7717;
const PORT_CANDIDATES = [DEFAULT_PORT, 7719, 7720, 7721, 7722, 7723];

function portFile() {
  return path.join(app.getPath('userData'), 'desktop-port.json');
}

function savedPort() {
  try {
    const raw = JSON.parse(fs.readFileSync(portFile(), 'utf8'));
    return Number.isInteger(raw?.port) && raw.port > 0 && raw.port < 65536 ? raw.port : null;
  } catch {
    return null;
  }
}

function rememberPort(port) {
  try {
    fs.mkdirSync(path.dirname(portFile()), { recursive: true });
    fs.writeFileSync(portFile(), JSON.stringify({ port }), 'utf8');
  } catch {
    /* not fatal: the next launch just picks a port again */
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function choosePort() {
  const candidates = [...new Set([savedPort(), ...PORT_CANDIDATES].filter(Boolean))];
  for (const port of candidates) {
    if (await isPortFree(port)) {
      rememberPort(port);
      return port;
    }
  }
  const port = await findFreePort();
  rememberPort(port);
  return port;
}

async function waitForServer(url, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      // Wait for the first discovery pass too, so the window never opens empty.
      const res = await fetch(`${url}/api/state`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) {
        const data = await res.json();
        if (data?.discovery?.scannedAt) return true;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

async function startServer() {
  const port = await choosePort();
  const entry = path.join(ROOT, 'server', 'index.js');
  serverProcess = spawn(process.execPath, [entry], {
    cwd: ROOT,
    // On macOS and Linux its own process group lets us stop the server and any
    // agent CLI it started with one signal.
    detached: process.platform !== 'win32',
    env: {
      ...process.env,
      PORT: String(port),
      // one stable data folder outside the app bundle, so updates keep history
      CC_DATA_DIR: dataDir(),
      // the phone companion is opt-in, so the window is the whole app
      CC_LAN: PHONE_COMPANION ? '1' : '0',
      // make the Electron binary behave as a plain Node runtime
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  serverProcess.stdout.on('data', (chunk) => process.stdout.write(`[server] ${chunk}`));
  serverProcess.stderr.on('data', (chunk) => process.stderr.write(`[server] ${chunk}`));
  serverProcess.on('exit', (code) => {
    serverProcess = null;
    if (!shuttingDown && code !== 0) {
      dialog.showErrorBox('Command Centre stopped', `The local server exited with code ${code}.`);
      app.quit();
    }
  });

  const url = `http://127.0.0.1:${port}`;
  const ready = await waitForServer(url);
  if (!ready) throw new Error(`Local server did not answer on ${url}`);
  serverUrl = url;
  return url;
}

function stopServer() {
  if (!serverProcess) return;
  const { pid } = serverProcess;
  serverProcess = null;
  try {
    if (!pid) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        process.kill(pid, 'SIGTERM');
      }
    }
  } catch {
    /* already gone */
  }
}

function dataDir() {
  return path.join(app.getPath('userData'), 'data');
}

function showAbout() {
  dialog.showMessageBox({
    type: 'info',
    title: 'About AI Command Centre',
    message: `AI Command Centre ${app.getVersion()}`,
    detail: [
      'One prompt, every agent.',
      '',
      `Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · Node ${process.versions.node}`,
      `Data: ${dataDir()}`,
      `Server: ${serverUrl || 'starting…'}`,
    ].join('\n'),
    buttons: ['OK'],
  });
}

/* ------------------------------------------------------------------ */
/* updates                                                             */
/* ------------------------------------------------------------------ */

/**
 * Auto-update: the installed build checks GitHub releases (owner/repo in
 * package.json → build.publish), downloads in the background and asks before
 * restarting. The portable exe cannot replace itself, so it is skipped.
 */
async function setupUpdater() {
  if (!app.isPackaged) return;
  try {
    const { default: electronUpdater } = await import('electron-updater');
    updater = electronUpdater.autoUpdater;
  } catch (error) {
    console.warn('[update] updater unavailable:', error?.message || error);
    return;
  }

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.allowPrerelease = false;

  updater.on('error', (error) => console.warn('[update]', error?.message || error));
  updater.on('checking-for-update', () => console.log('[update] checking'));
  updater.on('update-available', (info) => console.log('[update] downloading', info.version));
  updater.on('update-not-available', () => console.log('[update] up to date'));
  updater.on('download-progress', (progress) => {
    console.log(`[update] ${Math.round(progress.percent)}%`);
  });
  updater.on('update-downloaded', async (info) => {
    const options = {
      type: 'info',
      buttons: ['Restart and install', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `AI Command Centre ${info.version} is ready to install`,
      detail: 'Restart to finish. Your sessions, history and keys stay where they are.',
    };
    const { response } = mainWindow
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
    if (response === 0) {
      shuttingDown = true;
      stopServer();
      updater.quitAndInstall(false, true);
    }
  });

  const check = () =>
    updater.checkForUpdates().catch((error) => console.warn('[update]', error?.message || error));
  setTimeout(check, 8_000).unref?.();
  const timer = setInterval(check, 6 * 60 * 60 * 1000);
  timer.unref?.();
}

async function checkForUpdatesNow() {
  if (!app.isPackaged) {
    await dialog.showMessageBox({
      type: 'info',
      title: 'Check for updates',
      message: 'Updates arrive with the installed build.',
      detail: 'This is a development run, so there is nothing to update.',
    });
    return;
  }
  if (!updater) {
    await dialog.showMessageBox({
      type: 'warning',
      title: 'Check for updates',
      message: 'The updater is still starting.',
      detail: 'Try again in a moment.',
    });
    return;
  }
  try {
    const result = await updater.checkForUpdates();
    const version = result?.updateInfo?.version;
    if (!version || version === app.getVersion()) {
      await dialog.showMessageBox({
        type: 'info',
        title: 'Check for updates',
        message: `You are on the latest version (${app.getVersion()}).`,
      });
    } else {
      await dialog.showMessageBox({
        type: 'info',
        title: 'Check for updates',
        message: `Version ${version} is available`,
        detail: 'It is downloading now — you will be asked to restart when it is ready.',
      });
    }
  } catch (error) {
    await dialog.showMessageBox({
      type: 'error',
      title: 'Check for updates',
      message: 'Could not check for updates.',
      detail: String(error?.message || error),
    });
  }
}

function buildMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        {
          label: 'Open in browser',
          click: () => serverUrl && shell.openExternal(serverUrl),
        },
        ...(PHONE_COMPANION
          ? [
              {
                label: 'Use on iPhone or iPad…',
                click: () => {
                  if (!mainWindow || !serverUrl) return;
                  mainWindow.show();
                  mainWindow.focus();
                  // Opens the pairing panel in the page already loaded, so live panes survive.
                  mainWindow.webContents.executeJavaScript(
                    "document.querySelector('#btn-phone')?.click()",
                  );
                },
              },
            ]
          : []),
        {
          label: 'Open data folder',
          click: () => shell.openPath(dataDir()),
        },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'About AI Command Centre', click: showAbout },
        { label: 'Check for updates…', click: checkForUpdatesNow },
        { label: 'Open data folder', click: () => shell.openPath(dataDir()) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#080a0f',
    title: 'AI Command Centre',
    icon: path.join(ROOT, 'build', 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log('[desktop] window ready at', serverUrl);
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
    console.error('[desktop] failed to load:', code, description);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, target) => {
    if (!target.startsWith(serverUrl)) event.preventDefault();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(serverUrl);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.commandcentre.desktop');
    try {
      await startServer();
    } catch (error) {
      dialog.showErrorBox('Could not start Command Centre', String(error?.message || error));
      app.quit();
      return;
    }
    buildMenu();
    createWindow();
    setupUpdater();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    shuttingDown = true;
    stopServer();
  });

  app.on('window-all-closed', () => {
    // macOS convention: closing the window leaves the app (and its server) in
    // the dock until the user quits with ⌘Q.
    if (process.platform !== 'darwin') app.quit();
  });
}
