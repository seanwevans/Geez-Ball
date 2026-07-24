// vector_slice.js

const CFG = {
  size: 100,
  wallH: 5,
  wallThick: 1,
  ballR: 3,
  colors: {
    floor: 0xcccccc,
    wall: 0xff00ff,
    wallGrow: 0xff00ff,
    wallInvalid: 0xff0000,
    fill: 0x6666cc,
    ball: 0xffffff,
    border: 0xaa0000
  },
  shadows: true
};

const state = {
  active: false,
  level: 1,
  lives: 3,
  score: 0,
  time: 0,
  lastFrame: 0,
  polygons: [],
  walls: [],
  balls: [],
  particles: [],
  growing: null,
  cursor: { x: 0, y: 0, angle: 0, valid: false },
  camera: {
    radius: 200,
    theta: 0,
    phi: 0,
    dragging: false,
    lastMouse: { x: 0, y: 0 }
  },
  totalArea: CFG.size * CFG.size,
  clearedArea: 0
};

const uiCache = {
  lives: -1,
  level: -1,
  timeStr: "",
  pct: -1
};

const GEOM = {
  ball: new THREE.SphereGeometry(CFG.ballR, 32, 32),
  box: new THREE.BoxGeometry(1, 1, 1),
  particle: new THREE.BoxGeometry(0.5, 0.5, 0.5)
};

const container = document.getElementById("canvas-container");
const renderer = new THREE.WebGLRenderer({ antialias: true });
const scene = new THREE.Scene();
const borderGrp = new THREE.Group();

const EPSILON = 0.0001;
const mouse = new THREE.Vector2();
const _moveDir = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _rotAxis = new THREE.Vector3();
const _rotQuat = new THREE.Quaternion();

const raycaster = new THREE.Raycaster();
const dl = new THREE.DirectionalLight(0xffffff, 0.8);
const gridHelper = new THREE.GridHelper(CFG.size, 20, 0x444444, 0x222222);

const ATOM_TEXTURE = createAtomTexture();

const MAT = {
  ball: new THREE.MeshStandardMaterial({
    map: ATOM_TEXTURE,
    color: 0xffffff,
    roughness: 0.2,
    metalness: 0.1
  }),
  wall: new THREE.MeshStandardMaterial({
    color: CFG.colors.wall,
    roughness: 0.5,
    metalness: 0.1,
    emissive: CFG.colors.wall,
    emissiveIntensity: 0.2
  }),
  wallGrow: new THREE.MeshStandardMaterial({
    color: CFG.colors.wallGrow,
    roughness: 0.2,
    metalness: 0.1,
    transparent: true,
    opacity: 0.7,
    emissive: CFG.colors.wallGrow,
    emissiveIntensity: 0.5
  }),
  border: new THREE.MeshStandardMaterial({
    color: CFG.colors.border,
    roughness: 0.5
  }),
  floor: new THREE.MeshStandardMaterial({
    color: CFG.colors.floor,
    roughness: 0.9
  }),
  cursorValid: new THREE.MeshBasicMaterial({
    color: CFG.colors.wall,
    opacity: 0.5,
    transparent: true
  }),
  cursorInvalid: new THREE.MeshBasicMaterial({
    color: CFG.colors.wallInvalid,
    opacity: 0.5,
    transparent: true
  })
};

const floorMesh = createFloorMesh();
const camera = createCamera();
const cursor = createCursor();

const SFX = {
  ctx: new (window.AudioContext || window.webkitAudioContext)(),

  play(type) {
    if (this.ctx.state === "suspended") this.ctx.resume();

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    osc.connect(gain);
    gain.connect(this.ctx.destination);

    const now = this.ctx.currentTime;

    if (type === "bounce") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(600, now);
      osc.frequency.exponentialRampToValueAtTime(300, now + 0.1);
      gain.gain.setValueAtTime(0.2, now); // Lowered volume slightly
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.1);
      osc.start(now);
      osc.stop(now + 0.1);
    } else if (type === "crash") {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(100, now);
      osc.frequency.exponentialRampToValueAtTime(10, now + 0.3);
      gain.gain.setValueAtTime(0.4, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.3);
      osc.start(now);
      osc.stop(now + 0.3);
    } else if (type === "win") {
      // Arpeggio for win
      osc.type = "triangle";
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(554, now + 0.1); // C#
      osc.frequency.setValueAtTime(659, now + 0.2); // E
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.linearRampToValueAtTime(0, now + 0.6);
      osc.start(now);
      osc.stop(now + 0.6);
    }
  }
};

