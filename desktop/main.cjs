// MeetingMind desktop app: starts the bundled backend, then shows the UI it serves.
const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, screen, session, shell } = require('electron');
const { spawn, execSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const PREFERRED_PORT = 5055; // fixed, so logins (stored per address) survive restarts
const STARTUP_TIMEOUT_MS = 60_000;

let backend = null;
let mainWindow = null;
let quitting = false;

const backendDir = app.isPackaged
  ? path.join(process.resourcesPath, 'backend')
  : path.join(__dirname, 'staging', 'backend');
const dataDir = app.getPath('userData'); // %APPDATA%\MeetingMind: .env, uploads, logs
const envFile = path.join(dataDir, '.env');
const logDir = path.join(dataDir, 'logs');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(start);
}

function portIsFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1'); // local only, so Windows Firewall does not ask
  });
}

async function pickPort() {
  for (let p = PREFERRED_PORT; p < PREFERRED_PORT + 20; p++) {
    if (await portIsFree(p)) return p;
  }
  throw new Error(`No free port found between ${PREFERRED_PORT} and ${PREFERRED_PORT + 19}`);
}

function waitForHealth(port, deadline) {
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (!backend || backend.exitCode !== null) {
        return reject(new Error('The backend stopped during startup.'));
      }
      const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
      req.on('timeout', () => req.destroy());
    };
    const retry = () => {
      if (Date.now() > deadline) return reject(new Error('The backend did not start within 60 seconds.'));
      setTimeout(attempt, 500);
    };
    attempt();
  });
}

function startBackend(port, ollamaUrl) {
  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.createWriteStream(path.join(logDir, 'backend.log'), { flags: 'a' });
  log.write(`\n===== ${new Date().toISOString()} starting on port ${port} =====\n`);

  // Electron's own Node runs the backend; its working folder holds .env and uploads/.
  backend = spawn(process.execPath, [path.join(backendDir, 'server.mjs')], {
    cwd: dataDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: String(port),
      NODE_ENV: 'production',
      FRONTEND_DIST: path.join(backendDir, 'public'),
      OLLAMA_URL: ollamaUrl, // wins over an OLLAMA_URL in .env
      LISTEN_LOCAL_ONLY: '1', // no Windows Firewall question; other PCs cannot connect
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  backend.stdout.pipe(log);
  backend.stderr.pipe(log);
  backend.on('exit', (code) => {
    log.write(`===== backend exited with code ${code} =====\n`);
    if (!quitting && mainWindow) {
      dialog.showErrorBox(
        'MeetingMind stopped',
        `The MeetingMind server stopped unexpectedly (code ${code}). Please open MeetingMind again.\n\n` +
          `If it keeps happening, send this file to support:\n${path.join(logDir, 'backend.log')}`
      );
      app.quit();
    }
  });
}

// /T also stops the ffmpeg jobs the backend started.
function stopBackend() {
  stopProcessTree(backend);
  stopProcessTree(ollama);
}

// Settings: on a new PC they are written automatically, so nothing has to be filled in.
// A settings file left as the old blank template (it made the server stop with "code 1")
// is kept as .env.old and replaced.
function prepareSettings() {
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(envFile)) {
    const current = fs.readFileSync(envFile, 'utf8');
    const projectId = current.match(/^\s*FIREBASE_PROJECT_ID\s*=\s*"?([^"\r\n]*)/m)?.[1]?.trim();
    if (projectId && !projectId.startsWith('your-')) return; // real settings: keep them
    fs.copyFileSync(envFile, `${envFile}.old`);
  }
  const defaults = fs
    .readFileSync(path.join(backendDir, 'defaults.env'), 'utf8')
    .replace('__GENERATED__', crypto.randomBytes(32).toString('base64url'));
  fs.writeFileSync(envFile, defaults);
}

// ---------- AI engine (Ollama) for summaries ----------
// Uses an Ollama that is already running on this PC; otherwise starts one (the Ollama installed on
// the PC if there is one, else the copy inside MeetingMind). Both use a graphics card by themselves
// when the PC has a usable one (the copy inside MeetingMind through Vulkan), else the CPU.
const OLLAMA_SYSTEM_URL = 'http://127.0.0.1:11434';
const OLLAMA_OWN_HOST = '127.0.0.1:11535'; // a separate port, so it never clashes with a normal Ollama
let ollama = null;

function ollamaAnswers(url) {
  return new Promise((resolve) => {
    const req = http.get(`${url}/api/version`, { timeout: 1500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => req.destroy());
  });
}

async function startOllama() {
  const ownUrl = `http://${OLLAMA_OWN_HOST}`;
  if (await ollamaAnswers(OLLAMA_SYSTEM_URL)) return OLLAMA_SYSTEM_URL;
  if (await ollamaAnswers(ownUrl)) return ownUrl; // left running by an earlier start

  const installed = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe');
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'ollama', 'ollama.exe')
    : path.join(__dirname, 'staging', 'ollama', 'ollama.exe');
  const exe = fs.existsSync(installed) ? installed : bundled;
  // Models: where a normal Ollama keeps them (so nothing is downloaded twice), else our folder
  const usualModels = path.join(os.homedir(), '.ollama', 'models');
  const models = process.env.OLLAMA_MODELS || (fs.existsSync(usualModels) ? usualModels : path.join(dataDir, 'ollama-models'));

  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.createWriteStream(path.join(logDir, 'ollama.log'), { flags: 'a' });
  log.write(`\n===== ${new Date().toISOString()} starting ${exe} (models: ${models}) =====\n`);
  ollama = spawn(exe, ['serve'], {
    env: {
      ...process.env,
      OLLAMA_HOST: OLLAMA_OWN_HOST,
      OLLAMA_MODELS: models,
      // One model and one request at a time: keeps memory use low on 8 GB PCs
      OLLAMA_MAX_LOADED_MODELS: '1',
      OLLAMA_NUM_PARALLEL: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  ollama.stdout.pipe(log);
  ollama.stderr.pipe(log);
  ollama.on('error', (err) => log.write(`could not start: ${err.message}\n`));
  ollama.on('exit', (code) => log.write(`===== ollama exited with code ${code} =====\n`));

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await ollamaAnswers(ownUrl)) return ownUrl;
    if (ollama.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  // The app still opens; the setup screen then explains that summaries cannot be made.
  return ownUrl;
}

function stopProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
  } catch {
    child.kill();
  }
}

function getJson(port, urlPath) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => req.destroy());
  });
}

