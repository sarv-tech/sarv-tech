// Draws an animated Pac-Man game over the user's GitHub contribution graph.
// Usage: GITHUB_TOKEN=... node generate-pacman.mjs <username> <output-dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArcadeRenderer } from 'pacman-contribution-graph';

const [username, outputDir] = process.argv.slice(2);
const accessToken = process.env.GITHUB_TOKEN;
if (!username || !outputDir || !accessToken) {
  console.error('Usage: GITHUB_TOKEN=... node generate-pacman.mjs <username> <output-dir>');
  process.exit(1);
}

const themes = { 'github': 'pacman.svg', 'github-dark': 'pacman-dark.svg' };

mkdirSync(outputDir, { recursive: true });
for (const [gameTheme, file] of Object.entries(themes)) {
  let svg = '';
  await new Promise((resolve, reject) => {
    new ArcadeRenderer({
      game: 'pacman',
      platform: 'github',
      username,
      gameTheme,
      githubSettings: { accessToken },
      svgCallback: (result) => { svg = result; },
      gameOverCallback: resolve,
    }).start().catch(reject);
  });
  if (!svg.startsWith('<svg')) throw new Error(`No SVG was generated for ${gameTheme}`);

  // The library sets only width and height; a viewBox lets the image scale on small screens.
  svg = svg.replace(/^<svg width="(\d+)" height="(\d+)"/, '$& viewBox="0 0 $1 $2"');
  writeFileSync(join(outputDir, file), svg);
  console.log(`Wrote ${file}`);
}
