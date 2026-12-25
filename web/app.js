import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import gsap from "gsap";

// ---------------------------------------------------------------------------
// Case geometry (scene units, proportioned like a real jewel case:
// 142mm x 125mm x 10mm). The case is built from real parts: a clear lid with
// a printed booklet behind it, a black tray with a hub, and a printed back
// card, so it opens and reads like the real thing.
// ---------------------------------------------------------------------------
const CASE_W = 1.2;
const CASE_H = 1.05;
const CASE_T = 0.09;
const OPEN_ANGLE = -Math.PI * 0.72; // how far the front cover swings open

const TRAY_FACE = -0.012; // z of the tray surface the disc sits above
const LID_BACK = 0.006; // z of the lid's inner face
const LID_T = CASE_T / 2 - LID_BACK;
const LID_CENTER_Z = (CASE_T / 2 + LID_BACK) / 2;
const TRAY_T = TRAY_FACE + CASE_T / 2;
const TRAY_CENTER_Z = -CASE_T / 2 + TRAY_T / 2;
const STRIP_W = 0.12; // the black hinge bar down the spine side of the front and back covers
const BOOK_W = CASE_W * 0.99 - STRIP_W; // cover art is stretched to fill the rest of the front
const BOOK_H = CASE_H * 0.99;
const BACK_W = CASE_W * 0.97;
const BACK_H = CASE_H * 0.96;
const BACK_ASPECT = (BACK_W - STRIP_W) / BACK_H;

const FLOOR_Y = -CASE_H / 2 - 0.012; // cases stand on this surface

// ---------------------------------------------------------------------------
// Disc
// ---------------------------------------------------------------------------
const DISC_R = CASE_H * 0.42;
const DISC_T = 0.009;
const DISC_HOLE = 0.125; // fraction of the radius
const DISC_PRINT = 0.34; // printed area starts here (fraction of the radius)
const DISC_Z = 0.0005;
const DISC_MAX_SPEED = 11; // radians per second, ramps like a real drive motor
const DISC_SPIN_UP = 4;
const DISC_SPIN_DOWN = 3;

// ---------------------------------------------------------------------------
// Cover Flow style shelf
// ---------------------------------------------------------------------------
const RACK_SPACING = CASE_W * 1.12; // spacing used for the flat overview
const RACK_TILT = -0.07;
const CENTER_SCALE = 1.16;
const CENTER_Z = 0.55;
const CENTER_LIFT = 0.05;
const FIRST_GAP = 1.22;
const STEP_GAP = 0.6;
const SIDE_YAW = 0.95;
const VISIBLE_RADIUS = 10; // cases further than this from the centre are skipped
const SWIPE_THRESHOLD = 40; // px

// Open (focused) view
const OPEN_Z = 1.6;
const OPEN_CAM_X = -0.35; // frame the open cover and disc together on wide displays
const PANEL_W = 380;

// The floating "now playing" case, fixed in camera space.

const TAU = Math.PI * 2;
const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
if (reduceMotion) gsap.globalTimeline.timeScale(6);

const textureLoader = new THREE.TextureLoader();
const clock = new THREE.Clock();

let scene, camera, renderer, keyLight, veil;
let raycaster, pointer;
let maxAniso = 1;
let placeholderTex, bgTexture, blobTexture, glintTexture;
let GEO = {};
let M = {};
let cases = []; // one record per album, see createCaseObject
let selected = null;
let nowPlayingRecord = null; // stays set across close/reopen, unlike `selected`
let mode = "browse"; // browse | focused | opening | open | closing
let browseIndex = null;
let discSpeed = 0;
let lastFrame = 0;
let audioCtx, analyser, freqData, visCtx, accentColor = "#0071e3";
let currentTrackIndex = 0;
let hoverRecord = null;
let hoverLocal = { x: 0, y: 0 };
let pointerStart = null;
let wheelAcc = 0;
let lastWheel = 0;
let scrubbing = false;
let panelCollapsed = false;

const pointerNDC = new THREE.Vector2();
const lookTarget = new THREE.Vector3(0, 0.12, 0.3);
const viewShift = { x: 0, y: 0 };
const lastShift = { x: 0, y: 0 };
const audioEl = $("audio-el");

try {
  init();
  loadAlbums();
} catch (error) {
  $("loading").classList.add("is-message");
  $("loading").querySelector("span").textContent = "The 3D player could not start. Enable WebGL in your browser and reload.";
  console.error(error);
}

// ---------------------------------------------------------------------------
// Scene setup
// ---------------------------------------------------------------------------
function init() {
  renderer = new THREE.WebGLRenderer({
    canvas: $("scene"),
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Khronos PBR Neutral keeps colours true, which matters for album artwork.
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  maxAniso = renderer.capabilities.getMaxAnisotropy();

  scene = new THREE.Scene();
  bgTexture = makeBackgroundTexture();
  document.body.style.backgroundImage = `url("${bgTexture.image.toDataURL()}")`;

  camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 0.62, 5.4);
  scene.add(camera); // required so objects parented to the camera still render

  // A softbox studio gives glass and metal long, clean highlights to reflect.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(buildStudio(), 0.03).texture;
  scene.environmentIntensity = 0.9;
  pmrem.dispose();

  keyLight = new THREE.DirectionalLight(0xffffff, 0.9);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.left = -7;
  keyLight.shadow.camera.right = 7;
  keyLight.shadow.camera.top = 7;
  keyLight.shadow.camera.bottom = -7;
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 24;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);
  scene.add(keyLight.target);

  // Invisible floor that only catches shadows, so cases appear to stand on
  // the same soft studio surface as the background.
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80),
    new THREE.ShadowMaterial({ opacity: 0.14 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = FLOOR_Y;
  floor.receiveShadow = true;
  scene.add(floor);

  placeholderTex = makePlaceholderTexture();
  blobTexture = makeBlobTexture();
  glintTexture = makeGlintTexture();
  buildSharedAssets();
  veil = createVeil();
  wireAppearance();
  wireFullscreen();

  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();

  const canvas = renderer.domElement;
  canvas.addEventListener("pointerdown", onPointerDownCanvas);
  canvas.addEventListener("pointerup", onPointerUpCanvas);
  canvas.addEventListener("pointercancel", () => (pointerStart = null));
  canvas.addEventListener("pointermove", onPointerMoveCanvas);
  canvas.addEventListener("pointerleave", () => (hoverRecord = null));
  canvas.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("pointermove", (e) => {
    pointerNDC.set((e.clientX / window.innerWidth) * 2 - 1, -((e.clientY / window.innerHeight) * 2 - 1));
  });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", onResize);

  $("close-btn").addEventListener("click", closeCase);
  $("panel-hide-btn").addEventListener("click", () => setPanelCollapsed(true));
  $("panel-show-btn").addEventListener("click", () => setPanelCollapsed(false));
  $("overview-btn").addEventListener("click", openCollection);
  $("open-album").addEventListener("click", () => {
    if (mode === "browse" && browseIndex != null) selectCase(cases[browseIndex]);
  });
  $("nav-prev").addEventListener("click", () => browseStep(-1));
  $("nav-next").addEventListener("click", () => browseStep(1));
  $("mini-open").addEventListener("click", reopenNowPlaying);

  const cssAccent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  if (cssAccent) accentColor = cssAccent;
  sizeVisualizer();
  wirePlayerControls();
  document.querySelectorAll("button, input[type='range']").forEach((el) => {
    el.addEventListener("pointerup", () => el.blur());
  });
  wireMediaSession();
  syncMiniPlayer();
  setMode("browse");

  animate();
}

function setMode(next) {
  mode = next;
  document.body.dataset.mode = next;
}

// Soft light grey studio sweep with a gentle vignette, lightly dithered so the
// gradient never bands on 8-bit displays.
function makeBackgroundTexture() {
  const size = 512;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(size / 2, size * 0.42, 10, size / 2, size * 0.5, size * 0.8);
  g.addColorStop(0, "#ffffff");
  g.addColorStop(0.55, "#f5f5f7");
  g.addColorStop(1, "#e3e3e8");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const lin = ctx.createLinearGradient(0, 0, 0, size);
  lin.addColorStop(0, "rgba(255,255,255,0.35)");
  lin.addColorStop(0.55, "rgba(255,255,255,0)");
  lin.addColorStop(1, "rgba(0,0,0,0.045)");
  ctx.fillStyle = lin;
  ctx.fillRect(0, 0, size, size);
  const img = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 2.2;
    img.data[i] += n;
    img.data[i + 1] += n;
    img.data[i + 2] += n;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// An invisible room with bright rectangular softboxes. Only the reflections of
// these panels matter: they are what makes clear plastic look like plastic.
function buildStudio() {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.BoxGeometry(40, 20, 40),
    new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(0.55), side: THREE.BackSide })
  );
  room.position.y = 4;
  env.add(room);

  const panel = (w, h, x, y, z, intensity) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color().setScalar(intensity), side: THREE.DoubleSide })
    );
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  panel(14, 7, 0, 9, 3, 9); // big overhead softbox
  panel(3, 11, -10, 3, 4, 6); // left strip
  panel(3, 11, 10, 3, 4, 6); // right strip
  panel(16, 3.5, 0, 3.5, 13, 3.2); // broad front fill, behind the camera
  panel(10, 2, 0, -2, -12, 2.2); // low rear kicker
  return env;
}