function loadingPage(text) {
  return (
    'data:text/html;charset=utf-8,' +
    encodeURIComponent(
      `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;` +
        `font-family:Segoe UI,sans-serif;color:#444;background:#fafafa"><div>${text}</div></body>`
    )
  );
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 850,
    minWidth: 900,
    minHeight: 600,
    title: 'MeetingMind',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'preload.cjs'), // only adds "save as PDF"
      // Keep full speed when the window is behind Zoom/Meet: screen recording and the live
      // transcript run while the user is in another window.
      backgroundThrottling: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => (mainWindow = null));

  // Firebase sign-in popups open inside the app; other links open in the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/([a-z0-9-]+\.)*(firebaseapp\.com|google\.com|googleapis\.com)\//i.test(url)) {
      return { action: 'allow' };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // Mouse back/forward buttons and Alt+Left / Alt+Right move between pages.
  // Back stops at the first app page so it never returns to the "Starting" screen.
  const goBack = () =>
    mainWindow.webContents
      .executeJavaScript('if ((history.state && history.state.idx) > 0) history.back()')
      .catch(() => undefined);
  const goForward = () =>
    mainWindow.webContents.executeJavaScript('history.forward()').catch(() => undefined);
  mainWindow.on('app-command', (_event, command) => {
    if (command === 'browser-backward') goBack();
    if (command === 'browser-forward') goForward();
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !input.alt || input.control || input.shift) return;
    if (input.key === 'ArrowLeft') { event.preventDefault(); goBack(); }
    if (input.key === 'ArrowRight') { event.preventDefault(); goForward(); }
  });

  mainWindow.loadURL(loadingPage('Starting the AI engine&hellip;'));
}

// Screen Record page: getDisplayMedia() gets the main screen, plus all computer sound
// ("loopback": Zoom, Meet, YouTube...) when the page asks for audio.
function allowScreenRecording() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        const primaryId = String(screen.getPrimaryDisplay().id);
        const source = sources.find((s) => s.display_id === primaryId) || sources[0];
        if (!source) return callback({});
        callback(request.audioRequested ? { video: source, audio: 'loopback' } : { video: source });
      })
      .catch(() => callback({}));
  });
}

// "Download summary as PDF": the page sends a finished HTML document; it is printed to PDF in a
// hidden window (no scripts) and saved where the user chooses.
function allowPdfSaving() {
  ipcMain.handle('meetingmind:save-pdf', async (event, html, fileName) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return null;
    const safeName = String(fileName).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 150) || 'Meeting summary';
    const target = await dialog.showSaveDialog(mainWindow, {
      title: 'Save summary as PDF',
      defaultPath: path.join(app.getPath('downloads'), safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
    });
    if (target.canceled || !target.filePath) return null;

    const tempHtml = path.join(os.tmpdir(), `meetingmind-summary-${process.pid}-${Date.now()}.html`);
    const printer = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false },
    });
    try {
      fs.writeFileSync(tempHtml, String(html), 'utf8');
      await printer.loadFile(tempHtml);
      const pdf = await printer.webContents.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 },
      });
      fs.writeFileSync(target.filePath, pdf);
      return target.filePath;
    } finally {
      printer.destroy();
      fs.rmSync(tempHtml, { force: true });
    }
  });
}

// Downloads (video, Word, text): always ask where to save, starting in the Downloads folder
function askWhereToSaveDownloads() {
  session.defaultSession.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      title: 'Save download',
      defaultPath: path.join(app.getPath('downloads'), item.getFilename()),
    });
  });
}

async function start() {
  allowScreenRecording();
  allowPdfSaving();
  askWhereToSaveDownloads();
  createWindow();
  try {
    prepareSettings();
    const ollamaUrl = await startOllama();
    mainWindow.loadURL(loadingPage('Starting MeetingMind&hellip;'));
    const port = await pickPort();
    startBackend(port, ollamaUrl);
    await waitForHealth(port, Date.now() + STARTUP_TIMEOUT_MS);
    // First run on a new PC: the setup screen downloads the AI models with a progress bar.
    // Give the model check a moment, then open the app if English is ready.
    let status = null;
    for (let i = 0; i < 20; i++) {
      status = await getJson(port, '/api/setup/status');
      if (status?.items && !status.items.some((item) => item.status === 'checking')) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const page = status?.ready?.english ? '/' : '/setup.html';
    // "localhost" (not 127.0.0.1) is an authorized Firebase sign-in domain.
    await mainWindow.loadURL(`http://localhost:${port}${page}`);
  } catch (err) {
    quitting = true;
    stopBackend();
    dialog.showErrorBox(
      'MeetingMind could not start',
      `${err.message}\n\nCheck your settings in:\n${envFile}\n\nDetails: ${path.join(logDir, 'backend.log')}`
    );
    app.quit();
  }
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  quitting = true;
  stopBackend();
});
