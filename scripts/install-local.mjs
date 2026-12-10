// Installerer PDF-leser for gjeldende bruker uten installasjonsprogram.
//
// Hvorfor ikke electron-builder? Med Smart App Control på blokkerer Windows
// alle usignerte .exe-filer, og electron-builder endrer (og dermed avsignerer)
// electron.exe. Her brukes den signerte electron.exe uendret, og appen legges i
// resources/app, som Electron laster automatisk.
//
//   npm run install-local     (bygger og installerer / oppdaterer)
//   npm run uninstall-local
import { execSync } from 'node:child_process';
import { cpSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const target = join(process.env.LOCALAPPDATA, 'Programs', 'PDF-leser');
const exe = join(target, 'electron.exe');
const appDir = join(target, 'resources', 'app');
const startMenu = join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'PDF-leser.lnk');
const progId = 'PDFleser.Dokument';

const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const ps = (script) => execSync(`powershell -NoProfile -NonInteractive -Command "${script.replace(/"/g, '\\"')}"`, { stdio: 'inherit' });

if (process.argv.includes('--uninstall')) {
  try { run(`taskkill /F /IM electron.exe /FI "MODULES eq ${exe}"`, { stdio: 'ignore' }); } catch { /* kjører ikke */ }
  rmSync(target, { recursive: true, force: true });
  rmSync(startMenu, { force: true });
  for (const key of [`HKCU\\Software\\Classes\\${progId}`, 'HKCU\\Software\\Classes\\Applications\\electron.exe\\shell\\open']) {
    try { run(`reg delete "${key}" /f`, { stdio: 'ignore' }); } catch { /* finnes ikke */ }
  }
  try { run(`reg delete "HKCU\\Software\\Classes\\.pdf\\OpenWithProgids" /v ${progId} /f`, { stdio: 'ignore' }); } catch { /* finnes ikke */ }
  console.log('PDF-leser er avinstallert. Innstillingene ligger igjen i %APPDATA%\\PDF-leser.');
  process.exit(0);
}

console.log('Bygger …');
run('npx vite build', { cwd: root });

console.log(`Installerer til ${target} …`);
mkdirSync(target, { recursive: true });
cpSync(join(root, 'node_modules', 'electron', 'dist'), target, { recursive: true });
rmSync(join(target, 'resources', 'default_app.asar'), { force: true });
rmSync(appDir, { recursive: true, force: true });
mkdirSync(appDir, { recursive: true });
cpSync(join(root, 'dist'), join(appDir, 'dist'), { recursive: true });
cpSync(join(root, 'electron'), join(appDir, 'electron'), { recursive: true });

// Bare hovedprosessens avhengigheter trengs (resten er bundlet av Vite).
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
writeFileSync(join(appDir, 'package.json'), JSON.stringify({
  name: pkg.name, productName: pkg.productName, version: pkg.version, main: pkg.main, private: true,
  dependencies: { 'tesseract.js': pkg.dependencies['tesseract.js'] },
}, null, 2));
run('npm install --omit=dev --no-audit --no-fund', { cwd: appDir });

console.log('Lager snarvei i Start-menyen …');
ps(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${startMenu}'); $s.TargetPath='${exe}'; $s.WorkingDirectory='${target}'; $s.Description='PDF-leser'; $s.Save()`);

console.log('Registrerer PDF-leser under «Åpne med» for .pdf …');
const reg = (key, value, data) => run(`reg add "HKCU\\Software\\Classes\\${key}" ${value ? `/v ${value}` : '/ve'} /d "${data}" /f`, { stdio: 'ignore' });
reg(progId, null, 'PDF-dokument');
reg(`${progId}\\DefaultIcon`, null, `${exe},0`);
reg(`${progId}\\shell\\open`, 'FriendlyAppName', 'PDF-leser');
reg(`${progId}\\shell\\open\\command`, null, `\\"${exe}\\" \\"%1\\"`);
run(`reg add "HKCU\\Software\\Classes\\.pdf\\OpenWithProgids" /v ${progId} /t REG_NONE /f`, { stdio: 'ignore' });
reg('Applications\\electron.exe\\shell\\open', 'FriendlyAppName', 'PDF-leser');

console.log(`
Ferdig! Start «PDF-leser» fra Start-menyen.
Gjør den til standard: høyreklikk en PDF → Åpne med → Velg en annen app → PDF-leser → «Alltid».`);
if (!existsSync(exe)) process.exit(1);
