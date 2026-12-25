import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import {
  state, CARD, BLADE_X, viewOffset, GOOD, BAR_N, BAR_R, tFromScrollFrac,
  GEL, SWATCH_PALETTE, PLATE_WORDS_EN, PLATE_WORDS_AR, BUBBLE, BUBBLE_TEXT, BUBBLE_TIP,
} from './timeline.js';
import { clipPose, clipFit, CLIP_W, CLIP_STRIP_X0, CLIP_END_SCALE } from './clips.js';

const INK = 0x14302d, TEAL = 0x2fa195;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const params = new URLSearchParams(location.search);
const frozenParam = params.get('t') ?? params.get('p');
const box = document.getElementById('gl');
const RTL = document.documentElement.lang === 'ar';
const STR = RTL
  ? { pause: 'وقّف الحركة', play: 'شغّل الحركة', bubble: 'حط عنوان في الأول', title: 'أول ضوء' }
  : { pause: 'Pause animation', play: 'Play animation', bubble: BUBBLE.text, title: 'First light' };
const AR_FONT = RTL ? '"Readex Pro"' : '"IBM Plex Sans Arabic"';
// RTL only: pre-mirror TEXT drawing (translate(W,0) scale(-1,1)) so it reads
// correctly after the CSS scaleX(-1) flip of the whole canvas.
function mirrored(x, W, fn) {
  if (!RTL) { fn(); return; }
  x.save(); x.translate(W, 0); x.scale(-1, 1); fn(); x.restore();
}

// Wait for the text fonts (incl. the Arabic plates font) before drawing any
// text texture. Short timeout so a font CDN failure still shows the page.
try {
  const fonts = Promise.all([
    document.fonts.load(`600 40px ${AR_FONT}`, 'أول ضوء خرجنا للبحر مع'),
    RTL ? document.fonts.load('500 40px "Readex Pro"', 'حط عنوان في الأول')
      : document.fonts.load('500 40px "Funnel Sans"'),
    document.fonts.load('600 40px "Funnel Display"'),
  ]).catch(() => {});
  await Promise.race([fonts, new Promise((r) => setTimeout(r, 3000))]);
} catch (e) { /* fall back to system fonts */ }