class Particle {
  constructor(x, z, color) {
    this.mesh = new THREE.Mesh(
      GEOM.particle,
      new THREE.MeshBasicMaterial({ color: color })
    );
    this.mesh.position.set(x, CFG.wallH / 2, z);
    const angle = Math.random() * Math.PI * 2;
    const speed = Math.random() * 0.5 + 0.2;
    this.vel = {
      x: Math.cos(angle) * speed,
      y: (Math.random() - 0.5) * 0.5,
      z: Math.sin(angle) * speed
    };
    this.life = 1.0;
    scene.add(this.mesh);
  }

  update() {
    this.mesh.position.x += this.vel.x;
    this.mesh.position.y += this.vel.y;
    this.mesh.position.z += this.vel.z;
    this.mesh.rotation.x += 0.2;
    this.mesh.rotation.y += 0.2;

    this.life -= 0.05;
    this.mesh.scale.setScalar(this.life);

    if (this.life <= 0) {
      scene.remove(this.mesh);
      return false; // Dead
    }
    return true; // Alive
  }
}

class Ball {
  constructor() {
    this.mesh = new THREE.Mesh(GEOM.ball, MAT.ball);
    // Spread spawns across the field instead of stacking every ball at the
    // origin, where handleBallCollisions can't separate them (it skips the
    // exact-overlap dist === 0 case) so same-heading balls stay merged.
    const spread = CFG.size / 2 - CFG.ballR * 2;
    this.mesh.position.set(
      (Math.random() * 2 - 1) * spread,
      CFG.ballR,
      (Math.random() * 2 - 1) * spread
    );
    this.mesh.castShadow = true;

    this.mesh.rotation.set(
      Math.random() * Math.PI,
      Math.random() * Math.PI,
      Math.random() * Math.PI
    );

    const speed = 1 + state.level * 0.5;
    const ang = Math.random() * Math.PI * 2;
    this.vel = { x: Math.cos(ang) * speed, y: Math.sin(ang) * speed };

    scene.add(this.mesh);
  }

  update() {
    // 1. Visual Rotation (Quaternions) - same as before
    _moveDir.set(this.vel.x, 0, this.vel.y);
    const distanceMoved = _moveDir.length();

    if (distanceMoved > EPSILON) {
      _moveDir.normalize();
      _rotAxis.crossVectors(_upAxis, _moveDir).normalize();
      const angle = distanceMoved / CFG.ballR;
      _rotQuat.setFromAxisAngle(_rotAxis, angle);
      this.mesh.quaternion.multiplyQuaternions(_rotQuat, this.mesh.quaternion);
    }

    const frameSpeed = Math.sqrt(this.vel.x ** 2 + this.vel.y ** 2);
    const maxStepSize = CFG.ballR * 0.33333333333;
    const requiredSteps = Math.ceil(frameSpeed / maxStepSize);
    const steps = Math.max(1, requiredSteps);

    for (let step = 0; step < steps; step++) {
      this.mesh.position.x += (this.vel.x * 0.5) / steps;
      this.mesh.position.z += (this.vel.y * 0.5) / steps;
      this.checkCollisions();
    }
  }

