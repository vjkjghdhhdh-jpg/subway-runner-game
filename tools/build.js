// Inlines three.js, voice clips, the Rod picture, the Rod and police cut-outs and the game script into one HTML file.
const fs = require('fs');
const path = require('path');
const root = '/workspace/agent/build/subway-game';
const read = (p) => fs.readFileSync(p, 'utf8');
const shell = read(path.join(root, 'src/shell.html'));
const game = read(path.join(root, 'src/game.js'));
const three = read('/workspace/agent/build/three.min.js');
const rodPng = 'data:image/png;base64,' + fs.readFileSync('/workspace/agent/rod-preview/rod-keyed.png').toString('base64');
const figures = {
  rod: 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'art/rod-figure.png')).toString('base64'),
  cop: 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'art/police-figure.png')).toString('base64'),
};
const voiceDir = path.join(root, 'assets/voice');
const voices = {};
for (const f of fs.readdirSync(voiceDir).sort()) {
  if (!f.endsWith('.mp3')) continue;
  voices[f.replace(/\.mp3$/, '')] = 'data:audio/mpeg;base64,' + fs.readFileSync(path.join(voiceDir, f)).toString('base64');
}
for (const [name, src] of [['three', three], ['game', game]]) {
  if (src.includes('</script')) throw new Error(name + ' contains a closing script tag');
}
let html = shell;
html = html.split('__ROD_PNG__').join(rodPng);
html = html.split('/*__THREE__*/').join(three);
html = html.split('/*__VOICES__*/').join(JSON.stringify(voices));
html = html.split('/*__FIGURES__*/').join(JSON.stringify(figures));
html = html.split('/*__GAME__*/').join(game);
fs.writeFileSync(path.join(root, 'index.html'), html);
const assetsDir = path.join(root, 'app/src/main/assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'index.html'), html);
console.log(JSON.stringify({ bytes: html.length, voices: Object.keys(voices) }));
