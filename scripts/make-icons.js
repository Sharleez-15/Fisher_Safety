// Builds the PNG app icons (web app, iPhone, Android launcher) from assets/icon.svg.
const sharp = require('sharp'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), svg = fs.readFileSync(path.join(root, 'assets/icon.svg'));
const out = (p) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); return path.join(root, p); };
(async () => {
  for (const [size, file] of [[192, 'public/icons/icon-192.png'], [512, 'public/icons/icon-512.png'], [180, 'public/icons/apple-touch-icon.png']])
    await sharp(svg, { density: 300 }).resize(size, size).png().toFile(out(file));
  // Maskable: the round launcher crop keeps the middle 80%, so shrink the art onto the same background.
  const inner = await sharp(svg, { density: 300 }).resize(400, 400).png().toBuffer();
  await sharp({ create: { width: 512, height: 512, channels: 4, background: '#05222E' } }).composite([{ input: inner, left: 56, top: 56 }]).png().toFile(out('public/icons/maskable-512.png'));
  await sharp(fs.readFileSync(path.join(root, 'assets/badge.svg')), { density: 300 }).resize(96, 96).png().toFile(out('public/icons/badge-96.png'));
  for (const [dpi, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
    await sharp(svg, { density: 300 }).resize(size, size).png().toFile(out(`android/app/src/main/res/mipmap-${dpi}/ic_launcher.png`));
    const r = Math.round(size / 2);
    const circle = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r}"/></svg>`);
    await sharp(svg, { density: 300 }).resize(size, size).composite([{ input: circle, blend: 'dest-in' }]).png().toFile(out(`android/app/src/main/res/mipmap-${dpi}/ic_launcher_round.png`));
  }
  // Small white notification icon for Android alerts.
  for (const [dpi, size] of [['mdpi', 24], ['hdpi', 36], ['xhdpi', 48], ['xxhdpi', 72], ['xxxhdpi', 96]])
    await sharp(fs.readFileSync(path.join(root, 'assets/badge.svg')), { density: 300 }).resize(size, size).png().toFile(out(`android/app/src/main/res/drawable-${dpi}/ic_stat_sos.png`));
  console.log('icons done');
})();