  checkCollisions() {
    const pos = { x: this.mesh.position.x, y: this.mesh.position.z };
    const wallsToCheck = [
      { p1: { x: -50, y: -50 }, p2: { x: 50, y: -50 } },
      { p1: { x: 50, y: -50 }, p2: { x: 50, y: 50 } },
      { p1: { x: 50, y: 50 }, p2: { x: -50, y: 50 } },
      { p1: { x: -50, y: 50 }, p2: { x: -50, y: -50 } },
      ...state.walls
    ];

    if (state.growing) {
      wallsToCheck.push({ p1: state.growing.head1, p2: state.growing.head2 });
    }

    const colRad = CFG.ballR + CFG.wallThick / 2;
    const colRadSq = colRad * colRad;

    for (let w of wallsToCheck) {
      const d2 = distToSegmentSquared(pos, w.p1, w.p2);

      if (d2 < colRadSq) {
        if (
          state.growing &&
          w.p1 === state.growing.head1 &&
          w.p2 === state.growing.head2
        ) {
          spawnParticles(pos.x, pos.y, 0xff0000, 20);
          SFX.play("crash");
          loseLife();
          return;
        }

        const dx = w.p2.x - w.p1.x;
        const dy = w.p2.y - w.p1.y;
        const len = Math.sqrt(dx * dx + dy * dy);
        let nx = -dy / len;
        let ny = dx / len;

        let dot = this.vel.x * nx + this.vel.y * ny;

        if (dot > 0) {
          nx = -nx;
          ny = -ny;
          dot = -dot;
        }

        this.vel.x -= 2 * dot * nx;
        this.vel.y -= 2 * dot * ny;
        const dist = Math.sqrt(d2);
        const overlap = colRad - dist;
        const nudge = Math.max(overlap, 0.1);

        this.mesh.position.x += nx * nudge;
        this.mesh.position.z += ny * nudge;

        spawnParticles(pos.x, pos.y, CFG.colors.wall, 5);
      }
    }
  }
}

function createAtomTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#cc0000"; // Slightly darker red
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillRect(64, 64, 64, 64);

  const tex = new THREE.CanvasTexture(canvas);
  return tex;
}

function createFloorMesh() {
  return new THREE.Mesh(new THREE.PlaneGeometry(CFG.size, CFG.size), MAT.floor);
}

function createCamera() {
  return new THREE.PerspectiveCamera(
    45,
    window.innerWidth / window.innerHeight,
    0.1,
    1000
  );
}

function createCursor() {
  return new THREE.Mesh(GEOM.box, MAT.cursorValid);
}

function distSq(p1, p2) {
  return (p1.x - p2.x) ** 2 + (p1.y - p2.y) ** 2;
}

