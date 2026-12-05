// Builds dist/ for Firebase Hosting: the app page, the download page, styles, icons, service worker and APK.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true });
fs.cpSync(path.join(root, 'public'), dist, { recursive: true });
fs.copyFileSync(path.join(root, 'index.html'), path.join(dist, 'index.html'));
const apk = path.join(dist, 'downloads', 'latest.json');
console.log('dist ready' + (fs.existsSync(apk) ? ' (Android app v' + JSON.parse(fs.readFileSync(apk)).versionName + ')' : ' (no Android app yet: run scripts/release-android.ps1)'));