// ---------------------------------------------------------------------------
// Shared geometry and materials
// ---------------------------------------------------------------------------
function buildSharedAssets() {
  GEO.lidShell = new RoundedBoxGeometry(CASE_W, CASE_H, LID_T, 4, 0.014);
  GEO.tray = new RoundedBoxGeometry(CASE_W, CASE_H, TRAY_T, 4, 0.012);
  GEO.booklet = new THREE.BoxGeometry(BOOK_W, BOOK_H, 0.003);
  GEO.rail = new THREE.BoxGeometry(0.024, CASE_H * 0.9, 0.011);
  GEO.backPlane = new THREE.PlaneGeometry(BACK_W - STRIP_W, BACK_H);
  GEO.backStrip = new THREE.PlaneGeometry(STRIP_W, BACK_H);
  GEO.frontStrip = new THREE.BoxGeometry(STRIP_W, CASE_H * 0.99, 0.003);
  GEO.spinePlane = new THREE.PlaneGeometry(CASE_T, CASE_H * 0.975);
  GEO.hit = new THREE.BoxGeometry(CASE_W, CASE_H, CASE_T);
  GEO.hubBase = new THREE.CylinderGeometry(0.07, 0.07, 0.008, 40).rotateX(Math.PI / 2);
  GEO.hubTooth = new THREE.BoxGeometry(0.014, 0.02, 0.017);
  GEO.discFace = new THREE.RingGeometry(DISC_R * DISC_HOLE, DISC_R, 160, 1);
  GEO.discData = new THREE.RingGeometry(DISC_R * DISC_PRINT, DISC_R, 160, 1);
  GEO.discEdge = new THREE.CylinderGeometry(DISC_R, DISC_R, DISC_T, 160, 1, true).rotateX(Math.PI / 2);
  GEO.discHole = new THREE.CylinderGeometry(DISC_R * DISC_HOLE, DISC_R * DISC_HOLE, DISC_T, 48, 1, true).rotateX(Math.PI / 2);
  GEO.glint = new THREE.RingGeometry(DISC_R * DISC_PRINT, DISC_R * 0.995, 160, 1);
  GEO.lidEdges = new THREE.EdgesGeometry(GEO.lidShell, 35);
  GEO.trayRim = new THREE.TorusGeometry(DISC_R * 1.012, 0.003, 8, 160);
  GEO.discRim = new THREE.TorusGeometry(DISC_R * 0.994, 0.0012, 6, 160);
  GEO.hubRing = new THREE.RingGeometry(DISC_R * 0.265, DISC_R * 0.27, 128);
  GEO.hubInner = new THREE.RingGeometry(DISC_R * 0.15, DISC_R * 0.154, 96);
  GEO.blob = new THREE.PlaneGeometry(CASE_W * 1.5, CASE_T * 7.5);

  // Clear polystyrene as a reflection-only layer: black body, almost fully
  // transparent, but with strong Fresnel reflections that add on top of what
  // is behind it. Unlike true transmission this keeps artwork perfectly crisp
  // and never glitches when cases overlap.
  M.glass = new THREE.MeshPhysicalMaterial({
    color: 0x000000,
    metalness: 0,
    roughness: 0.06,
    ior: 1.7,
    specularIntensity: 1,
    envMapIntensity: 1.7,
    transparent: true,
    opacity: 0.05,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  M.tray = new THREE.MeshPhysicalMaterial({
    color: 0x0f1012,
    roughness: 0.5,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  });
  M.hub = new THREE.MeshPhysicalMaterial({ color: 0x1a1b1e, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.15 });
  M.paper = new THREE.MeshStandardMaterial({ color: 0xf1efe9, roughness: 0.8 });
  M.metal = new THREE.MeshStandardMaterial({ color: 0xe2e5eb, metalness: 1, roughness: 0.2 });
  M.edge = new THREE.LineBasicMaterial({ color: 0xaab5c4, transparent: true, opacity: 0.26, depthWrite: false });
  M.rim = new THREE.MeshPhysicalMaterial({ color: 0x34363b, roughness: 0.27, clearcoat: 1 });
  M.hit = new THREE.MeshBasicMaterial({ visible: false });
}

function createVeil() {
  // A screen-space fade that sits between the focused case and the rest of
  // the shelf. It samples the same gradient as the background, so the shelf
  // dissolves into the studio instead of being covered by a flat colour.
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: bgTexture }, uCrop: { value: new THREE.Vector2(1, 1) }, uOpacity: { value: 0 }, uDepth: { value: 0.95 } },
    vertexShader: `
      varying vec2 vUv;
      uniform float uDepth;
      void main() {
        vUv = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, uDepth, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D map;
      uniform float uOpacity;
      uniform vec2 uCrop;
      varying vec2 vUv;
      void main() {
        vec4 c = texture2D(map, (vUv - 0.5) * uCrop + 0.5);
        gl_FragColor = vec4(c.rgb, uOpacity);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    depthTest: true,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  camera.add(mesh);
  return mesh;
}

// Places the veil between the focused case and everything behind it.
function setVeilDistance(d) {
  const n = camera.near;
  const f = camera.far;
  const ndc = (f + n) / (f - n) - (2 * f * n) / ((f - n) * d);
  veil.material.uniforms.uDepth.value = ndc;
  veil.position.z = -d; // only used for transparent sorting
}

// ---------------------------------------------------------------------------
// Textures
// ---------------------------------------------------------------------------
function loadArt(url, aspect = 1) {
  if (!url) return placeholderTex;
  const tex = textureLoader.load(url, (t) => fitTexture(t, aspect), undefined, () => {
    tex.image = placeholderTex.image;
    tex.needsUpdate = true;
  });
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

// Centre-crops artwork to a target aspect instead of stretching it.
function fitTexture(tex, target) {
  const img = tex.image;
  if (!img || !img.width || !img.height) return;
  const a = img.width / img.height;
  tex.repeat.set(1, 1);
  tex.offset.set(0, 0);
  if (a > target) {
    tex.repeat.x = target / a;
    tex.offset.x = (1 - tex.repeat.x) / 2;
  } else if (a < target) {
    tex.repeat.y = a / target;
    tex.offset.y = (1 - tex.repeat.y) / 2;
  }
}

function makePlaceholderTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, 256, 256);
  g.addColorStop(0, "#ececf0");
  g.addColorStop(1, "#d5d6dc");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = "#a1a2aa";
  ctx.font = "500 18px -apple-system, Inter, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("No artwork", 128, 134);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBlobTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(128, 64, 4, 128, 64, 128);
  g.addColorStop(0, "rgba(0,0,0,0.55)");
  g.addColorStop(0.45, "rgba(0,0,0,0.22)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.save();
  ctx.scale(1, 0.5);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  ctx.restore();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Rainbow wedges that stay put while the disc spins under them, like light
// diffracting off the surface of a real CD.
function makeGlintTexture() {
  const S = 512;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d");
  if (!ctx.createConicGradient) return null;
  const g = ctx.createConicGradient(0.4, S / 2, S / 2);
  const wedge = (t) => {
    g.addColorStop(t + 0.0, "rgba(255,255,255,0)");
    g.addColorStop(t + 0.02, "rgba(255,95,150,0.30)");
    g.addColorStop(t + 0.04, "rgba(255,205,95,0.42)");
    g.addColorStop(t + 0.06, "rgba(255,255,255,0.55)");
    g.addColorStop(t + 0.08, "rgba(110,255,195,0.40)");
    g.addColorStop(t + 0.1, "rgba(95,155,255,0.38)");
    g.addColorStop(t + 0.12, "rgba(255,255,255,0)");
  };
  wedge(0.04);
  wedge(0.54);
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// The disc label: artwork cropped to a circle, with the clear hub, mirror band
// and centre hole of a real CD. Painted once the artwork has loaded.
function makeDiscTexture(url, album) {
  const S = 1024;
  const c = S / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext("2d");
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;

  const paint = (img) => {
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, c, 0, TAU);
    ctx.clip();
    if (img) {
      const s = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, S, S);
    } else {
      const silver = ctx.createLinearGradient(0, 0, S, S);
      silver.addColorStop(0, "#e5e9f1");
      silver.addColorStop(0.5, "#aebacb");
      silver.addColorStop(1, "#e1e6ef");
      ctx.fillStyle = silver;
      ctx.fillRect(0, 0, S, S);
      if (album) {
        ctx.fillStyle = "#374252";
        ctx.textAlign = "center";
        ctx.font = "600 48px -apple-system, Segoe UI, sans-serif";
        ctx.fillText(fitText(ctx, album.title, S * 0.65), c, S * 0.22);
        ctx.font = "400 26px -apple-system, Segoe UI, sans-serif";
        ctx.fillText(fitText(ctx, album.artist, S * 0.6), c, S * 0.82);
      }
    }
    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.beginPath();
    ctx.arc(c, c, c * DISC_PRINT, 0, TAU);
    ctx.fill();
    ctx.restore();

    const band = ctx.createRadialGradient(c, c, c * 0.27, c, c, c * DISC_PRINT);
    band.addColorStop(0, "rgba(238,240,246,0.96)");
    band.addColorStop(1, "rgba(188,193,205,0.96)");
    ctx.fillStyle = band;
    ctx.beginPath();
    ctx.arc(c, c, c * DISC_PRINT, 0, TAU);
    ctx.arc(c, c, c * 0.27, 0, TAU, true);
    ctx.fill();

    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.beginPath();
    ctx.arc(c, c, c * 0.27, 0, TAU);
    ctx.arc(c, c, c * DISC_HOLE, 0, TAU, true);
    ctx.fill();

    tex.needsUpdate = true;
  };

  paint(null);
  if (url) {
    const img = new Image();
    img.onload = () => paint(img);
    img.src = url;
  }
  return tex;
}

function fitText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "...").width > maxW) t = t.slice(0, -1);
  return t.trimEnd() + "...";
}

// Printed spine card with the album title and artist, like a real case.
function makeSpineTexture(album) {
  const W = 96;
  const H = 1120;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0f1012";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#f4f3ef";
  ctx.fillRect(10, 8, W - 20, H - 16);
  ctx.save();
  ctx.translate(W / 2, 40);
  ctx.rotate(Math.PI / 2);
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#1d1d1f";
  ctx.font = '600 38px -apple-system, "Inter", "Segoe UI", sans-serif';
  ctx.textAlign = "left";
  ctx.fillText(fitText(ctx, album.title, 740), 0, 0);
  ctx.fillStyle = "#6e6e73";
  ctx.font = '400 30px -apple-system, "Inter", "Segoe UI", sans-serif';
  ctx.textAlign = "right";
  ctx.fillText(fitText(ctx, album.artist, 250), H - 80, 0);
  ctx.restore();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

function makeCoverTexture(album) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 768;
  const ctx = canvas.getContext("2d");
  const hue = [...album.title].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 0) % 360;
  const gradient = ctx.createLinearGradient(0, 0, 768, 768);
  gradient.addColorStop(0, `hsl(${hue} 34% 39%)`);
  gradient.addColorStop(1, `hsl(${hue} 32% 15%)`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 768, 768);
  ctx.strokeStyle = "rgba(255,255,255,.15)";
  ctx.lineWidth = 2;
  for (let r = 90; r < 410; r += 13) {
    ctx.beginPath();
    ctx.arc(510, 270, r, 0, TAU);
    ctx.stroke();
  }
  ctx.fillStyle = "rgba(0,0,0,.22)";
  ctx.fillRect(0, 510, 768, 258);
  ctx.fillStyle = "#fff";
  ctx.font = "600 48px -apple-system, Segoe UI, sans-serif";
  ctx.fillText(fitText(ctx, album.title, 660), 52, 610);
  ctx.font = "400 30px -apple-system, Segoe UI, sans-serif";
  ctx.fillStyle = "rgba(255,255,255,.78)";
  ctx.fillText(fitText(ctx, album.artist, 660), 52, 665);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function artworkUrl(record) {
  if (record.album.art.front) return record.album.art.front;
  if (!record.fallbackUrl && record.textures?.[0]?.image?.toDataURL) {
    record.fallbackUrl = record.textures[0].image.toDataURL();
  }
  return record.fallbackUrl || "";
}

// ---------------------------------------------------------------------------
// Library loading
// ---------------------------------------------------------------------------
let wallpaperRequest = 0;
let activeWallpaperTexture = null;
let wallpaperAspect = 1;
let noticeTimer;

function notify(message) {
  const notice = $("notice");
  notice.textContent = message;
  notice.classList.add("shown");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove("shown"), 4000);
}

function updateWallpaperCrop() {
  if (!veil) return;
  const screenAspect = window.innerWidth / window.innerHeight;
  veil.material.uniforms.uCrop.value.set(
    Math.min(1, screenAspect / wallpaperAspect),
    Math.min(1, wallpaperAspect / screenAspect)
  );
}

function storedWallpaper() {
  try { return localStorage.getItem("cd-shelf-wallpaper") || "studio"; }
  catch { return "studio"; }
}

function applyWallpaper(item, persist = true) {
  const request = ++wallpaperRequest;
  const commit = (texture, aspect, url) => {
    if (request !== wallpaperRequest) {
      if (texture !== bgTexture) texture.dispose();
      return;
    }
    if (activeWallpaperTexture && activeWallpaperTexture !== texture) activeWallpaperTexture.dispose();
    activeWallpaperTexture = texture === bgTexture ? null : texture;
    wallpaperAspect = aspect;
    veil.material.uniforms.map.value = texture;
    document.body.style.backgroundImage = `url(${JSON.stringify(url)})`;
    document.body.dataset.wallpaper = item.id === "studio" ? "studio" : "custom";
    updateWallpaperCrop();
    if (persist) {
      try { localStorage.setItem("cd-shelf-wallpaper", item.id); } catch { /* storage unavailable */ }
    }
    document.querySelectorAll(".wallpaper-choice").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.id === item.id));
    });
    $("wallpaper-status").textContent = "";
  };
  if (!item.url) {
    commit(bgTexture, 1, bgTexture.image.toDataURL());
    return;
  }
  textureLoader.load(item.url, (texture) => {
    texture.colorSpace = THREE.SRGBColorSpace;
    const image = texture.image;
    commit(texture, image.width / image.height, item.url);
  }, undefined, () => {
    if (request === wallpaperRequest) $("wallpaper-status").textContent = "Could not load this wallpaper.";
  });
}

function wireAppearance() {
  const dialog = $("wallpaper-dialog");
  $("wallpaper-btn").addEventListener("click", () => dialog.showModal());
  $("wallpaper-close").addEventListener("click", () => dialog.close());
  $("collection-close").addEventListener("click", () => $("collection-dialog").close());
  for (const modal of [dialog, $("collection-dialog")]) {
    modal.addEventListener("click", (event) => {
      if (event.target !== modal) return;
      const r = modal.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) modal.close();
    });
  }
  fetch("/api/wallpapers").then((response) => {
    if (!response.ok) throw new Error("Wallpaper list unavailable");
    return response.json();
  }).then((items) => {
    const options = $("wallpaper-options");
    options.replaceChildren();
    for (const item of items) {
      const button = document.createElement("button");
      button.className = "wallpaper-choice";
      button.dataset.id = item.id;
      button.setAttribute("aria-pressed", String(item.id === "studio"));
      const preview = document.createElement("span");
      preview.className = "wallpaper-preview";
      if (item.url) preview.style.backgroundImage = `url(${JSON.stringify(item.url)})`;
      const label = document.createElement("span");
      label.textContent = item.name;
      button.append(preview, label);
      button.addEventListener("click", () => applyWallpaper(item));
      options.appendChild(button);
    }
    const saved = items.find((item) => item.id === storedWallpaper());
    if (saved && saved.id !== "studio") applyWallpaper(saved, false);
  }).catch(() => { $("wallpaper-status").textContent = "Wallpaper list unavailable."; });
}

function wireFullscreen() {
  const button = $("fullscreen-btn");
  if (!document.fullscreenEnabled || !document.documentElement.requestFullscreen) {
    button.hidden = true;
    return;
  }
  button.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      notify("Full screen is unavailable in this browser.");
    }
  });
  document.addEventListener("fullscreenchange", () => {
    const label = document.fullscreenElement ? "Exit full screen" : "Enter full screen";
    button.setAttribute("aria-label", label);
    button.title = label;
    button.setAttribute("aria-pressed", String(!!document.fullscreenElement));
  });
}

function openCollection() {
  if (mode !== "browse" || !cases.length) return;
  const grid = $("collection-grid");
  grid.replaceChildren();
  for (const [index, record] of cases.entries()) {
    const button = document.createElement("button");
    button.className = "collection-card";
    const art = document.createElement(record.album.art.front ? "img" : "span");
    if (record.album.art.front) {
      art.alt = "";
      art.loading = "lazy";
      art.src = record.album.art.front;
    } else {
      art.className = "collection-placeholder";
      art.textContent = "◉";
      art.setAttribute("aria-hidden", "true");
    }
    const title = document.createElement("strong");
    title.textContent = record.album.title;
    const artist = document.createElement("span");
    artist.textContent = record.album.artist;
    button.append(art, title, artist);
    button.addEventListener("click", () => {
      $("collection-dialog").close();
      browseTo(index);
      selectCase(record);
    });
    grid.appendChild(button);
  }
  $("collection-dialog").showModal();
}

async function loadAlbums() {
  const loadingEl = $("loading");
  const label = loadingEl.querySelector("span");
  try {
    const res = await fetch("/api/albums");
    if (!res.ok) throw new Error("Library unavailable");
    const albums = await res.json();
    if (!albums.length) {
      loadingEl.classList.add("is-message");
      label.textContent = "No albums yet. Add album folders to the library folder.";
      return;
    }
    buildShelf(albums);
    loadingEl.classList.add("hidden");
  } catch (err) {
    loadingEl.classList.add("is-message");
    label.textContent = "Could not reach the server.";
    console.error(err);
  }
}

function buildShelf(albums) {
  albums.forEach((album) => {
    const record = createCaseObject(album);
    scene.add(record.group);
  });

  // Start with the middle album in focus, ready for arrow keys, swipe and Enter.
  browseIndex = Math.floor((cases.length - 1) / 2);
  applyLayout(browseIndex, { animate: false });
  updateCaption();

  // One orchestrated moment: the camera eases in from slightly further back.
  const pose = browsePose();
  camera.position.set(0, pose.y + 0.5, pose.z + 2.2);
  lookTarget.set(0, pose.ty, pose.tz);
  viewShift.y = pose.shiftY * window.innerHeight;
  gsap.to(camera.position, { y: pose.y, z: pose.z, duration: 1.6, ease: "power3.out" });
  document.body.classList.add("ready");
}

// ---------------------------------------------------------------------------
// Building a case
// ---------------------------------------------------------------------------
function buildCaseBody({ frontTex, backTex, spineTex }) {
  const tilt = new THREE.Group();

  const tray = new THREE.Mesh(GEO.tray, M.tray);
  tray.position.z = TRAY_CENTER_Z;
  tray.castShadow = true;
  tray.receiveShadow = true;
  tilt.add(tray);
  const trayRim = new THREE.Mesh(GEO.trayRim, M.rim);
  trayRim.position.z = TRAY_FACE + 0.002;
  tilt.add(trayRim);

  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(GEO.rail, M.tray);
    rail.position.set(sx * (CASE_W / 2 - 0.032), 0, TRAY_FACE + 0.0055);
    tilt.add(rail);
  }

  // Hub with its ring of teeth, which the disc clips onto.
  const hub = new THREE.Group();
  hub.position.z = TRAY_FACE;
  const base = new THREE.Mesh(GEO.hubBase, M.hub);
  base.position.z = 0.004;
  hub.add(base);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const tooth = new THREE.Mesh(GEO.hubTooth, M.hub);
    tooth.position.set(Math.cos(a) * 0.046, Math.sin(a) * 0.046, 0.0085);
    tooth.rotation.z = a;
    hub.add(tooth);
  }
  tilt.add(hub);

  const backMat = new THREE.MeshBasicMaterial({ map: backTex, toneMapped: false });
  const backArt = new THREE.Mesh(GEO.backPlane, backMat);
  backArt.rotation.y = Math.PI;
  backArt.position.set(STRIP_W / 2, 0, -CASE_T / 2 - 0.0008);
  tilt.add(backArt);
  // Black bar on the spine side of the back card (the right edge when viewed from behind).
  const backStrip = new THREE.Mesh(GEO.backStrip, M.tray);
  backStrip.rotation.y = Math.PI;
  backStrip.position.set(-BACK_W / 2 + STRIP_W / 2, 0, -CASE_T / 2 - 0.0008);
  tilt.add(backStrip);

  const spineMat = new THREE.MeshStandardMaterial({ map: spineTex, roughness: 0.45, envMapIntensity: 0.6 });
  const spine = new THREE.Mesh(GEO.spinePlane, spineMat);
  spine.rotation.y = -Math.PI / 2;
  spine.position.set(-CASE_W / 2 - 0.0008, 0, 0);
  tilt.add(spine);

  // The front cover hinges open around the case's left edge. The artwork is a
  // MeshBasicMaterial so colours stay exactly as printed, and the clear lid
  // sits over it as a reflection layer.
  const hinge = new THREE.Group();
  hinge.position.set(-CASE_W / 2, 0, LID_CENTER_Z);
  const lid = new THREE.Group();
  lid.position.x = CASE_W / 2;
  hinge.add(lid);

  const frontMat = new THREE.MeshBasicMaterial({ map: frontTex, toneMapped: false });
  const insideMat = new THREE.MeshBasicMaterial({ map: backTex, toneMapped: false });
  const booklet = new THREE.Mesh(GEO.booklet, [M.paper, M.paper, M.paper, M.paper, frontMat, insideMat]);
  booklet.position.set(STRIP_W / 2, 0, LID_T / 2 - 0.007);
  booklet.castShadow = true;
  lid.add(booklet);
  // Solid black bar down the hinge side of the front cover, as on a real case.
  const frontStrip = new THREE.Mesh(GEO.frontStrip, M.tray);
  frontStrip.position.set(-CASE_W * 0.495 + STRIP_W / 2, 0, LID_T / 2 - 0.007);
  frontStrip.castShadow = true;
  lid.add(frontStrip);
  lid.add(new THREE.Mesh(GEO.lidShell, M.glass));
  lid.add(new THREE.LineSegments(GEO.lidEdges, M.edge));
  tilt.add(hinge);

  return { tilt, hinge, frontMat, backMat, spineMat, insideMat };
}

function createCaseObject(album) {
  const group = new THREE.Group();
  const body = buildCaseBody({ frontTex: placeholderTex, backTex: placeholderTex, spineTex: placeholderTex });
  group.add(body.tilt);

  const hit = new THREE.Mesh(GEO.hit, M.hit);
  group.add(hit);

  // Soft contact shadow under the case, so it reads as standing on a surface.
  const blob = new THREE.Mesh(
    GEO.blob,
    new THREE.MeshBasicMaterial({ map: blobTexture, transparent: true, depthWrite: false, toneMapped: false })
  );
  blob.rotation.order = "YXZ";
  blob.rotation.x = -Math.PI / 2;
  scene.add(blob);

  const record = {
    album,
    group,
    hit,
    blob,
    tilt: body.tilt,
    hinge: body.hinge,
    frontMat: body.frontMat,
    backMat: body.backMat,
    insideMat: body.insideMat,
    spineMat: body.spineMat,
    textures: null,
    discPivot: null,
    discMesh: null,
    glint: null,
    isOpen: false,
    brightness: 1,
  };
  cases.push(record);
  return record;
}

// Keep artwork resident only for cases near the current shelf position.
function setArtworkResident(record, resident) {
  if (resident && !record.textures) {
    const front = record.album.art.front ? loadArt(record.album.art.front, 1) : makeCoverTexture(record.album);
    const back = record.album.art.back || record.album.art.front
      ? loadArt(record.album.art.back || record.album.art.front, BACK_ASPECT) : front;
    const spine = makeSpineTexture(record.album);
    record.textures = [front, back, spine];
    record.frontMat.map = front;
    record.backMat.map = record.insideMat.map = back;
    record.spineMat.map = spine;
  } else if (!resident && record.textures) {
    for (const texture of new Set(record.textures)) {
      if (texture !== placeholderTex) texture.dispose();
    }
    record.textures = null;
    record.frontMat.map = record.backMat.map = record.insideMat.map = record.spineMat.map = placeholderTex;
  }
}

// The disc is built the first time a case is opened, so a large library does
// not pay for hundreds of high-resolution label textures up front.
function ensureDisc(record) {
  if (record.discPivot) return;

  const pivot = new THREE.Group();
  pivot.position.z = DISC_Z;
  pivot.visible = false;

  const spin = new THREE.Group();
  const labelMat = new THREE.MeshBasicMaterial({
    map: makeDiscTexture(record.album.art.disc || record.album.art.front, record.album),
    transparent: true,
    toneMapped: false,
  });
  const face = new THREE.Mesh(GEO.discFace, labelMat);
  face.position.z = DISC_T / 2;
  face.castShadow = true;
  spin.add(face);

  const data = new THREE.Mesh(GEO.discData, M.metal);
  data.position.z = -DISC_T / 2;
  data.rotation.y = Math.PI;
  spin.add(data);
  spin.add(new THREE.Mesh(GEO.discEdge, M.metal));
  const rim = new THREE.Mesh(GEO.discRim, M.metal);
  rim.position.z = DISC_T / 2;
  spin.add(rim);
  for (const geometry of [GEO.hubRing, GEO.hubInner]) {
    const ring = new THREE.Mesh(geometry, M.metal);
    ring.position.z = DISC_T / 2 + 0.0002;
    spin.add(ring);
  }
  const hole = new THREE.Mesh(GEO.discHole, M.metal);
  hole.material = M.metal.clone();
  hole.material.side = THREE.DoubleSide;
  spin.add(hole);
  pivot.add(spin);

  // Glossy surface reflection and the fixed rainbow glint sit above the spin.
  const gloss = new THREE.Mesh(GEO.discFace, M.glass);
  gloss.position.z = DISC_T / 2 + 0.0004;
  pivot.add(gloss);

  let glint = null;
  if (glintTexture) {
    glint = new THREE.Mesh(
      GEO.glint,
      new THREE.MeshBasicMaterial({
        map: glintTexture,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      })
    );
    glint.position.z = DISC_T / 2 + 0.0008;
    pivot.add(glint);
  }

  record.tilt.add(pivot);
  record.discPivot = pivot;
  record.discMesh = spin;
  record.glint = glint;
  record.discResources = [labelMat.map, labelMat, hole.material, ...(glint ? [glint.material] : [])];
}

function releaseDisc(record) {
  if (!record.discPivot || record.isOpen || record === selected) return;
  record.tilt.remove(record.discPivot);
  record.discResources.forEach((resource) => resource.dispose());
  record.discPivot = record.discMesh = record.glint = null;
  record.discResources = null;
}

function reopenNowPlaying() {
  if (!nowPlayingRecord || mode !== "browse") return;
  const idx = cases.indexOf(nowPlayingRecord);
  browseIndex = idx;
  applyLayout(idx);
  selectCase(nowPlayingRecord);
}

// ---------------------------------------------------------------------------
// Layout: a flat shelf in overview, Cover Flow once an album is highlighted
// ---------------------------------------------------------------------------
function slotFor(i, index) {
  const n = cases.length;
  if (index == null) {
    return { x: (i - (n - 1) / 2) * RACK_SPACING, y: FLOOR_Y + CASE_H / 2, z: 0, rx: RACK_TILT, ry: 0, s: 1 };
  }
  const d = i - index;
  if (d === 0) {
    return {
      x: 0,
      y: FLOOR_Y + (CASE_H / 2) * CENTER_SCALE + CENTER_LIFT,
      z: CENTER_Z,
      rx: RACK_TILT * 0.5,
      ry: 0,
      s: CENTER_SCALE,
    };
  }
  const dir = Math.sign(d);
  const k = Math.abs(d);
  return {
    x: dir * (FIRST_GAP + (k - 1) * STEP_GAP),
    y: FLOOR_Y + CASE_H / 2,
    z: -0.2 - Math.min(k, 6) * 0.06,
    rx: RACK_TILT,
    ry: -dir * SIDE_YAW,
    s: 1,
  };
}

function applyLayout(index, { animate = true } = {}) {
  cases.forEach((c, i) => {
    const g = c.group;
    const show = index == null || Math.abs(i - index) <= VISIBLE_RADIUS || c === selected;
    const wasVisible = g.visible;
    g.visible = show;
    setArtworkResident(c, show);
    if (!show) releaseDisc(c);
    if (!show) return;
    if (c === selected && mode !== "browse") return; // the focused case is driven by its own timeline

    const t = slotFor(i, index);
    if (animate && wasVisible) {
      gsap.to(g.position, { x: t.x, y: t.y, z: t.z, duration: 0.6, ease: "power3.out", overwrite: "auto" });
      gsap.to(g.rotation, { x: t.rx, y: t.ry, z: 0, duration: 0.6, ease: "power3.out", overwrite: "auto" });
      gsap.to(g.scale, { x: t.s, y: t.s, z: t.s, duration: 0.6, ease: "power3.out", overwrite: "auto" });
    } else {
      g.position.set(t.x, t.y, t.z);
      g.rotation.set(t.rx, t.ry, 0);
      g.scale.setScalar(t.s);
    }
  });
}

function overviewDistance() {
  const n = cases.length;
  if (!n) return 6.2;
  const span = (n - 1) * RACK_SPACING + CASE_W + 0.8;
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const needed = span / 2 / (Math.tan(halfFov) * camera.aspect);
  return THREE.MathUtils.clamp(needed, 6.2, 22);
}

function browsePose() {
  if (browseIndex == null) return { y: 0.5, z: overviewDistance(), ty: 0, tz: 0, shiftY: 0.03 };
  const aspect = window.innerWidth / window.innerHeight;
  const z = Math.max(3.65, 2.25 / aspect);
  const shiftY = window.innerWidth < 1100 && nowPlayingRecord ? 0.12 : 0.035;
  return { y: 0.5, z, ty: 0.12, tz: 0.3, shiftY };
}

function flyToBrowsePose(duration = 0.7) {
  const p = browsePose();
  const opts = { duration, ease: "power3.inOut", overwrite: "auto" };
  gsap.to(camera.position, { x: 0, y: p.y, z: p.z, ...opts });
  gsap.to(lookTarget, { x: 0, y: p.ty, z: p.tz, ...opts });
  gsap.to(viewShift, { x: 0, y: p.shiftY * window.innerHeight, ...opts });
}

// Open view geometry: how far back the camera sits and how far the scene is
// shifted so the case stays clear of the player panel.
function openUsableWidth() {
  return window.innerWidth >= 1100 && !panelCollapsed ? window.innerWidth - (PANEL_W + 56) : window.innerWidth;
}
function openDistance() {
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const aspect = openUsableWidth() / window.innerHeight;
  const bottomPanel = window.innerWidth < 1100 && !panelCollapsed;
  const heightFit = (bottomPanel ? 1.12 : 0.85) / Math.tan(halfFov);
  return THREE.MathUtils.clamp(Math.max(0.75 / (Math.tan(halfFov) * aspect), heightFit), 2.2, 16);
}
function openShift() {
  if (panelCollapsed) return { x: 0, y: 0 };
  if (window.innerWidth >= 1100) return { x: (PANEL_W + 56) / 2, y: 0 };
  return { x: 0, y: window.innerHeight * 0.20 };
}
function openTargetX() {
  return window.innerWidth >= 1100 && !panelCollapsed ? OPEN_CAM_X : 0;
}

function updateViewShift() {
  if (Math.abs(viewShift.x - lastShift.x) < 0.05 && Math.abs(viewShift.y - lastShift.y) < 0.05) return;
  lastShift.x = viewShift.x;
  lastShift.y = viewShift.y;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (Math.abs(viewShift.x) < 0.5 && Math.abs(viewShift.y) < 0.5) camera.clearViewOffset();
  else camera.setViewOffset(w, h, viewShift.x, viewShift.y, w, h);
}

// ---------------------------------------------------------------------------
// Interaction: arrows, swipe, wheel and the side buttons move the highlight
// across the shelf; click or Enter on the centred album opens it.
// ---------------------------------------------------------------------------
function updateCaption() {
  const title = $("caption-title");
  const artist = $("caption-artist");
  const n = cases.length;
  if (browseIndex == null) {
    title.textContent = `${n} album${n === 1 ? "" : "s"}`;
    artist.textContent = "Choose one to open it";
  } else {
    const a = cases[browseIndex].album;
    title.textContent = a.title;
    artist.textContent = a.artist;
    if (a.year) {
      const y = document.createElement("span");
      y.className = "year";
      y.textContent = a.year;
      artist.appendChild(y);
    }
  }
  $("nav-prev").disabled = browseIndex != null && browseIndex <= 0;
  $("nav-next").disabled = browseIndex != null && browseIndex >= n - 1;

  const cap = $("caption");
  cap.classList.remove("swap");
  void cap.offsetWidth;
  cap.classList.add("swap");
}

function browseTo(index) {
  if (!cases.length) return;
  const wasOverview = browseIndex == null;
  browseIndex = THREE.MathUtils.clamp(index, 0, cases.length - 1);
  applyLayout(browseIndex);
  if (wasOverview) flyToBrowsePose();
  updateCaption();
}

function browseStep(delta) {
  if (mode !== "browse" || !cases.length) return;
  if (browseIndex == null) {
    browseTo(Math.floor((cases.length - 1) / 2));
    return;
  }
  const next = THREE.MathUtils.clamp(browseIndex + delta, 0, cases.length - 1);
  if (next !== browseIndex) browseTo(next);
}

function resetToOverview() {
  if (mode !== "browse") {
    closeCase();
    return;
  }
  openCollection();
}

function pickAt(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
}

function pickCase() {
  const visible = cases.filter((c) => c.group.visible).map((c) => c.hit);
  const hit = raycaster.intersectObjects(visible, false)[0];
  if (!hit) return null;
  return { record: cases.find((c) => c.hit === hit.object), point: hit.point };
}

function openFromPointer(clientX, clientY) {
  pickAt(clientX, clientY);
  const picked = pickCase();
  if (!picked) return;
  const idx = cases.indexOf(picked.record);
  if (idx === browseIndex) selectCase(picked.record);
  else browseTo(idx); // first click brings it to the centre, second opens it
}

function onPointerDownCanvas(event) {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  pointerStart = { x: event.clientX, y: event.clientY };
}

function onPointerUpCanvas(event) {
  if (!pointerStart) return;
  const dx = event.clientX - pointerStart.x;
  const dy = event.clientY - pointerStart.y;
  pointerStart = null;
  const isTap = Math.abs(dx) < SWIPE_THRESHOLD && Math.abs(dy) < SWIPE_THRESHOLD;

  if (mode === "open") {
    if (isTap) handleOpenCaseClick(event.clientX, event.clientY);
    return;
  }
  if (mode !== "browse") return;

  // A clear horizontal drag or swipe browses; a small movement is a tap or click.
  if (Math.abs(dx) > SWIPE_THRESHOLD && Math.abs(dx) > Math.abs(dy)) {
    browseStep(dx < 0 ? 1 : -1);
    return;
  }
  openFromPointer(event.clientX, event.clientY);
}

function onPointerMoveCanvas(event) {
  if (event.pointerType === "touch") return;
  pickAt(event.clientX, event.clientY);
  const canvas = renderer.domElement;

  if (mode === "open") {
    const rec = selected;
    const onDisc = rec && rec.discPivot && raycaster.intersectObject(rec.discPivot, true).length > 0;
    canvas.style.cursor = onDisc ? "pointer" : "default";
    return;
  }
  if (mode !== "browse") {
    canvas.style.cursor = "default";
    return;
  }

  const picked = pickCase();
  hoverRecord = picked ? picked.record : null;
  if (picked) {
    const local = picked.record.group.worldToLocal(picked.point.clone());
    hoverLocal.x = THREE.MathUtils.clamp(local.x / (CASE_W / 2), -1, 1);
    hoverLocal.y = THREE.MathUtils.clamp(local.y / (CASE_H / 2), -1, 1);
  }
  canvas.style.cursor = picked ? "pointer" : "default";
}

function onWheel(event) {
  if (mode !== "browse") return;
  event.preventDefault();
  const d = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  wheelAcc += d;
  const now = performance.now();
  if (Math.abs(wheelAcc) > 40 && now - lastWheel > 170) {
    browseStep(wheelAcc > 0 ? 1 : -1);
    wheelAcc = 0;
    lastWheel = now;
  }
}

// Clicking the disc plays or pauses, like pressing it on a player. Clicking the
// empty studio around the case folds it shut. Clicks on the case itself do
// nothing, so it is hard to close by accident. Playback is never touched here.
function handleOpenCaseClick(clientX, clientY) {
  if (!selected) return;
  pickAt(clientX, clientY);
  if (selected.discPivot && raycaster.intersectObject(selected.discPivot, true).length) {
    togglePlayback();
    return;
  }
  if (raycaster.intersectObject(selected.group, true).length) return;
  closeCase();
}

function onKeyDown(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  const target = event.target;
  const onButton = target && target.closest && target.closest("button");
  const onRange = target && target.tagName === "INPUT" && target.type === "range";

  if (event.key === "Escape") {
    resetToOverview();
    return;
  }

  if (mode === "browse") {
    if (event.key === "ArrowRight" && !onRange) browseStep(1);
    else if (event.key === "ArrowLeft" && !onRange) browseStep(-1);
    else if (event.key === "Home") browseTo(0);
    else if (event.key === "End") browseTo(cases.length - 1);
    else if ((event.key === "Enter" || event.key === " ") && !onButton && browseIndex != null) selectCase(cases[browseIndex]);
    else return;
    event.preventDefault();
    return;
  }

  if (mode !== "open") return;
  if (event.key === " " && !onButton) {
    togglePlayback();
  } else if (event.key === "ArrowRight" && !onRange) {
    if (event.shiftKey) seekBy(10);
    else stepTrack(1);
  } else if (event.key === "ArrowLeft" && !onRange) {
    if (event.shiftKey) seekBy(-10);
    else previousTrack();
  } else if (event.key === "ArrowUp" && !onRange) {
    setVolume(audioEl.volume + 0.05);
  } else if (event.key === "ArrowDown" && !onRange) {
    setVolume(audioEl.volume - 0.05);
  } else if (event.key === "m" || event.key === "M") {
    toggleMute();
  } else if (event.key === "p" || event.key === "P") {
    setPanelCollapsed(!panelCollapsed);
  } else {
    return;
  }
  event.preventDefault();
}

// ---------------------------------------------------------------------------
// Opening and closing a case
// ---------------------------------------------------------------------------
function selectCase(record) {
  if (!record || mode !== "browse") return;
  selected = record;
  browseIndex = cases.indexOf(record);
  setMode("focused");
  // Start audio in the original tap/key gesture for tablet browser playback.
  if (nowPlayingRecord !== record && record.album.tracks.length) {
    nowPlayingRecord = record;
    playTrack(record.album, 0);
  } else if (!record.album.tracks.length) {
    audioEl.pause();
    audioEl.removeAttribute("src");
    audioEl.load();
    nowPlayingRecord = null;
  }
  syncMiniPlayer();

  const dist = openDistance();
  const shift = openShift();
  setVeilDistance(dist + 0.7);
  veil.visible = true;

  const ease = "power3.inOut";
  const tl = gsap.timeline({ defaults: { overwrite: "auto" }, onComplete: () => openCase(record) });
  tl.to(record.group.position, { x: 0, y: FLOOR_Y + CASE_H / 2, z: OPEN_Z, duration: 1, ease }, 0);
  tl.to(record.group.rotation, { x: 0, y: 0, z: 0, duration: 1, ease }, 0);
  tl.to(record.group.scale, { x: 1, y: 1, z: 1, duration: 1, ease }, 0);
  const targetX = openTargetX();
  tl.to(camera.position, { x: targetX, y: 0.14, z: OPEN_Z + dist, duration: 1, ease }, 0);
  tl.to(lookTarget, { x: targetX, y: 0, z: OPEN_Z, duration: 1, ease }, 0);
  tl.to(viewShift, { x: shift.x, y: shift.y, duration: 1, ease }, 0);
  tl.to(veil.material.uniforms.uOpacity, { value: 1, duration: 0.9, ease: "power2.inOut" }, 0);
}

function openCase(record) {
  ensureDisc(record);
  record.discPivot.visible = true;
  setMode("opening");

  const finishOpening = () => {
    record.isOpen = true;
    setMode("open");

    // Reopening the album that is already playing just restores the UI
    // around the existing playback instead of restarting the track.
    showPlayer(record.album, { autoplayFirst: false });
    syncMiniPlayer();
  };

  if (record.isOpen) {
    finishOpening();
    return;
  }
  gsap.to(record.hinge.rotation, { y: OPEN_ANGLE, duration: 1.0, ease: "power3.inOut", onComplete: finishOpening });
}

function closeCase() {
  if (!selected || mode === "closing" || mode === "focused" || mode === "opening") return;
  const record = selected;
  setMode("closing");
  $("player-panel").classList.add("hidden");

  const p = browsePose();
  const t = slotFor(cases.indexOf(record), browseIndex);
  const ease = "power3.inOut";
  const tl = gsap.timeline({
    defaults: { overwrite: "auto" },
    onComplete: () => {
      record.isOpen = false;
      record.discPivot.visible = false;
      selected = null;
      veil.visible = false;
      setMode("browse");
      applyLayout(browseIndex, { animate: false });
      syncMiniPlayer();
    },
  });
  tl.to(record.hinge.rotation, { y: 0, duration: 0.6, ease: "power3.inOut" }, 0);
  tl.to(record.group.position, { x: t.x, y: t.y, z: t.z, duration: 0.9, ease }, 0.35);
  tl.to(record.group.rotation, { x: t.rx, y: t.ry, z: 0, duration: 0.9, ease }, 0.35);
  tl.to(record.group.scale, { x: t.s, y: t.s, z: t.s, duration: 0.9, ease }, 0.35);
  tl.to(camera.position, { x: 0, y: p.y, z: p.z, duration: 0.9, ease }, 0.35);
  tl.to(lookTarget, { x: 0, y: p.ty, z: p.tz, duration: 0.9, ease }, 0.35);
  tl.to(viewShift, { x: 0, y: p.shiftY * window.innerHeight, duration: 0.9, ease }, 0.35);
  tl.to(veil.material.uniforms.uOpacity, { value: 0, duration: 0.8, ease: "power2.inOut" }, 0.35);
}

// ---------------------------------------------------------------------------
// Player
// ---------------------------------------------------------------------------
// Hides or restores the glass panel. The view re-centres on the disc while the
// panel is away and slides back to make room when it returns.
function setPanelCollapsed(collapsed) {
  panelCollapsed = collapsed;
  $("player-panel").classList.toggle("collapsed", collapsed);
  document.body.dataset.panel = collapsed ? "collapsed" : "shown";
  if (mode !== "open") return;
  const dist = openDistance();
  const shift = openShift();
  setVeilDistance(dist + 0.7);
  const opts = { duration: 0.7, ease: "power3.inOut", overwrite: "auto" };
  gsap.to(viewShift, { x: shift.x, y: shift.y, ...opts });
  gsap.to(camera.position, { z: OPEN_Z + dist, ...opts });
  gsap.to(camera.position, { x: openTargetX(), ...opts });
  gsap.to(lookTarget, { x: openTargetX(), ...opts });
}
function showPlayer(album, { autoplayFirst = true } = {}) {
  const panel = $("player-panel");
  panel.classList.remove("hidden");
  $("player-title").textContent = album.title;
  $("player-artist").textContent = album.artist;
  $("player-art").src = selected ? artworkUrl(selected) : "";
  for (const id of ["play-btn", "prev-btn", "next-btn", "seek"]) $(id).disabled = !album.tracks.length;

  const list = $("track-list");
  list.innerHTML = "";
  album.tracks.forEach((track, i) => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.innerHTML = '<span class="n"></span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span><span class="t"></span>';
    li.appendChild(button);
    li.querySelector(".n").textContent = i + 1;
    li.querySelector(".t").textContent = track.title;
    button.addEventListener("click", () => playTrack(album, i));
    list.appendChild(li);
  });

  if (autoplayFirst) {
    currentTrackIndex = 0;
    if (album.tracks.length) playTrack(album, 0);
  } else {
    highlightTrack(currentTrackIndex);
  }
}

function highlightTrack(index) {
  const items = [...$("track-list").children];
  items.forEach((li, i) => {
    li.classList.toggle("active", i === index);
    li.querySelector("button")?.setAttribute("aria-current", String(i === index));
  });
  const active = items[index];
  if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
}

function playTrack(album, index) {
  const track = album.tracks[index];
  if (!track) return;
  currentTrackIndex = index;
  audioEl.src = track.url;
  ensureAudioGraph();
  audioEl.play().catch((error) => {
    if (error.name !== "AbortError") notify("Playback could not start. Tap Play to try again.");
  });
  highlightTrack(index);
  updateMediaSession(album, track);
  syncMiniPlayer();
}

// The compact "now playing" pill shown on the shelf whenever an album is
// active, so playback stays reachable without opening the case again.
function syncMiniPlayer() {
  const mini = $("mini-player");
  const show = mode === "browse" && !!nowPlayingRecord;
  const changed = document.body.classList.contains("has-mini") !== show;
  mini.classList.toggle("hidden", !show);
  document.body.classList.toggle("has-mini", show);
  if (changed && mode === "browse" && cases.length && window.innerWidth < 1100) flyToBrowsePose();
  if (!show) return;

  const album = nowPlayingRecord.album;
  const track = album.tracks[currentTrackIndex];
  const titleEl = $("mini-player-title");
  titleEl.textContent = track ? track.title : album.title;
  titleEl.title = titleEl.textContent;
  $("mini-player-artist").textContent = album.artist;
  $("mini-player-art").src = artworkUrl(nowPlayingRecord);
}

function togglePlayback() {
  if (!nowPlayingRecord || !audioEl.getAttribute("src")) return;
  if (audioEl.paused) {
    ensureAudioGraph();
    audioEl.play().catch(() => notify("Playback could not start. Tap Play to try again."));
  }
  else audioEl.pause();
}

function stepTrack(delta) {
  if (!nowPlayingRecord) return;
  const tracks = nowPlayingRecord.album.tracks;
  if (!tracks.length) return;
  const next = (currentTrackIndex + delta + tracks.length) % tracks.length;
  playTrack(nowPlayingRecord.album, next);
}

// Like a real player: a second press on "previous" goes to the prior track,
// but the first press after a few seconds restarts the current one.
function previousTrack() {
  if (audioEl.currentTime > 3) {
    audioEl.currentTime = 0;
    return;
  }
  stepTrack(-1);
}

function seekBy(seconds) {
  if (!audioEl.duration) return;
  audioEl.currentTime = THREE.MathUtils.clamp(audioEl.currentTime + seconds, 0, audioEl.duration);
}

function setVolume(v) {
  const vol = THREE.MathUtils.clamp(v, 0, 1);
  audioEl.volume = vol;
  const slider = $("volume");
  slider.value = vol;
  setRangeFill(slider);
}

function toggleMute() {
  audioEl.muted = !audioEl.muted;
  document.body.dataset.muted = String(audioEl.muted);
}

// A hard stop, distinct from pause: halts and rewinds the track, clears which
// album is "now playing" (so the floating case disappears rather than just
// going quiet), and folds the case shut back onto the shelf.
function stopPlayback() {
  audioEl.pause();
  audioEl.currentTime = 0;
  nowPlayingRecord = null;
  syncMiniPlayer();
  if (mode === "open") closeCase();
}

function setRangeFill(el) {
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 1;
  el.style.setProperty("--p", `${((el.value - min) / (max - min)) * 100}%`);
}

function formatTime(sec) {
  if (!isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function updateTimes() {
  const seek = $("seek");
  const dur = audioEl.duration;
  if (!dur || !isFinite(dur)) {
    $("time-current").textContent = "0:00";
    $("time-total").textContent = "-0:00";
    $("mini-progress-bar").style.width = "0%";
    return;
  }
  if (!scrubbing) seek.value = (audioEl.currentTime / dur) * 1000;
  setRangeFill(seek);
  $("time-current").textContent = formatTime(audioEl.currentTime);
  $("time-total").textContent = "-" + formatTime(dur - audioEl.currentTime);
  $("mini-progress-bar").style.width = `${(audioEl.currentTime / dur) * 100}%`;
}

function wirePlayerControls() {
  const seek = $("seek");
  const volume = $("volume");

  $("play-btn").addEventListener("click", togglePlayback);
  $("mini-play-btn").addEventListener("click", togglePlayback);
  $("prev-btn").addEventListener("click", previousTrack);
  $("mini-prev-btn").addEventListener("click", previousTrack);
  $("next-btn").addEventListener("click", () => stepTrack(1));
  $("mini-next-btn").addEventListener("click", () => stepTrack(1));
  $("stop-btn").addEventListener("click", stopPlayback);
  $("mini-stop-btn").addEventListener("click", stopPlayback);
  $("mute-btn").addEventListener("click", toggleMute);

  audioEl.addEventListener("play", () => (document.body.dataset.playing = "true"));
  audioEl.addEventListener("pause", () => (document.body.dataset.playing = "false"));
  audioEl.addEventListener("ended", () => {
    if (!nowPlayingRecord) return;
    if (currentTrackIndex + 1 < nowPlayingRecord.album.tracks.length) stepTrack(1);
    else {
      document.body.dataset.playing = "false";
      syncMiniPlayer();
    }
  });
  audioEl.addEventListener("error", () => {
    if (nowPlayingRecord) notify("This track could not be played.");
  });
  audioEl.addEventListener("timeupdate", updateTimes);
  audioEl.addEventListener("loadedmetadata", updateTimes);

  seek.addEventListener("pointerdown", () => (scrubbing = true));
  window.addEventListener("pointerup", () => (scrubbing = false));
  window.addEventListener("pointercancel", () => (scrubbing = false));
  seek.addEventListener("input", () => {
    if (!audioEl.duration) return;
    audioEl.currentTime = (seek.value / 1000) * audioEl.duration;
    updateTimes();
  });

  volume.addEventListener("input", () => setVolume(Number(volume.value)));
  setVolume(Number(volume.value));
  setRangeFill(seek);
}

// Hardware media keys and the system now-playing widget.
function wireMediaSession() {
  if (!("mediaSession" in navigator)) return;
  const set = (name, fn) => {
    try {
      navigator.mediaSession.setActionHandler(name, fn);
    } catch (e) {
      /* action not supported in this browser */
    }
  };
  set("play", () => { if (audioEl.paused) togglePlayback(); });
  set("pause", () => audioEl.pause());
  set("previoustrack", previousTrack);
  set("nexttrack", () => stepTrack(1));
  set("stop", stopPlayback);
}

function updateMediaSession(album, track) {
  if (!("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: track.title,
    artist: album.artist,
    album: album.title,
    artwork: album.art.front ? [{ src: album.art.front, sizes: "512x512" }] : [],
  });
}

// ---------------------------------------------------------------------------
// Audio graph and visualizer
// ---------------------------------------------------------------------------
function ensureAudioGraph() {
  if (!window.AudioContext && !window.webkitAudioContext) return;
  if (audioCtx) {
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return;
  }
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
  const source = audioCtx.createMediaElementSource(audioEl);
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 64;
  freqData = new Uint8Array(analyser.frequencyBinCount);
  source.connect(analyser);
  analyser.connect(audioCtx.destination);
}

function sizeVisualizer() {
  const canvas = $("visualizer");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = 40 * dpr;
  canvas.height = 22 * dpr;
  visCtx = canvas.getContext("2d");
  visCtx.scale(dpr, dpr);
}

function drawVisualizer() {
  if (!analyser || !visCtx || mode !== "open") return;
  analyser.getByteFrequencyData(freqData);
  const w = 40;
  const h = 22;
  const bars = 7;
  const barW = 3;
  const gap = (w - bars * barW) / (bars - 1);
  visCtx.clearRect(0, 0, w, h);
  visCtx.fillStyle = accentColor;
  for (let i = 0; i < bars; i++) {
    const bin = 1 + i * 2;
    const v = (freqData[bin] + freqData[bin + 1]) / 510;
    const bh = Math.max(3, v * h);
    const x = i * (barW + gap);
    visCtx.beginPath();
    if (visCtx.roundRect) visCtx.roundRect(x, h - bh, barW, bh, 1.5);
    else visCtx.rect(x, h - bh, barW, bh);
    visCtx.fill();
  }
}

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
function onResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  updateWallpaperCrop();
  lastShift.x = lastShift.y = NaN; // force the view offset to be rebuilt

  if (mode === "browse") {
    const p = browsePose();
    camera.position.y = p.y;
    camera.position.z = p.z;
    viewShift.x = 0;
    viewShift.y = p.shiftY * window.innerHeight;
  } else if (mode === "open") {
    const shift = openShift();
    viewShift.x = shift.x;
    viewShift.y = shift.y;
    camera.position.z = OPEN_Z + openDistance();
    camera.position.x = lookTarget.x = openTargetX();
    setVeilDistance(openDistance() + 0.7);
  }
}

function animate(timestamp = 0) {
  requestAnimationFrame(animate);
  if (document.hidden || timestamp - lastFrame < 1000 / 40) return;
  lastFrame = timestamp;
  const delta = Math.min(clock.getDelta(), 0.05);
  camera.lookAt(lookTarget);
  updateViewShift();
  updateTilt(delta);
  updateDiscSpin(delta);
  updateBlobs();
  updateLight();
  drawVisualizer();
  veil.visible = veil.material.uniforms.uOpacity.value > 0.002;
  renderer.render(scene, camera);
}

// The key light follows whatever the camera is looking at, so the shadow map
// always covers the visible part of the shelf.
function updateLight() {
  keyLight.target.position.set(lookTarget.x, FLOOR_Y, lookTarget.z);
  keyLight.position.set(lookTarget.x + 2.6, 6, lookTarget.z + 4.5);
}

// Gentle parallax: the open case follows the pointer a little, and the
// centred album leans toward the cursor when hovered.
function updateTilt(delta) {
  const k = 1 - Math.exp(-8 * delta);
  cases.forEach((c, i) => {
    if (!c.group.visible) return;
    let ty = 0;
    let tx = 0;
    if (mode === "open" && c === selected) {
      ty = reduceMotion ? 0 : pointerNDC.x * 0.16;
      tx = reduceMotion ? 0 : -pointerNDC.y * 0.08;
    } else if (mode === "browse" && c === hoverRecord && i === browseIndex) {
      ty = hoverLocal.x * 0.16;
      tx = -hoverLocal.y * 0.1;
    }
    c.tilt.rotation.y += (ty - c.tilt.rotation.y) * k;
    c.tilt.rotation.x += (tx - c.tilt.rotation.x) * k;

    // Neighbours in the shelf sit a touch darker, which keeps focus on the centre.
    const targetB = browseIndex != null && i !== browseIndex ? 0.8 : 1;
    if (Math.abs(targetB - c.brightness) > 0.002) {
      c.brightness += (targetB - c.brightness) * k;
      c.frontMat.color.setScalar(c.brightness);
      c.backMat.color.setScalar(c.brightness);
    }
    if (c.glint) c.glint.rotation.z = -c.tilt.rotation.y * 3;
  });
}

function updateBlobs() {
  cases.forEach((c) => {
    const g = c.group;
    c.blob.visible = g.visible;
    if (!g.visible) return;
    const lift = Math.max(0, g.position.y - (FLOOR_Y + (CASE_H / 2) * g.scale.y));
    const fade = 1 / (1 + lift * 6);
    c.blob.position.set(g.position.x, FLOOR_Y + 0.002, g.position.z);
    c.blob.rotation.y = g.rotation.y;
    const s = g.scale.x * (1 + lift * 0.8);
    c.blob.scale.set(s, s, 1);
    c.blob.material.opacity = 0.55 * fade;
  });
}

function updateDiscSpin(delta) {
  // Tied to whichever case holds the disc that is playing, not to camera
  // focus, so the disc keeps spinning even after stepping back to the shelf.
  const record = nowPlayingRecord;
  if (!record || !record.discPivot || !record.discPivot.visible) {
    discSpeed = 0;
    return;
  }
  const playing = !audioEl.paused;
  const target = playing ? DISC_MAX_SPEED : 0;
  const rate = playing ? DISC_SPIN_UP : DISC_SPIN_DOWN;
  discSpeed = playing ? Math.min(target, discSpeed + rate * delta) : Math.max(target, discSpeed - rate * delta);
  record.discMesh.rotation.z += discSpeed * delta;
}