function distToSegmentSquared(p, a, b) {
  const l2 = distSq(a, b);
  if (l2 === 0) return distSq(p, a);
  let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return distSq(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

function getLineIntersection(p1, p2, p3, p4) {
  const d = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
  if (Math.abs(d) < EPSILON) return null;
  const t = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / d;
  const u =
    -((p1.x - p2.x) * (p1.y - p3.y) - (p1.y - p2.y) * (p1.x - p3.x)) / d;

  const onSeg1 = t >= -EPSILON && t <= 1 + EPSILON;
  const onSeg2 = u >= -EPSILON && u <= 1 + EPSILON;

  return {
    x: p1.x + t * (p2.x - p1.x),
    y: p1.y + t * (p2.y - p1.y),
    onSeg1: onSeg1,
    onSeg2: onSeg2
  };
}

function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x,
      yi = poly[i].y;
    const xj = poly[j].x,
      yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function getPolyArea(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    let j = (i + 1) % poly.length;
    area += poly[i].x * poly[j].y;
    area -= poly[j].x * poly[i].y;
  }
  return Math.abs(area / 2);
}

function disposeNode(node) {
  if (node.geometry) node.geometry.dispose();
  if (node.material) {
    if (Array.isArray(node.material)) node.material.forEach((m) => m.dispose());
    else node.material.dispose();
  }
}

function makeBorder() {
  const t = 2,
    s = CFG.size + t,
    h = CFG.wallH;
  const mat = MAT.border;
  const rects = [
    { w: s, d: t, x: 0, z: -(CFG.size + t) / 2 },
    { w: s, d: t, x: 0, z: (CFG.size + t) / 2 },
    { w: t, d: CFG.size, x: -(CFG.size + t) / 2, z: 0 },
    { w: t, d: CFG.size, x: (CFG.size + t) / 2, z: 0 }
  ];
  rects.forEach((r) => {
    const m = new THREE.Mesh(GEOM.box, mat);
    m.scale.set(r.w, h, r.d);
    m.position.set(r.x, h / 2, r.z);
    m.castShadow = true;
    m.receiveShadow = true;
    borderGrp.add(m);
  });
}

function spawnParticles(x, z, color, count = 10) {
  for (let i = 0; i < count; i++) {
    state.particles.push(new Particle(x, z, color));
  }
}

function startGame() {
  state.lives = 3;
  state.level = 1;
  state.clearedArea = 0;
  uiCache.lives = -1;
  startLevel();
}

function startLevel() {
  state.balls.forEach((b) => scene.remove(b.mesh));
  state.balls = [];

  state.walls.forEach((w) => {
    scene.remove(w.mesh);
    // Don't dispose shared material!
  });
  state.walls = [];

  state.particles.forEach((p) => scene.remove(p.mesh));
  state.particles = [];

  // Clear any wall that was still growing when the level (re)started,
  // otherwise its mesh leaks into the scene and keeps growing.
  if (state.growing) {
    scene.remove(state.growing.mesh);
    state.growing = null;
  }

  scene.children.slice().forEach((c) => {
    if (c.userData.isFilled) {
      scene.remove(c);
      disposeNode(c);
    }
  });

  state.time = 0;
  state.lastFrame = performance.now();

  const s = CFG.size / 2;
  state.polygons = [
    [
      { x: -s, y: -s },
      { x: s, y: -s },
      { x: s, y: s },
      { x: -s, y: s }
    ]
  ];
  state.clearedArea = 0;
  state.active = true;
  state.time = 0;
  state.lastFrame = performance.now();

  const count = 2 + state.level;
  for (let i = 0; i < count; i++) state.balls.push(new Ball());

  // Reset UI cache to ensure everything updates
  uiCache.pct = -1;
  updateUI();
  document.getElementById("message-overlay").classList.add("hidden");
}

function loseLife() {
  state.lives--;
  updateUI();
  if (state.growing) {
    scene.remove(state.growing.mesh);
    state.growing = null;
  }

  const div = document.createElement("div");
  div.style.cssText =
    "position:absolute;top:0;left:0;width:100%;height:100%;background:red;opacity:0.3;pointer-events:none;z-index:999;transition: opacity 0.5s;";
  document.body.appendChild(div);
  setTimeout(() => {
    div.style.opacity = 0;
    setTimeout(() => div.remove(), 500);
  }, 100);

  if (state.lives <= 0) {
    state.active = false;
    document.querySelector("#message-overlay h1").innerText = "GAME OVER";
    document.getElementById("message-overlay").classList.remove("hidden");
  }
}

function startWall() {
  // Use the pre-calculated validity from the update loop
  if (!state.cursor.valid) return;

  const p = { x: state.cursor.x, y: state.cursor.y };
  const angle = state.cursor.angle;
  const dir = { x: Math.cos(angle), y: Math.sin(angle) };

  const mat = MAT.wallGrow;
  const mesh = new THREE.Mesh(GEOM.box, mat);
  mesh.castShadow = true;
  scene.add(mesh);

  state.growing = {
    origin: { ...p },
    dir: dir,
    len: 0.1,
    active1: true,
    active2: true,
    head1: { ...p },
    head2: { ...p },
    mesh: mesh
  };

  mesh.scale.set(0.1, CFG.wallH, CFG.wallThick);
}

function handleBallCollisions() {
  const balls = state.balls;

  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const b1 = balls[i];
      const b2 = balls[j];
      const dx = b2.mesh.position.x - b1.mesh.position.x;
      const dy = b2.mesh.position.z - b1.mesh.position.z;
      const distSq = dx * dx + dy * dy;
      const minDist = CFG.ballR * 2;

      if (distSq < minDist * minDist) {
        const dist = Math.sqrt(distSq);
        if (dist === 0) continue;

        const overlap = minDist - dist;
        const nx = dx / dist;
        const ny = dy / dist;

        const nudgeX = nx * (overlap * 0.5);
        const nudgeY = ny * (overlap * 0.5);

        b1.mesh.position.x -= nudgeX;
        b1.mesh.position.z -= nudgeY;
        b2.mesh.position.x += nudgeX;
        b2.mesh.position.z += nudgeY;

        const dvx = b2.vel.x - b1.vel.x;
        const dvy = b2.vel.y - b1.vel.y;
        const dot = dvx * nx + dvy * ny;
        if (dot < 0) {
          const impulse = dot;

          b1.vel.x += impulse * nx;
          b1.vel.y += impulse * ny;
          b2.vel.x -= impulse * nx;
          b2.vel.y -= impulse * ny;

          const midX = (b1.mesh.position.x + b2.mesh.position.x) / 2;
          const midY = (b1.mesh.position.z + b2.mesh.position.z) / 2;
          spawnParticles(midX, midY, 0xffffff, 5);
          SFX.play("bounce");
        }
      }
    }
  }
}

