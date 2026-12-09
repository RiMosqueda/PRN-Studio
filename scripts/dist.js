const fs = require('fs');
const path = require('path');

async function main() {
  const target = process.argv[2] || ({ win32: 'win', darwin: 'mac' })[process.platform];
  const host = { win: 'win32', mac: 'darwin' }[target];
  if (!host || process.argv.length > 3) throw new Error('Uso: npm run dist [-- win|mac]. Plataformas: Windows x64 y macOS Intel.');
  if (process.platform !== host) {
    throw new Error(`Genera el instalador de ${target === 'mac' ? 'macOS Intel desde una Mac' : 'Windows desde Windows'} con npm run dist:${target}.`);
  }

  const { build, Platform, Arch } = require('electron-builder');
  const platform = target === 'mac' ? Platform.MAC : Platform.WINDOWS;
  const projectDir = path.join(__dirname, '..');
  const artifacts = await build({
    projectDir,
    targets: platform.createTarget(target === 'mac' ? 'dmg' : 'nsis', Arch.x64),
    publish: 'never',
  });
  const installers = artifacts.filter((file) => /\.(dmg|exe)$/i.test(file));
  if (!installers.length) throw new Error('El build no produjo ningún instalador.');
  const destination = path.join(projectDir, 'instaladores');
  fs.mkdirSync(destination, { recursive: true });
  // Copiar solo los artefactos de este build, sin recoger instaladores antiguos de dist/.
  for (const file of installers) {
    const output = path.join(destination, path.basename(file));
    fs.copyFileSync(file, output);
    console.log(`Instalador: ${output}`);
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
