// Builds dist/ for Firebase Hosting: the app page, the download page, styles, icons, service worker and APK.
//   node scripts/build-web.js          → Blaze plan: the Cloud Function answers /api/…
//   node scripts/build-web.js --free   → free plan: the phone answers /api/… itself (public/free-mode.js).
//                                        Firebase does not host .apk files on the free plan, so the APK is
//                                        served from the repo's app-releases branch on GitHub (APK_MIRROR):
//                                        only latest.json stays here, for /get and the in-app update check.
const fs = require('fs'), path = require('path');
const { wrapForBrowser } = require('../server');
const free = process.argv.includes('--free');
const APK_MIRROR = 'https://github.com/Sharleez-15/Fisher_Safety/raw/app-releases/';
const root = path.join(__dirname, '..'), dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), dist, { recursive: true });
fs.copyFileSync(path.join(root, 'index.html'), path.join(dist, 'index.html'));
fs.writeFileSync(path.join(dist, 'config.js'), `window.JB_MODE='${free ? 'free' : 'server'}';\n`);
fs.mkdirSync(path.join(dist, 'lib'), { recursive: true });
for (const f of ['geo.js', 'weather-service.js', 'fish-service.js'])
  fs.writeFileSync(path.join(dist, 'lib', f), wrapForBrowser(fs.readFileSync(path.join(root, f), 'utf8')));
if (free) {
  const dl = path.join(dist, 'downloads'), latestFile = path.join(dl, 'latest.json');
  const latest = fs.existsSync(latestFile) ? JSON.parse(fs.readFileSync(latestFile, 'utf8')) : null;
  fs.rmSync(dl, { recursive: true, force: true });
  if (latest) {
    // The app opens `url` on this site (it only follows links to its own site); /get links to the APK on GitHub.
    fs.mkdirSync(dl, { recursive: true });
    fs.writeFileSync(latestFile, JSON.stringify({ ...latest, url: '/get', apkUrl: APK_MIRROR + path.basename(latest.url) }, null, 2) + '\n');
  }
}
const apk = path.join(dist, 'downloads', 'latest.json');
console.log('dist ready, ' + (free ? 'free plan' : 'server') + ' mode' + (fs.existsSync(apk) ? ' (Android app v' + JSON.parse(fs.readFileSync(apk)).versionName + ')' : ' (no Android app download)'));