function updateWall() {
  const g = state.growing;
  if (!g) return;

  const speed = 1.5;

  const updateHead = (idx) => {
    const sign = idx === 1 ? 1 : -1;
    const activeProp = "active" + idx;
    const headProp = "head" + idx;

    if (!g[activeProp]) return;

    const currentHead = g[headProp];
    const tipX = currentHead.x + g.dir.x * sign * speed;
    const tipY = currentHead.y + g.dir.y * sign * speed;
    const tip = { x: tipX, y: tipY };

    const lines = [
      { p1: { x: -50, y: -50 }, p2: { x: 50, y: -50 } },
      { p1: { x: 50, y: -50 }, p2: { x: 50, y: 50 } },
      { p1: { x: 50, y: 50 }, p2: { x: -50, y: 50 } },
      { p1: { x: -50, y: 50 }, p2: { x: -50, y: -50 } },
      ...state.walls
    ];

    let hit = null;
    let minT = 1.0;

    for (let l of lines) {
      const int = getLineIntersection(currentHead, tip, l.p1, l.p2);
      if (int && int.onSeg1 && int.onSeg2) {
        const dist = Math.sqrt(distSq(currentHead, int));
        const segLen = Math.sqrt(distSq(currentHead, tip));
        const t = segLen > EPSILON ? dist / segLen : 0;

        if (t < minT) {
          minT = t;
          hit = int;
        }
      }
    }

    if (hit) {
      g[activeProp] = false;
      g[headProp] = { x: hit.x, y: hit.y };
      spawnParticles(hit.x, hit.y, CFG.colors.wallGrow, 5);
    } else {
      g[headProp] = tip;
    }
  };

  updateHead(1);
  updateHead(2);

  const newLen = Math.sqrt(distSq(g.head1, g.head2));
  g.len = newLen;

  const centerX = (g.head1.x + g.head2.x) / 2;
  const centerY = (g.head1.y + g.head2.y) / 2;

  g.mesh.scale.x = g.len;
  g.mesh.rotation.y = -Math.atan2(g.dir.y, g.dir.x);
  g.mesh.position.set(centerX, CFG.wallH / 2, centerY);

  if (!g.active1 && !g.active2) {
    solidify();
  }
}

function solidify() {
  const g = state.growing;
  const success = slicePolygons(g.head2, g.head1);

  if (success) {
    g.mesh.material = MAT.wall;
    state.walls.push({ p1: g.head1, p2: g.head2, mesh: g.mesh });
  } else {
    scene.remove(g.mesh);
    spawnParticles(g.mesh.position.x, g.mesh.position.z, 0x555555, 5);
  }
  state.growing = null;
}