// ---------- Paper-cut pictures (canvas 2D) ----------
function roundRect(x, a, b, w, h, r) {
  x.beginPath(); x.moveTo(a + r, b); x.arcTo(a + w, b, a + w, b + h, r); x.arcTo(a + w, b + h, a, b + h, r);
  x.arcTo(a, b + h, a, b, r); x.arcTo(a, b, a + w, b, r); x.closePath();
}
function boatShape(x, bx, by, s, fill, dx, dy) {
  x.fillStyle = fill;
  x.beginPath();
  x.moveTo(bx + dx - 52 * s, by + dy); x.lineTo(bx + dx + 52 * s, by + dy); x.lineTo(bx + dx + 30 * s, by + dy + 26 * s);
  x.lineTo(bx + dx - 30 * s, by + dy + 26 * s); x.closePath(); x.fill();
  x.beginPath();
  x.moveTo(bx + dx, by + dy); x.lineTo(bx + dx, by + dy - 44 * s); x.lineTo(bx + dx + 34 * s, by + dy); x.closePath(); x.fill();
  x.beginPath();
  x.moveTo(bx + dx, by + dy); x.lineTo(bx + dx, by + dy - 36 * s); x.lineTo(bx + dx - 28 * s, by + dy); x.closePath(); x.fill();
}
function drawBoat(x, bx, by, s, shadowCol) {
  boatShape(x, bx, by, s, shadowCol, 9 * s, 7 * s);
  boatShape(x, bx, by, s, '#ffffff', 0, 0);
}
function hexLerp(a, b, u) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * u)).join(',')})`;
}
function skyBands(x, px, py, pw, y1) { // 4 flat paper bands #f7c98a -> #f3a07a
  const bh = (y1 - py) / 4;
  for (let i = 0; i < 4; i++) { x.fillStyle = hexLerp('#f7c98a', '#f3a07a', i / 4); x.fillRect(px, py + i * bh, pw, bh + 1); }
}
function gradedScene(x, px, py, pw, ph, boatX, boatY, boatS, sunX, sunY, sunR, phase) {
  const horizon = py + ph * 0.58;
  skyBands(x, px, py, pw, horizon);
  x.fillStyle = '#0f4f4a'; x.fillRect(px, horizon, pw, py + ph - horizon); // deep teal sea
  x.fillStyle = '#f0a24a'; x.beginPath(); x.arc(sunX, sunY, sunR, 0, 7); x.fill(); // low sun
  x.save(); // orange sun path on the sea
  x.beginPath(); x.rect(px, horizon, pw, py + ph - horizon); x.clip();
  const grd = x.createLinearGradient(0, horizon, 0, py + ph);
  grd.addColorStop(0, 'rgba(240,162,74,.75)'); grd.addColorStop(1, 'rgba(240,162,74,.08)');
  x.fillStyle = grd;
  x.beginPath(); x.moveTo(sunX - sunR * 0.55, horizon); x.lineTo(sunX + sunR * 0.55, horizon);
  x.lineTo(sunX + sunR * 1.15, py + ph); x.lineTo(sunX - sunR * 1.15, py + ph); x.closePath(); x.fill();
  x.fillStyle = 'rgba(247,217,160,.8)';
  for (let r = 0; r < 9; r++) {
    const yy = horizon + 14 + r * (ph * 0.42 / 9), ww = sunR * (0.4 + r * 0.09);
    const off = Math.sin(phase + r * 1.7) * 10;
    x.fillRect(sunX - ww / 2 + off, yy, ww, 4);
  }
  x.restore();
  x.strokeStyle = 'rgba(255,255,255,.5)'; x.lineWidth = 4;
  for (const wy of [horizon + 42, horizon + 84]) {
    x.beginPath();
    for (let wx = px - 6; wx <= px + pw + 6; wx += 8) {
      const yy = wy + 5 * Math.sin((wx - px) * 0.045 + phase + wy);
      if (wx === px - 6) x.moveTo(wx, yy); else x.lineTo(wx, yy);
    }
    x.stroke();
  }
  drawBoat(x, boatX, boatY, boatS, '#f7d9a0'); // warm side in the graded light
  return horizon;
}
function cardCanvas(i, graded) {
  const c = document.createElement('canvas'); c.width = 500; c.height = 360;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, 500, 360);
  const px = 24, py = 22, pw = 452, ph = 282;
  const horizon = py + ph * 0.58;
  x.save(); x.beginPath(); x.rect(px, py, pw, ph); x.clip();
  if (!graded) {
    if (i === 2) { x.translate(250, 180); x.rotate(-0.11); x.translate(-250, -180); }
    x.fillStyle = '#e9f1ee'; x.fillRect(px - 40, py - 40, pw + 80, ph * 0.58 + 40);
    x.fillStyle = '#17786d'; x.fillRect(px - 40, horizon, pw + 80, ph * 0.42 + 40);
    x.fillStyle = '#f0b24a'; x.beginPath(); x.arc(px + pw * 0.78, py + 58, 38, 0, 7); x.fill();
    x.strokeStyle = 'rgba(255,255,255,.55)'; x.lineWidth = 4;
    for (const wy of [horizon + 42, horizon + 84]) {
      x.beginPath();
      for (let wx = px - 40; wx <= px + pw + 40; wx += 8) {
        const yy = wy + 5 * Math.sin((wx - px) * 0.045 + wy);
        if (wx === px - 40) x.moveTo(wx, yy); else x.lineTo(wx, yy);
      }
      x.stroke();
    }
    if (i === 2) drawBoat(x, px + pw - 6, horizon - 14, 1.8, '#2fa195');
    else drawBoat(x, px + 100 + i * 22, horizon - 46, 1.8, '#2fa195');
    if (i === 5) { x.fillStyle = 'rgba(8,26,24,.84)'; x.fillRect(px - 40, py - 40, pw + 80, ph + 80); }
    if (i === 6) {
      const g = x.createRadialGradient(250, 300, 10, 250, 300, 150);
      g.addColorStop(0, 'rgba(216,168,134,.96)'); g.addColorStop(0.55, 'rgba(210,160,128,.85)'); g.addColorStop(1, 'rgba(210,160,128,0)');
      x.fillStyle = g; x.beginPath(); x.ellipse(250, 300, 135, 105, -0.4, 0, 7); x.fill();
      x.fillStyle = 'rgba(240,220,200,.5)';
      x.beginPath(); x.ellipse(285, 245, 34, 24, -0.4, 0, 7); x.fill();
    }
  } else {
    gradedScene(x, px, py, pw, ph, px + 100 + i * 22, horizon - 46, 1.8, px + pw * 0.78, horizon - 34, 40, i * 1.3);
  }
  x.restore();
  x.fillStyle = '#14302d';
  for (let k = 0; k < 8; k++) { const sx = px + 20 + k * 54; roundRect(x, sx, 326, 24, 12, 4); x.fill(); }
  return c;
}
function canvasTex(c) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function gradedMaterial(i) { // plain picture, shader-mixed to graded by world x
  const mat = new THREE.MeshStandardMaterial({ map: canvasTex(cardCanvas(i, false)), roughness: 0.85, metalness: 0 });
  const gTex = canvasTex(cardCanvas(i, true));
  mat.customProgramCacheKey = () => 'graded-card-' + i;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGraded = { value: gTex };
    shader.uniforms.uEdge = { value: 2.6 };
    shader.uniforms.uGelOn = { value: 0 };
    mat.userData.shader = shader;
    shader.vertexShader = 'varying float vWx;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvWx = (modelMatrix * vec4(position, 1.0)).x;');
    shader.fragmentShader = 'varying float vWx;\nuniform sampler2D uGraded;\nuniform float uEdge;\nuniform float uGelOn;\n' +
      shader.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\n{ vec4 gTex = texture2D(uGraded, vMapUv); float gf = (1.0 - smoothstep(uEdge - 0.004, uEdge + 0.004, vWx)) * uGelOn; diffuseColor.rgb = mix(diffuseColor.rgb, gTex.rgb, gf); }');
  };
  return mat;
}

// ---------- Renderer / scene ----------
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
} catch (e) {
  document.getElementById('preview').hidden = false;
  throw e;
}
renderer.toneMapping = THREE.NoToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
box.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(17, 1, 1, 160);

const sun = new THREE.DirectionalLight(0xfff8ee, 2.7);
sun.position.set(-6, 9, 7);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048); // the one shadow map, following the active room
sun.shadow.camera.left = -5; sun.shadow.camera.right = 5;
sun.shadow.camera.top = 5; sun.shadow.camera.bottom = -5;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 40;
sun.shadow.bias = -0.0004; sun.shadow.radius = 4;
sun.shadow.camera.updateProjectionMatrix();
scene.add(sun, sun.target);
sun.target.position.set(0.6, 1, 0);
scene.add(new THREE.HemisphereLight(0xe8f2f2, 0xe2d8c6, 1.3));

{ // soft contact shadow under the plinth
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(128, 128, 40, 128, 128, 126);
  g.addColorStop(0, 'rgba(20,48,45,.34)'); g.addColorStop(1, 'rgba(20,48,45,0)');
  x.fillStyle = g; x.fillRect(0, 0, 256, 256);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(20, 8.4),
    new THREE.MeshBasicMaterial({ map: canvasTex(c), transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.set(0.8, -0.36, -0.3);
  scene.add(m);
}

// Shadow catchers per room (dynamic objects are the only casters).
function catcher(w, h, pos, rot = [-Math.PI / 2, 0, 0]) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.ShadowMaterial({ opacity: 0.18 }));
  m.position.set(...pos); m.rotation.set(...rot); m.receiveShadow = true;
  scene.add(m); return m;
}
catcher(6.04, 0.56, [0.6, 0.921, 0.06]);                       // cutting bench
catcher(3.2, 0.56, [5.2, 0.921, 0.06]);                        // bench extension (sound)
catcher(4.8, 3.1, [0, 0.034, -0.45]);                           // cutting floor
catcher(3.9, 0.6, [4.8, 1.154, -0.85]);                        // sound table top
catcher(4.8, 2.75, [4.8, 0.034, -0.275]);                       // sound floor, ends before the wall: bar shadows would clip into dashes there
catcher(5.42, 0.56, [0.71, 3.801, 0.06]);                      // upper bench top
catcher(4.8, 3.1, [4.8, 2.894, -0.45]);                         // colour floor
catcher(4.8, 3.1, [0, 2.894, -0.45]);                           // titles floor
catcher(4.8, 3.1, [0, 5.784, -0.45]);                          // terrace deck
catcher(3.8, 3.1, [5.3, 5.784, -0.45]);                        // Claude floor

// ---------- Model (or placeholder boxes if model.glb is missing) ----------
const texLoader = new THREE.TextureLoader();
function bakeMat(file) {
  const t = texLoader.load(file, undefined, undefined,
    () => console.warn('bake texture failed:', file));
  t.colorSpace = THREE.SRGBColorSpace; t.flipY = false;
  t.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter;
  return new THREE.MeshBasicMaterial({ map: t });
}
function placeholder() {
  const g = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  const add = (sx, sy, sz, x, y, z) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), white);
    m.position.set(x, y, z); g.add(m);
  };
  add(16.4, 0.35, 5.8, 0.8, -0.175, -0.3);
  add(4.8, 2.7, 0.12, 0, 1.35, -2); add(4.8, 2.7, 0.12, 4.8, 1.35, -2);
  add(9.6, 0.16, 3.1, 2.4, 2.78, -0.45);
  add(6.04, 0.05, 0.56, 0.6, 0.895, 0.06);
  add(4.5, 0.87, 0.08, -4.6, 0.44, 0.06);
  add(1.1, 0.03, 0.55, 0.8, 0.015, 0.775);
  add(1.1, 0.5, 0.03, 0.8, 0.25, 1.035); add(1.1, 0.5, 0.03, 0.8, 0.25, 0.515);
  add(0.03, 0.5, 0.55, 0.265, 0.25, 0.775); add(0.03, 0.5, 0.55, 1.335, 0.25, 0.775);
  add(0.12, 2.12, 0.12, BLADE_X, 1.06, -0.16); add(0.12, 2.12, 0.12, BLADE_X, 1.06, 0.28);
  add(0.14, 0.12, 0.6, BLADE_X, 2.06, 0.06);
  return g;
}
// RTL: split the "Aa" letter triangles out of the rest mesh (found by the
// same world-position box as build.py aa_uv_boost) and mirror them about
// their own centre in x, with winding reversed so front faces still render.
// Rest mesh node has an identity transform, so local == world here.
function splitAaLetters(root) {
  let restMesh = null;
  root.traverse((o) => { if (o.isMesh && o.name === 'rest') restMesh = o; });
  if (!restMesh || !restMesh.geometry.index || !restMesh.geometry.attributes.position) return;
  const geo = restMesh.geometry, pos = geo.attributes.position, idx = geo.index.array;
  const flagged = new Uint8Array(idx.length / 3);
  let minX = Infinity, maxX = -Infinity, found = 0;
  for (let t = 0; t < idx.length; t += 3) {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < 3; k++) { const vi = idx[t + k]; cx += pos.getX(vi); cy += pos.getY(vi); cz += pos.getZ(vi); }
    cx /= 3; cy /= 3; cz /= 3;
    if (cy > 3.86 && cy < 5.15 && cz > -1.85 && cz < -0.75 && cx > -1.7 && cx < 1.7) {
      flagged[t / 3] = 1; found++;
      for (let k = 0; k < 3; k++) { const vi = idx[t + k]; minX = Math.min(minX, pos.getX(vi)); maxX = Math.max(maxX, pos.getX(vi)); }
    }
  }
  if (!found) return;
  const centreX = (minX + maxX) / 2;
  const keepIdx = [], aaIdx = [];
  for (let t = 0; t < idx.length; t += 3) {
    if (flagged[t / 3]) aaIdx.push(idx[t + 2], idx[t + 1], idx[t]);
    else keepIdx.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  geo.setIndex(keepIdx);
  const aaGeo = geo.clone();
  const aaPos = aaGeo.attributes.position;
  for (let vi = 0; vi < aaPos.count; vi++) aaPos.setX(vi, 2 * centreX - aaPos.getX(vi));
  aaGeo.setIndex(aaIdx);
  const aaMesh = new THREE.Mesh(aaGeo, restMesh.material);
  aaMesh.name = 'Aa-rtl';
  restMesh.parent.add(aaMesh);
}
let assetsDone = false;
// Model and both bakes must be in before the first paint, or the model shows black.
THREE.DefaultLoadingManager.onLoad = () => { assetsDone = true; };
const asset = (f) => new URL(f, import.meta.url).href; // same folder as this file, whatever page loads it
new GLTFLoader().load(asset('model.glb'), (gltf) => {
  const small = Math.min(window.innerWidth, window.innerHeight) < 600;
  const sfx = small ? '-2k' : '';
  const room = bakeMat(asset(`bake-room${sfx}.webp`)), rest = bakeMat(asset(`bake-rest${sfx}.webp`)), out = bakeMat(asset(`bake-out${sfx}.webp`));
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (o.name === 'room') o.material = room;
    else if (o.name === 'out') o.material = out;
    else if (o.name === 'rest' || o.name === 'screen') o.material = rest;
  });
  if (RTL) splitAaLetters(gltf.scene);
  scene.add(gltf.scene);
}, undefined, (err) => {
  console.warn('model.glb missing — using placeholder boxes', err);
  scene.add(placeholder());
  assetsDone = true;
});

// ---------- Blade + cards ----------
const bladeMat = new THREE.MeshStandardMaterial({ color: TEAL, roughness: 0.45, metalness: 0.15 });
const blade = new THREE.Group();
const bladeShape = new THREE.Shape();
bladeShape.moveTo(-0.15, 0.055); bladeShape.lineTo(0.15, 0);
bladeShape.lineTo(0.15, 0.34); bladeShape.lineTo(-0.15, 0.34); bladeShape.closePath();
const bladeHole = new THREE.Path();
bladeHole.absarc(0, 0.20, 0.045, 0, Math.PI * 2, true);
bladeShape.holes.push(bladeHole);
const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, { depth: 0.045, bevelEnabled: false });
bladeGeo.translate(0, 0, -0.0225);
bladeGeo.rotateY(Math.PI / 2);
blade.add(new THREE.Mesh(bladeGeo, bladeMat));
const bladeTop = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.08, 0.34), bladeMat);
bladeTop.position.y = 0.37;
blade.add(bladeTop);
blade.traverse((o) => { o.castShadow = true; });
blade.position.set(BLADE_X, 1.6, 0.06);
scene.add(blade);

const cardGeo = new THREE.BoxGeometry(CARD.w, CARD.h, CARD.t);
const cards = [];
const goodMats = [];
for (let i = 0; i < 8; i++) {
  const mat = GOOD.includes(i)
    ? gradedMaterial(i)
    : new THREE.MeshStandardMaterial({ map: canvasTex(cardCanvas(i, false)), roughness: 0.85, metalness: 0 });
  if (GOOD.includes(i)) goodMats.push(mat);
  const m = new THREE.Mesh(cardGeo, mat);
  m.castShadow = true;
  cards.push(m); scene.add(m);
}

// ---------- Live props ----------
// Reused temporaries: no allocation or disposal per frame.
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpV = new THREE.Vector3(), tmpS = new THREE.Vector3();
const tmpC = new THREE.Color(), whiteC = new THREE.Color(0xffffff), tealC = new THREE.Color(TEAL), coralC = new THREE.Color(0xe4604a);
const tealMat = new THREE.MeshStandardMaterial({ color: TEAL, roughness: 0.45, metalness: 0.1 });
function boxMesh(w, h, d, mat) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.castShadow = true; scene.add(m); return m;
}

// Sound bars (instanced cylinders, origin at base).
const barGeo = new THREE.CylinderGeometry(BAR_R, BAR_R, 1, 10);
barGeo.translate(0, 0.5, 0);
const barsMesh = new THREE.InstancedMesh(barGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55 }), BAR_N);
barsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
barsMesh.castShadow = true;
for (let i = 0; i < BAR_N; i++) barsMesh.setColorAt(i, coralC);
scene.add(barsMesh);

// Leveller: teal bar + two thin rods to the ceiling.
const leveller = new THREE.Group();
const levBar = new THREE.Mesh(new THREE.BoxGeometry(3.76, 0.05, 0.12), tealMat);
levBar.castShadow = true;
leveller.add(levBar);
const rodGeo = new THREE.CylinderGeometry(0.008, 0.008, 1, 8);
rodGeo.translate(0, 0.5, 0);
const levRods = [3.1, 6.5].map((rx) => {
  const r = new THREE.Mesh(rodGeo, tealMat);
  r.position.set(rx - 4.8, 0.025, 0); r.castShadow = true; leveller.add(r); return r;
});
leveller.position.set(4.8, 2.45, -0.85);
scene.add(leveller);

// Lift plates.
const plate1Mesh = boxMesh(1, 1, 1, tealMat);
const plate2Mesh = boxMesh(1, 1, 1, tealMat);

// Swatch panels (own material each for the palette lerp).
const swatchGeo = new THREE.BoxGeometry(0.52, 1.35, 0.04);
const swatches = SWATCH_PALETTE.map((hex) => {
  const m = new THREE.Mesh(swatchGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8 }));
  m.castShadow = true; m.userData.palette = new THREE.Color(hex);
  scene.add(m); return m;
});

// Gel frame: slim white frame + amber translucent pane.
const gelGroup = new THREE.Group();
{
  const fm = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
  const fb = (w, h, x, y) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), fm);
    b.position.set(x, y, 0); b.castShadow = true; gelGroup.add(b);
  };
  fb(0.80, 0.045, 0, 0.4025); fb(0.80, 0.045, 0, -0.4025);
  fb(0.045, 0.85, -0.3775, 0); fb(0.045, 0.85, 0.3775, 0);
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(0.71, 0.76),
    new THREE.MeshStandardMaterial({ color: 0xf2a65a, transparent: true, opacity: 0.42, side: THREE.DoubleSide, depthWrite: false, roughness: 0.4 }));
  gelGroup.add(pane);
}
gelGroup.position.set(GEL.x0, GEL.yBot + GEL.h / 2, GEL.z);
scene.add(gelGroup);

// Caption plates: English front, Arabic back (canvas pre-rotated 180 degrees
// so it reads upright after the half-turn around the long axis).
function plateTexture(word, arabic, back = false) {
  const c = document.createElement('canvas'); c.width = 420; c.height = 100;
  const x = c.getContext('2d');
  x.fillStyle = '#2fa195'; x.fillRect(0, 0, 420, 100);
  x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  const fontFor = (s) => `600 ${s}px ${arabic ? `${AR_FONT}, sans-serif` : '"Funnel Display", "Funnel Sans", sans-serif'}`;
  if (back && RTL) { // back view + CSS mirror = vertical flip in texture space
    x.translate(210, 50); x.scale(1, -1); x.translate(-210, -50);
  } else if (back) { // pre-rotated 180 so it reads upright after the half-turn
    x.translate(210, 50); x.rotate(Math.PI); x.translate(-210, -50);
  } else if (RTL) { // pre-mirror so it reads correctly after the CSS flip
    x.translate(420, 0); x.scale(-1, 1);
  }
  if (arabic) x.direction = 'rtl';
  let size = arabic ? 54 : 62;
  x.font = fontFor(size);
  while (x.measureText(word).width > 380 && size > 24) {
    size -= 3;
    x.font = fontFor(size);
  }
  x.fillText(word, 210, 54);
  return canvasTex(c);
}
const plateGeo = new THREE.BoxGeometry(0.42, 0.10, 0.014);
const captionPlates = PLATE_WORDS_EN.map((word, i) => {
  // EN page: front English, back Arabic. AR page: front Arabic, back English,
  // words by world index reversed (index 0 is rightmost on screen in RTL).
  const frontWord = RTL ? PLATE_WORDS_AR[4 - i] : word;
  const backWord = RTL ? PLATE_WORDS_EN[4 - i] : PLATE_WORDS_AR[i];
  const mats = [tealMat, tealMat, tealMat, tealMat,
    new THREE.MeshStandardMaterial({ map: plateTexture(frontWord, RTL, false), roughness: 0.6 }),
    new THREE.MeshStandardMaterial({ map: plateTexture(backWord, !RTL, true), roughness: 0.6 })];
  const m = new THREE.Mesh(plateGeo, mats);
  m.castShadow = true; scene.add(m); return m;
});

// Title card ("First light", teal, lands as the new first card).
const titleCardMesh = (() => {
  const c = document.createElement('canvas'); c.width = 500; c.height = 360;
  const x = c.getContext('2d');
  x.fillStyle = '#2fa195'; x.fillRect(0, 0, 500, 360);
  x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  let tSize = 76;
  x.font = RTL ? `600 ${tSize}px ${AR_FONT}, sans-serif` : '600 76px "Funnel Display", "Funnel Sans", sans-serif';
  if (RTL) x.direction = 'rtl';
  while (x.measureText(STR.title).width > 440 && tSize > 30) { tSize -= 4; x.font = `600 ${tSize}px ${AR_FONT}, sans-serif`; }
  mirrored(x, 500, () => x.fillText(STR.title, 250, 182));
  const front = new THREE.MeshStandardMaterial({ map: canvasTex(c), roughness: 0.7 });
  const m = new THREE.Mesh(cardGeo, [tealMat, tealMat, tealMat, tealMat, front, tealMat]);
  m.castShadow = true; scene.add(m); return m;
})();

// Speech bubble: rounded white box + tail, unfolding upward from the tail.
// Group origin is the body centre; the inner group pivots on the tail tip.
const bubbleGroup = new THREE.Group();
const bubbleInner = new THREE.Group();
const TIP_OFF = BUBBLE_TIP;
{
  const w = BUBBLE.w / 2, h = BUBBLE.h / 2, r = 0.20;
  const shape = new THREE.Shape();
  shape.moveTo(-w + r, -h); shape.lineTo(w - r, -h); shape.absarc(w - r, -h + r, r, -Math.PI / 2, 0);
  shape.lineTo(w, h - r); shape.absarc(w - r, h - r, r, 0, Math.PI / 2);
  shape.lineTo(-w + r, h); shape.absarc(-w + r, h - r, r, Math.PI / 2, Math.PI);
  shape.lineTo(-w, -h + r); shape.absarc(-w + r, -h + r, r, Math.PI, Math.PI * 1.5);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: false });
  geo.translate(0, 0, -0.025);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 });
  const bodyOff = new THREE.Vector3(-TIP_OFF.x, -TIP_OFF.y, 0);
  const body = new THREE.Mesh(geo, bodyMat);
  body.position.copy(bodyOff); body.castShadow = true;
  bubbleInner.add(body);
  const tailShape = new THREE.Shape();
  tailShape.moveTo(0.35, -h); tailShape.lineTo(0.95, -h); tailShape.lineTo(TIP_OFF.x, TIP_OFF.y); tailShape.closePath();
  const tailGeo = new THREE.ExtrudeGeometry(tailShape, { depth: 0.05, bevelEnabled: false });
  tailGeo.translate(0, 0, -0.025);
  const tail = new THREE.Mesh(tailGeo, bodyMat);
  tail.position.copy(bodyOff); tail.castShadow = true;
  bubbleInner.add(tail);
  bubbleInner.userData.bodyOff = bodyOff;
}
const bubbleCanvas = document.createElement('canvas');
bubbleCanvas.width = 1230; bubbleCanvas.height = 300;
const bubbleTex = canvasTex(bubbleCanvas);
const bubbleTextMesh = new THREE.Mesh(new THREE.PlaneGeometry(BUBBLE_TEXT.w, BUBBLE_TEXT.h),
  new THREE.MeshBasicMaterial({ map: bubbleTex, transparent: true, toneMapped: false }));
bubbleTextMesh.position.set(bubbleInner.userData.bodyOff.x, bubbleInner.userData.bodyOff.y, 0.03);
bubbleInner.add(bubbleTextMesh);
bubbleInner.position.set(TIP_OFF.x, TIP_OFF.y, 0); // origin at the tail tip
bubbleGroup.add(bubbleInner);
bubbleGroup.position.set(BUBBLE.x, BUBBLE.y, BUBBLE.z);
bubbleGroup.rotation.z = -0.05;
scene.add(bubbleGroup);
let bubbleTypedCount = -1;
function drawBubbleText(count) {
  const x = bubbleCanvas.getContext('2d');
  x.clearRect(0, 0, 1230, 300);
  const word = STR.bubble.slice(0, count);
  if (!word) { bubbleTex.needsUpdate = true; return; }
  x.fillStyle = '#14302d'; x.textBaseline = 'middle';
  const fontFor = (s) => RTL ? `500 ${s}px ${AR_FONT}, system-ui, sans-serif` : `500 ${s}px "Funnel Sans", system-ui, sans-serif`;
  let size = 112;
  x.font = fontFor(size);
  while (x.measureText(STR.bubble).width > 1150 && size > 30) {
    size -= 4; x.font = fontFor(size);
  }
  if (RTL) {
    x.direction = 'rtl'; x.textAlign = 'right';
    mirrored(x, 1230, () => x.fillText(word, 1190, 156));
  } else x.fillText(word, 40, 156);
  bubbleTex.needsUpdate = true;
}

// Premiere screen: live plane just in front of the screen face.
const filmCanvas = document.createElement('canvas');
filmCanvas.width = 1430; filmCanvas.height = 795;
const filmTex = canvasTex(filmCanvas);
const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.86, 1.59),
  new THREE.MeshBasicMaterial({ map: filmTex, toneMapped: false }));
screenMesh.position.set(0, 7.085, -1.55);
scene.add(screenMesh);
function drawFilm(t, lit = 1) {
  const x = filmCanvas.getContext('2d');
  const W = 1430, H = 795, horizon = H * 0.62;
  const local = Math.max(0, t - 5.18);
  if (local < 0.22) { // title card
    gradedScene(x, 0, 0, W, H, -400, horizon - 10, 2.2, W * 0.5, horizon - 80, 95, 0);
    x.fillStyle = '#2fa195'; roundRect(x, W / 2 - 330, H / 2 - 85, 660, 170, 18); x.fill();
    x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = RTL ? `600 92px ${AR_FONT}, sans-serif` : '600 92px "Funnel Display", "Funnel Sans", sans-serif';
    if (RTL) x.direction = 'rtl';
    mirrored(x, W, () => x.fillText(STR.title, W / 2, H / 2 + 4));
  } else {
    // Ends (t=6, local 0.82) at u~0.72: boat right of middle, near the sun.
    const u = Math.min(1, Math.max(0, (local - 0.22) / 0.83));
    const bx = -180 + (W + 360) * u;
    const by = horizon - 95 + Math.sin(t * 9) * 7;
    gradedScene(x, 0, 0, W, H, bx, by, 2.2, W * 0.72, horizon - 130, 72, t * 14);
    const shown = Math.floor(Math.min(1, Math.max(0, (local - 0.30) / 0.50)) * 5 + 0.999);
    x.font = RTL ? `600 42px ${AR_FONT}, sans-serif` : '600 42px "Funnel Display", "Funnel Sans", sans-serif';
    const filmWords = RTL ? PLATE_WORDS_AR.slice().reverse() : PLATE_WORDS_EN;
    filmWords.forEach((word, i) => {
      if (i >= shown) return;
      const pw = 210, px = W / 2 - (5 * pw + 4 * 18) / 2 + i * (pw + 18);
      x.fillStyle = '#2fa195'; roundRect(x, px, H - 118, pw, 72, 10); x.fill();
      x.fillStyle = '#ffffff'; x.textAlign = 'center'; x.textBaseline = 'middle';
      if (RTL) { x.direction = 'rtl'; mirrored(x, 2 * (px + pw / 2), () => x.fillText(word, px + pw / 2, H - 80)); }
      else x.fillText(word, px + pw / 2, H - 80);
    });
  }
  if (lit < 1) { x.fillStyle = `rgba(255,255,255,${1 - lit})`; x.fillRect(0, 0, W, H); }
  filmTex.needsUpdate = true;
}
let filmRedrawKey = -1;

// ---------- Scroll: t from the weighted section; spring (critically damped, 0.16s) ----------
const section = document.getElementById('scroll');
const copies = [...document.querySelectorAll('.copy')];
const headerEl = document.querySelector('header');
// The logo shows only on the full-house frames: it fades out as the camera
// zooms in and returns once it has pulled back out.
function logoOpacity(t) {
  const k = (a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));
  return 1 - k(0.20, 0.28) + k(5.80, 5.95);
}
const ranges = copies.map((el) => el.dataset.range.split(',').map(Number));
const clampT = (v) => Math.min(6, Math.max(0, Number.isFinite(v) ? v : 0));
let target = frozenParam !== null ? clampT(parseFloat(frozenParam)) : 0;
let tDisp = target, vel = 0;
function scrollTarget() {
  if (frozenParam !== null) return target;
  const r = section.getBoundingClientRect();
  const total = section.offsetHeight - innerHeight;
  if (total <= 0) return 0;
  const f = Math.min(1, Math.max(0, -r.top / total));
  return tFromScrollFrac(f);
}
function spring(dt) {
  const w = 1 / 0.16, steps = Math.max(1, Math.ceil(dt / 0.008));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    vel += (w * w * (target - tDisp) - 2 * w * vel) * h;
    tDisp += vel * h;
  }
}

// ---------- Apply timeline state (render on change only) ----------
let lastT = -1, lastW = 0, lastH = 0, lastPortrait = null;
const lastFocus = [1e9, 1e9, 1e9];
function apply() {
  const w = box.clientWidth, h = box.clientHeight;
  const portrait = h > w * 1.05;
  const sizeChanged = w !== lastW || h !== lastH;
  if (sizeChanged) {
    const dpr = Math.min(devicePixelRatio || 1, innerWidth < 768 ? 1.75 : 2);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    lastW = w; lastH = h;
  }
  const needRender = assetsDone && !box.classList.contains('ready');
  if (!sizeChanged && !needRender && Math.abs(tDisp - lastT) < 1e-7 && portrait === lastPortrait) return;
  lastT = tDisp; lastPortrait = portrait;

  const s = state(tDisp, portrait);
  blade.position.y = s.bladeY;
  for (let i = 0; i < 8; i++) {
    const c = s.cards[i];
    cards[i].position.set(c.x, c.y, c.z);
    cards[i].rotation.set(c.rx, c.ry, c.rz);
  }
  for (const mat of goodMats) {
    const sh = mat.userData.shader;
    if (sh) { sh.uniforms.uEdge.value = s.gel.trailingEdge; sh.uniforms.uGelOn.value = tDisp >= 2.22 ? 1 : 0; }
  }
  // Title card
  titleCardMesh.visible = s.titleCard.visible;
  titleCardMesh.position.set(s.titleCard.x, s.titleCard.y, s.titleCard.z);
  titleCardMesh.rotation.set(s.titleCard.rx, s.titleCard.ry, s.titleCard.rz);
  // Bars
  barsMesh.visible = tDisp >= 1.0;
  if (barsMesh.visible) {
    for (let i = 0; i < BAR_N; i++) {
      const b = s.bars[i];
      tmpV.set(b.x, b.baseY, b.z); tmpS.set(1, Math.max(0.001, b.h), 1);
      tmpM.compose(tmpV, tmpQ, tmpS);
      barsMesh.setMatrixAt(i, tmpM);
      tmpC.copy(coralC).lerp(tealC, b.tealK);
      barsMesh.setColorAt(i, tmpC);
    }
    barsMesh.instanceMatrix.needsUpdate = true;
    if (barsMesh.instanceColor) barsMesh.instanceColor.needsUpdate = true;
  }
  // Leveller
  leveller.visible = s.leveller.visible;
  leveller.position.y = s.leveller.bottomY + 0.025;
  for (const r of levRods) r.scale.y = Math.max(0.01, 2.70 - (s.leveller.bottomY + 0.05));
  // Lift plates
  plate1Mesh.visible = s.plate1.visible;
  plate1Mesh.scale.set(s.plate1.x2 - s.plate1.x1, 0.02, s.plate1.z2 - s.plate1.z1);
  plate1Mesh.position.set(s.plate1.cx, s.plate1.topY - 0.01, s.plate1.cz);
  plate2Mesh.visible = s.plate2.visible;
  plate2Mesh.scale.set(s.plate2.x2 - s.plate2.x1, 0.02, s.plate2.z2 - s.plate2.z1);
  plate2Mesh.position.set(s.plate2.cx, s.plate2.topY - 0.01, s.plate2.cz);
  // Gel + swatches
  gelGroup.visible = s.gel.visible;
  gelGroup.position.x = s.gel.x;
  const swOn = tDisp >= 2.05;
  swatches.forEach((m, i) => {
    const sw = s.swatches[i];
    m.visible = swOn;
    m.position.set(sw.x, sw.y, sw.z);
    m.rotation.set(sw.rx, 0, 0);
    m.material.color.copy(whiteC).lerp(m.userData.palette, sw.graded);
  });
  // Caption plates
  captionPlates.forEach((m, i) => {
    const p = s.plates[i];
    m.visible = p.visible;
    m.position.set(p.x, p.y, p.z);
    m.rotation.set(p.rx, p.ry, p.rz);
  });
  // Bubble
  bubbleGroup.visible = s.bubble.visible;
  bubbleGroup.scale.set(s.bubble.scale, s.bubble.scale, s.bubble.scale);
  // Scale about the tail tip, so a scaled-up (phone) bubble grows away from
  // the person instead of off the right edge of the frame.
  bubbleGroup.position.set(
    BUBBLE.x + TIP_OFF.x * (1 - s.bubble.scale),
    BUBBLE.y + TIP_OFF.y * (1 - s.bubble.scale), BUBBLE.z);
  bubbleInner.scale.y = s.bubble.scaleY;
  bubbleInner.scale.x = 0.35 + 0.65 * s.bubble.unfold;
  const typedCount = Math.round(s.bubble.typed * STR.bubble.length);
  if (typedCount !== bubbleTypedCount) { bubbleTypedCount = typedCount; drawBubbleText(typedCount); }
  // Premiere screen (canvas redrawn only when t changes)
  screenMesh.visible = s.screen.visible;
  if (s.screen.visible) {
    const key = Math.round(tDisp * 240);
    if (key !== filmRedrawKey) { filmRedrawKey = key; drawFilm(tDisp, s.screen.lit); }
  }
  // Shadow map follows the active room
  const f = s.shadowFocus;
  if (Math.abs(f[0] - lastFocus[0]) > 0.01 || Math.abs(f[1] - lastFocus[1]) > 0.01 || Math.abs(f[2] - lastFocus[2]) > 0.01) {
    lastFocus[0] = f[0]; lastFocus[1] = f[1]; lastFocus[2] = f[2];
    sun.target.position.set(f[0], f[1], f[2]);
    sun.position.set(f[0] - 6.6, f[1] + 8, f[2] + 7);
  }
  // Camera + view offset
  camera.position.set(...s.camera.pos);
  camera.lookAt(...s.camera.look);
  camera.fov = 17;
  const vo = viewOffset(tDisp, portrait, w / h);
  if (vo.k !== 1 || vo.q !== 0) camera.setViewOffset(w, h, (0.5 - (0.5 + vo.q) / vo.k) * w, (0.5 - (0.5 + (vo.qy || 0)) / vo.k) * h, w / vo.k, h / vo.k);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();

  copies.forEach((el, i) => el.classList.toggle('on', tDisp >= ranges[i][0] && tDisp < ranges[i][1]));
  const logoO = logoOpacity(tDisp);
  headerEl.style.opacity = String(logoO);
  headerEl.style.visibility = logoO < 0.05 ? 'hidden' : 'visible';
  renderer.render(scene, camera);
  if (assetsDone && !box.classList.contains('ready')) box.classList.add('ready');
  window.__t = tDisp;
  window.__p = tDisp;
}

// ---------- Pause the 3D loop while the stage is fully out of view ----------
let stageInView = true;
if ('IntersectionObserver' in window) {
  const stageObserver = new IntersectionObserver((entries) => {
    for (const e of entries) stageInView = e.isIntersecting;
  }, { threshold: 0 });
  stageObserver.observe(document.querySelector('.stage'));
}

// ---------- Floating clips (SPEC7): driven here, no second rAF loop ----------
// Only transform/opacity (and the SVG boat/sun custom properties) change.
// apply() above still does nothing while t is unchanged, so clip-only
// motion never re-renders the WebGL scene.
const clipsEl = document.getElementById('clips');
const clipCards = clipsEl ? [...clipsEl.querySelectorAll('.clip-card')] : [];
const clipPlayhead = clipsEl ? clipsEl.querySelector('.clip-playhead') : null;
const clipToggle = document.getElementById('clip-toggle');
const stageEl = document.querySelector('.stage');
const clipsDesktop = matchMedia('(min-width: 1000px) and (orientation: landscape)');
let clipsPlaying = !reduced;
let clipStart = performance.now(), clipAccum = 0, clipPausedAt = 0;
let clipsOn = false, lastClipKey = '';
if (clipToggle && reduced) clipToggle.setAttribute('aria-label', STR.play);
if (clipToggle && clipsPlaying) clipToggle.classList.add('playing');
if (clipToggle) {
  clipToggle.addEventListener('click', () => {
    if (clipsPlaying) {
      clipPausedAt = clipAccum + (performance.now() - clipStart) / 1000;
      clipsPlaying = false;
      clipToggle.setAttribute('aria-label', STR.play);
    } else {
      clipAccum = clipPausedAt || 0;
      clipStart = performance.now();
      clipsPlaying = true;
      clipToggle.setAttribute('aria-label', STR.pause);
    }
    clipToggle.classList.toggle('playing', clipsPlaying);
    lastClipKey = '';
    applyClips(performance.now());
  });
}
function clipSeconds(now) {
  if (frozenParam !== null || reduced) return 2;
  if (!clipsPlaying) return clipPausedAt;
  return clipAccum + (now - clipStart) / 1000;
}
function setClipsOn(on) {
  if (on === clipsOn) return;
  clipsOn = on;
  clipsEl.classList.toggle('on', on);
  if (clipToggle && !reduced) clipToggle.classList.toggle('on', on);
}
function applyClips(now) {
  if (!clipsEl || document.hidden || !clipsDesktop.matches) return;
  const t = tDisp;
  if (!(t <= 0.27 || t >= 5.79)) { setClipsOn(false); lastClipKey = ''; return; }
  const sec = clipSeconds(now);
  const key = [t.toFixed(4), sec.toFixed(3), innerWidth, innerHeight].join('|');
  if (key === lastClipKey && clipsOn) return;
  const W = innerWidth, H = innerHeight;
  // Short windows: shrink the cluster to the free height under the copy;
  // under 110px of free height, hide the clips entirely.
  const copyEl = t < 0.27 ? copies[0] : copies[copies.length - 1];
  const cr = copyEl.getBoundingClientRect(), sr = stageEl.getBoundingClientRect();
  const copyBottom = cr.bottom - sr.top;
  if (H - copyBottom < 110) { setClipsOn(false); lastClipKey = ''; return; }
  const endMode = t >= 5.8;
  const { fit, cy: bandY } = endMode ? { fit: 1, cy: 0.79 * H } : clipFit(copyBottom, H);
  const ccx = 0.21 * W, ccy = 0.79 * H;
  lastClipKey = key;
  setClipsOn(true);
  clipsEl.classList.toggle('end', endMode);
  let playX = null, playOpacity = 0;
  clipCards.forEach((el, i) => {
    const p = clipPose(i, t, sec);
    const f = p.mode === 'leave'
      ? fit + (1 - fit) * Math.min(1, Math.max(0, (t - 0.12) / 0.14))
      : fit;
    const px = ccx + (p.cx * W - ccx) * f, py = ccy + (p.cy * H - ccy) * f + (bandY - ccy) * (p.mode === 'leave' ? (1 - f) / (1 - fit || 1) : 1);
    el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -50%) rotate(${p.rot.toFixed(2)}deg) scale(${(p.scale * f).toFixed(3)})`;
    el.style.opacity = String(Math.max(0, Math.min(1, p.opacity)));
    el.style.setProperty('--boatX', `${(-70 + p.boatU * 190).toFixed(1)}px`);
    el.style.setProperty('--boatY', `${(Math.sin(sec * 2.2 + i * 1.7) * 2.5).toFixed(2)}px`);
    el.style.setProperty('--sunY', `${(-10 * p.sunLift).toFixed(2)}px`);
    if (i === 0) { playX = p.playhead; playOpacity = p.playheadOpacity; }
  });
  if (clipPlayhead) {
    if (playX !== null && playOpacity > 0) {
      const x = (CLIP_STRIP_X0 + playX * CLIP_W * CLIP_END_SCALE * 6) * W;
      clipPlayhead.style.transform = `translateX(${x.toFixed(1)}px)`;
      clipPlayhead.style.opacity = String(playOpacity);
    } else clipPlayhead.style.opacity = '0';
  }
}

// ---------- Main loop ----------
let prevT = performance.now();
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, (now - prevT) / 1000); prevT = now;
  if (!stageInView && frozenParam === null) return; // loop idle; resumes on re-entry
  target = scrollTarget();
  if (reduced || frozenParam !== null) { tDisp = target; vel = 0; }
  else spring(dt);
  apply();
  applyClips(now);
}
addEventListener('resize', () => { if (stageInView || frozenParam !== null) apply(); });
requestAnimationFrame(tick);
