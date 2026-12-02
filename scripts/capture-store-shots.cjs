/**
 * Captures clean screenshots of the running app for the Store listing.
 *
 * The window is rendered offscreen, so the picture is the app and nothing else
 * (no browser chrome, no desktop). Point it at a running instance, usually the
 * dev server:
 *
 *   npm start                                   # in another terminal
 *   npm run store:shots                         # → store/assets/screenshot-board.png
 *   SHOT_URL=http://127.0.0.1:7788 SHOT_OUT=store/assets/screenshot-connect.png npm run store:shots
 *
 * Size defaults to 1440 × 900, which is above the Store's 1366 × 768 minimum.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const URL = process.env.SHOT_URL || 'http://127.0.0.1:7788';
const OUT = path.resolve(
  process.cwd(),
  process.env.SHOT_OUT || path.join('store', 'assets', 'screenshot-board.png'),
);
const WIDTH = Number(process.env.SHOT_WIDTH || 1440);
const HEIGHT = Number(process.env.SHOT_HEIGHT || 900);
const WAIT = Number(process.env.SHOT_WAIT || 3000);

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: WIDTH,
    height: HEIGHT,
    show: false,
    backgroundColor: '#080a0f',
    webPreferences: { offscreen: true, contextIsolation: true, nodeIntegration: false },
  });
  win.setContentSize(WIDTH, HEIGHT);

  try {
    await win.loadURL(URL);
    // Let the first discovery pass and the streamed text settle before the shot.
    await new Promise((resolve) => setTimeout(resolve, WAIT));
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, image.toPNG());
    console.log(`[shots] ${image.getSize().width}×${image.getSize().height} written to ${path.relative(process.cwd(), OUT)}`);
    app.exit(0);
  } catch (error) {
    console.error('[shots]', error?.message || error);
    app.exit(1);
  }
});