function slicePolygons(pA, pB) {
  let cutSuccess = false;
  let newPolys = [];

  state.polygons.forEach((poly) => {
    if (cutSuccess) {
      newPolys.push(poly);
      return;
    }

    let intersections = [];
    for (let i = 0; i < poly.length; i++) {
      let j = (i + 1) % poly.length;
      let int = getLineIntersection(pA, pB, poly[i], poly[j]);
      if (int && int.onSeg1 && int.onSeg2) {
        if (!intersections.some((pt) => distSq(pt, int) < EPSILON)) {
          intersections.push({ pt: int, index: i });
        }
      }
    }

    if (intersections.length !== 2) {
      newPolys.push(poly);
      return;
    }

    cutSuccess = true;
    intersections.sort((a, b) => distSq(pA, a.pt) - distSq(pA, b.pt));
    const i1 = intersections[0];
    const i2 = intersections[1];

    const poly1 = [i1.pt];
    let curr = (i1.index + 1) % poly.length;
    while (curr !== (i2.index + 1) % poly.length) {
      poly1.push(poly[curr]);
      curr = (curr + 1) % poly.length;
    }
    poly1.push(i2.pt);

    const poly2 = [i2.pt];
    curr = (i2.index + 1) % poly.length;
    while (curr !== (i1.index + 1) % poly.length) {
      poly2.push(poly[curr]);
      curr = (curr + 1) % poly.length;
    }
    poly2.push(i1.pt);

    newPolys.push(poly1);
    newPolys.push(poly2);
  });

  if (!cutSuccess) return false;

  state.polygons = [];
  newPolys.forEach((poly) => {
    let hasBall = false;
    for (let b of state.balls) {
      if (pointInPoly({ x: b.mesh.position.x, y: b.mesh.position.z }, poly)) {
        hasBall = true;
        break;
      }
    }
    if (!hasBall) {
      fillPoly(poly);
    } else {
      state.polygons.push(poly);
    }
  });

  return true;
}

function fillPoly(poly) {
  const shape = new THREE.Shape();
  shape.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) shape.lineTo(poly[i].x, poly[i].y);

  const extrudeSettings = { steps: 1, depth: CFG.wallH, bevelEnabled: false };
  const geo = new THREE.ExtrudeGeometry(shape, extrudeSettings);

  const mat = new THREE.MeshStandardMaterial({
    color: CFG.colors.fill,
    roughness: 0.9,
    metalness: 0.1,
    transparent: true,
    opacity: 0.8,
    side: THREE.DoubleSide
  });
  const mesh = new THREE.Mesh(geo, mat);

  mesh.rotation.x = Math.PI / 2;
  mesh.position.set(0, CFG.wallH, 0);
  mesh.scale.set(1, 1, -1);
  mesh.userData.isFilled = true;
  mesh.receiveShadow = true;

  scene.add(mesh);

  const edges = new THREE.EdgesGeometry(geo);
  const lineMat = new THREE.LineBasicMaterial({
    color: 0x445566,
    transparent: true,
    opacity: 0.3
  });
  const wireframe = new THREE.LineSegments(edges, lineMat);
  wireframe.rotation.x = Math.PI / 2;
  wireframe.position.set(0, CFG.wallH, 0);
  wireframe.scale.set(1, 1, -1);
  wireframe.userData.isFilled = true;
  scene.add(wireframe);

  const area = getPolyArea(poly);
  state.clearedArea += area;
}

function updateUI() {
  const pct = Math.min(
    100,
    Math.floor((state.clearedArea / state.totalArea) * 100)
  );

  const totalSeconds = Math.floor(state.time);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  const t = Math.floor((state.time * 10) % 10);
  const mStr = m.toString().padStart(2, "0");
  const sStr = s.toString().padStart(2, "0");
  const timeStr = `${mStr}:${sStr}.${t}`;

  // DOM OPTIMIZATION: Only update if values changed
  if (uiCache.pct !== pct) {
    document.getElementById("area").innerText = pct;
    uiCache.pct = pct;
  }
  if (uiCache.lives !== state.lives) {
    document.getElementById("lives").innerText = state.lives;
    uiCache.lives = state.lives;
  }
  if (uiCache.level !== state.level) {
    document.getElementById("level").innerText = state.level;
    uiCache.level = state.level;
  }
  if (uiCache.timeStr !== timeStr) {
    document.getElementById("time").innerText = timeStr;
    uiCache.timeStr = timeStr;
  }

  if (pct >= 75 && state.active) {
    state.active = false;
    state.level++;
    document.querySelector("#message-overlay h1").innerText = "LEVEL COMPLETE";
    document.getElementById("message-overlay").classList.remove("hidden");
    SFX.play("win");
  }
}

function updateCameraPosition() {
  const c = state.camera;
  c.phi = Math.max(0.1, Math.min(Math.PI / 2 - 0.1, c.phi));
  c.radius = Math.max(50, Math.min(300, c.radius));

  const x = c.radius * Math.sin(c.phi) * Math.sin(c.theta);
  const y = c.radius * Math.cos(c.phi);
  const z = c.radius * Math.sin(c.phi) * Math.cos(c.theta);

  camera.position.lerp(new THREE.Vector3(x, y, z), 0.1);
  camera.lookAt(0, 0, 0);
}

