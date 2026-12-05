// Builds dist/ for Firebase Hosting: the app page, the download page, styles, icons, service worker and APK.
//   node scripts/build-web.js          → Blaze plan: the Cloud Function answers /api/…
//   node scripts/build-web.js --free   → free plan: the phone answers /api/… itself (public/free-mode.js);
//                                        no APK (Firebase does not host .apk files on the free plan)
const fs = require('fs'), path = require('path');
const { wrapForBrowser } = require('../server');
const free = process.argv.includes('--free');
const root = path.join(__dirname, '..'), dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), dist, { recursive: true });
fs.copyFileSync(path.join(root, 'index.html'), path.join(dist, 'index.html'));
fs.writeFileSync(path.join(dist, 'config.js'), `window.JB_MODE='${free ? 'free' : 'server'}';\n`);
fs.mkdirSync(path.join(dist, 'lib'), { recursive: true });
for (const f of ['geo.js', 'weather-service.js', 'fish-service.js'])
  fs.writeFileSync(path.join(dist, 'lib', f), wrapForBrowser(fs.readFileSync(path.join(root, f), 'utf8')));
if (free) fs.rmSync(path.join(dist, 'downloads'), { recursive: true, force: true });
const apk = path.join(dist, 'downloads', 'latest.json');
console.log('dist ready, ' + (free ? 'free plan' : 'server') + ' mode' + (fs.existsSync(apk) ? ' (Android app v' + JSON.parse(fs.readFileSync(apk)).versionName + ')' : ' (no Android app download)'));
