import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve('src-tauri/mas-tools');
const temp = mkdtempSync(join(tmpdir(), 'maqto-mas-tools-'));

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}
function fetch(url, name) {
  const file = join(temp, name);
  run('curl', ['-fL', '--retry', '2', '-o', file, url]);
  return file;
}
function extractZip(url, name, destination) {
  mkdirSync(destination, { recursive: true });
  run('unzip', ['-q', '-o', fetch(url, name), '-d', destination]);
}
function findDir(base, test) {
  if (test(base)) return base;
  for (const name of readdirSync(base, { withFileTypes: true })) {
    const path = join(base, name.name);
    if (name.isDirectory() && test(path)) return path;
  }
  throw new Error(`Expected tool layout missing under ${base}`);
}
function flattenTool(base, executable) {
  const source = findDir(base, path => readdirSync(path).includes(executable));
  if (source === base) return;
  for (const entry of readdirSync(source)) run('mv', [join(source, entry), join(base, entry)]);
  rmSync(source, { recursive: true, force: true });
}

try {
  const rife = join(root, 'rife');
  extractZip('https://github.com/moramadan91/maqto/releases/download/rife-v1/rife-macos.zip', 'rife.zip', rife);
  flattenTool(rife, 'rife-ncnn-vulkan');
  const rifeExe = join(rife, 'rife-ncnn-vulkan');
  chmodSync(rifeExe, 0o755);

  const upscale = join(root, 'upscale');
  extractZip('https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesrgan-ncnn-vulkan-20220424-macos.zip', 'upscale.zip', upscale);
  const upscaleRoot = findDir(upscale, path => readdirSync(path).includes('realesrgan-ncnn-vulkan'));
  if (upscaleRoot !== upscale) {
    for (const entry of readdirSync(upscaleRoot)) run('mv', [join(upscaleRoot, entry), join(upscale, entry)]);
    rmSync(upscaleRoot, { recursive: true, force: true });
  }
  chmodSync(join(upscale, 'realesrgan-ncnn-vulkan'), 0o755);

  const piperStage = join(temp, 'piper');
  mkdirSync(piperStage);
  run('tar', ['-xjf', fetch('https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.3/sherpa-onnx-v2.0.3-osx-universal2-shared.tar.bz2', 'piper.tar.bz2'), '-C', piperStage]);
  const piperRoot = findDir(piperStage, path => readdirSync(path).includes('bin') && readdirSync(path).includes('lib'));
  const piper = join(root, 'piper');
  mkdirSync(piper, { recursive: true });
  for (const entry of readdirSync(piperRoot)) run('mv', [join(piperRoot, entry), join(piper, entry)]);
  chmodSync(join(piper, 'bin', 'sherpa-onnx-offline-tts'), 0o755);

  const voiceClean = join(root, 'voice-clean');
  mkdirSync(voiceClean, { recursive: true });
  const deepfilter = join(voiceClean, 'deep-filter-0.5.6-aarch64-apple-darwin');
  fetch('https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-aarch64-apple-darwin', 'deep-filter');
  run('mv', [join(temp, 'deep-filter'), deepfilter]);
  chmodSync(deepfilter, 0o755);
  console.log(`MAS tools installed in ${root}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