function updateCursor() {
  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObject(floorMesh);

  if (hits.length) {
    state.cursor.x = hits[0].point.x;
    state.cursor.y = hits[0].point.z;

    cursor.position.set(state.cursor.x, CFG.wallH / 2, state.cursor.y);
    cursor.scale.set(20, CFG.wallH / 4, CFG.wallThick);
    cursor.rotation.y = -state.cursor.angle;

    // UX: Visual Feedback for valid placement
    const p = { x: state.cursor.x, y: state.cursor.y };
    const inside = state.polygons.some((poly) => pointInPoly(p, poly));

    if (inside) {
      state.cursor.valid = true;
      cursor.material = MAT.cursorValid;
    } else {
      state.cursor.valid = false;
      cursor.material = MAT.cursorInvalid;
    }
  } else {
    // Ray missed the floor (e.g. pointing past the board edge). Don't leave
    // stale validity/position from a previous frame, which would let a click
    // spawn a wall off-board.
    state.cursor.valid = false;
    cursor.material = MAT.cursorInvalid;
  }
}

function animate(now) {
  requestAnimationFrame(animate);
  if (!now) now = performance.now();
  if (!state.lastFrame) state.lastFrame = now;

  const delta = (now - state.lastFrame) / 1000;
  state.lastFrame = now;

  if (state.active) {
    state.time += delta;
    state.balls.forEach((b) => b.update());
    handleBallCollisions();
    updateWall();
    updateUI();
  }

  // Always update cursor visually even if paused
  updateCursor();

  for (let i = state.particles.length - 1; i >= 0; i--) {
    if (!state.particles[i].update()) {
      state.particles.splice(i, 1);
    }
  }

  updateCameraPosition();
  renderer.render(scene, camera);
}

function configureScene() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  dl.position.set(-50, 100, 50);
  dl.castShadow = true;
  dl.shadow.camera.left = -60;
  dl.shadow.camera.right = 60;
  dl.shadow.camera.top = 60;
  dl.shadow.camera.bottom = -60;
  dl.shadow.mapSize.width = 2048;
  dl.shadow.mapSize.height = 2048;

  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  floorMesh.position.y = -0.1;

  scene.fog = new THREE.FogExp2(0x000000, 0.003);

  scene.add(new THREE.AmbientLight(0xffffff, 0.4));
  scene.add(dl);
  scene.add(floorMesh);
  scene.add(gridHelper);
  scene.add(borderGrp);
  scene.add(cursor);

  makeBorder();
  updateCameraPosition();
  container.appendChild(renderer.domElement);
}

window.addEventListener("contextmenu", (e) => e.preventDefault());

window.addEventListener("mousemove", (e) => {
  if (state.camera.dragging) {
    const deltaX = e.clientX - state.camera.lastMouse.x;
    const deltaY = e.clientY - state.camera.lastMouse.y;
    state.camera.lastMouse.x = e.clientX;
    state.camera.lastMouse.y = e.clientY;
    const sensitivity = 0.005;
    state.camera.theta -= deltaX * sensitivity;
    state.camera.phi -= deltaY * sensitivity;
    return;
  }
  // Lightweight mouse update
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
});

window.addEventListener("wheel", (e) => {
  if (e.shiftKey) {
    state.camera.radius += e.deltaY * 0.1;
  } else {
    state.cursor.angle += e.deltaY * 0.002;
    cursor.rotation.y = -state.cursor.angle;
  }
});

window.addEventListener("mousedown", (e) => {
  if (e.button === 2) {
    state.camera.dragging = true;
    state.camera.lastMouse.x = e.clientX;
    state.camera.lastMouse.y = e.clientY;
    return;
  }
  if (!state.active || state.growing || e.button !== 0) return;
  startWall();
});

window.addEventListener("mouseup", () => {
  state.camera.dragging = false;
});

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

document.getElementById("start-btn").addEventListener("click", () => {
  SFX.ctx.resume();
  if (state.lives <= 0) startGame();
  else startLevel();
});

configureScene();

animate();
