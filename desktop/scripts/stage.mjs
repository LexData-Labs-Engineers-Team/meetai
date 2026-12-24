// Builds everything the desktop app ships into desktop/staging/backend:
//   server.mjs    the backend bundled into one file (dependencies stay in node_modules)
//   node_modules  production dependencies only
//   public/       the built React UI, served by the backend
//   .env.example  the settings template copied to the user's folder on first run
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootDir = path.resolve(desktopDir, '..');
const backendDir = path.join(rootDir, 'backend');
const frontendDir = path.join(rootDir, 'frontend');
const outDir = path.join(desktopDir, 'staging', 'backend');

const run = (cmd, cwd, env = {}) => {
  console.log(`\n> ${cmd}   (in ${path.relative(rootDir, cwd) || '.'})`);
  execSync(cmd, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
};

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Backend: bundle our TypeScript; keep npm packages external.
run(
  `npx esbuild src/server.ts --bundle --platform=node --format=esm --packages=external --outfile="${path.join(outDir, 'server.mjs')}"`,
  backendDir
);

// 2. Production dependencies for the bundled backend.
const backendPkg = JSON.parse(fs.readFileSync(path.join(backendDir, 'package.json'), 'utf8'));
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  JSON.stringify(
    { name: 'meetingmind-backend-bundle', private: true, type: 'module', dependencies: backendPkg.dependencies },
    null,
    2
  )
);
run('npm install --omit=dev --no-audit --no-fund', outDir);

// 3. Frontend: API calls go to the same server that serves the page.
run(`npx vite build --outDir "${path.join(outDir, 'public')}" --emptyOutDir`, frontendDir, {
  VITE_API_URL: '/api',
});

// 4. Settings template (never the real .env: it holds passwords).
fs.copyFileSync(path.join(backendDir, '.env.example'), path.join(outDir, '.env.example'));

// 5. Ready-to-use settings for a new PC. They hold nothing secret: the Firebase project ID is
//    already public inside the web UI, and the app makes its own random API key on first run.
const firebaseConfig = fs.readFileSync(path.join(frontendDir, 'src', 'config', 'firebase.ts'), 'utf8');
const projectId = firebaseConfig.match(/projectId:\s*["']([^"']+)["']/)?.[1];
if (!projectId) throw new Error('Could not find the Firebase projectId in frontend/src/config/firebase.ts');
fs.writeFileSync(
  path.join(outDir, 'defaults.env'),
  [
    '# MeetingMind settings, made automatically on first start.',
    '# The AI models are chosen to fit this PC (see backend/src/config/models.ts); set',
    '# SUMMARY_MODEL / SUMMARY_MODEL_BANGLA here only to use different ones.',
    `FIREBASE_PROJECT_ID=${projectId}`,
    'API_SECRET_KEY=__GENERATED__',
    '',
  ].join('\n')
);

// 6. The AI engine for summaries (Ollama), so other PCs need nothing installed. Shipped: the CPU
//    parts plus Vulkan (about 9 MB), which lets Ollama use an NVIDIA, AMD or Intel Arc graphics
//    card by itself when the PC has one, and the CPU when it does not. CUDA and ROCm are left
//    out: they would add about 3.5 GB to the installer.
//    Taken from OLLAMA_DIST, or from the Ollama installed on this build PC.
const ollamaSource =
  process.env.OLLAMA_DIST || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama');
const ollamaOut = path.join(desktopDir, 'staging', 'ollama');
if (!fs.existsSync(path.join(ollamaSource, 'ollama.exe'))) {
  throw new Error(`ollama.exe not found in ${ollamaSource}. Install Ollama or set OLLAMA_DIST.`);
}
fs.rmSync(ollamaOut, { recursive: true, force: true });
fs.mkdirSync(path.join(ollamaOut, 'lib', 'ollama'), { recursive: true });
fs.copyFileSync(path.join(ollamaSource, 'ollama.exe'), path.join(ollamaOut, 'ollama.exe'));
const libSource = path.join(ollamaSource, 'lib', 'ollama');
for (const entry of fs.readdirSync(libSource, { withFileTypes: true })) {
  if (entry.isFile()) {
    // CPU libraries, llama.cpp helpers and license files
    fs.copyFileSync(path.join(libSource, entry.name), path.join(ollamaOut, 'lib', 'ollama', entry.name));
  }
}
const vulkanSource = path.join(libSource, 'vulkan');
if (!fs.existsSync(path.join(vulkanSource, 'ggml-vulkan.dll'))) {
  throw new Error(`${vulkanSource} is missing: update Ollama on this PC (it adds graphics card support).`);
}
fs.cpSync(vulkanSource, path.join(ollamaOut, 'lib', 'ollama', 'vulkan'), { recursive: true });
const libCount = fs.readdirSync(path.join(ollamaOut, 'lib', 'ollama')).length;
console.log(`\nBundled Ollama (CPU + Vulkan graphics card, ${libCount} library entries) in ${ollamaOut}`);

// 7. Microsoft Visual C++ runtime: the speech engine (onnxruntime.dll) needs it, and a fresh
//    Windows often does not have it. Shipped next to MeetingMind.exe ("app-local"), where Windows
//    looks first; Microsoft allows these files to be shipped with an app.
const vcOut = path.join(desktopDir, 'staging', 'vcruntime');
fs.rmSync(vcOut, { recursive: true, force: true });
fs.mkdirSync(vcOut, { recursive: true });
for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_1.dll']) {
  const from = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', dll);
  if (!fs.existsSync(from)) throw new Error(`${from} not found: install the Visual C++ Redistributable (x64).`);
  fs.copyFileSync(from, path.join(vcOut, dll));
}
console.log(`\nBundled the Visual C++ runtime in ${vcOut}`);

console.log(`\nStaged desktop backend in ${outDir}`);
