const canvas = document.querySelector("#game");
const gl = canvas.getContext("webgl", { antialias: true, alpha: false });
const sparkCount = document.querySelector("#spark-count");
const moveTag = document.querySelector("#move-tag");
const toast = document.querySelector("#toast");
const winScreen = document.querySelector("#win-screen");

if (!gl) {
  toast.textContent = "Este navegador não oferece suporte a WebGL.";
  throw new Error("WebGL is not available");
}

const vertexShaderSource = `
  attribute vec3 aPosition;
  attribute vec3 aColor;
  uniform mat4 uViewProjection;
  varying vec3 vColor;
  void main() {
    gl_Position = uViewProjection * vec4(aPosition, 1.0);
    vColor = aColor;
  }
`;

const fragmentShaderSource = `
  precision mediump float;
  varying vec3 vColor;
  void main() {
    gl_FragColor = vec4(vColor, 1.0);
  }
`;

function compileShader(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(message || "Shader compilation failed");
  }
  return shader;
}

const program = gl.createProgram();
gl.attachShader(program, compileShader(gl.VERTEX_SHADER, vertexShaderSource));
gl.attachShader(program, compileShader(gl.FRAGMENT_SHADER, fragmentShaderSource));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  throw new Error(gl.getProgramInfoLog(program) || "WebGL program linking failed");
}

gl.useProgram(program);
const positionAttribute = gl.getAttribLocation(program, "aPosition");
const colorAttribute = gl.getAttribLocation(program, "aColor");
const viewProjectionUniform = gl.getUniformLocation(program, "uViewProjection");
const vertexBuffer = gl.createBuffer();
gl.enable(gl.DEPTH_TEST);
gl.disable(gl.CULL_FACE);

const keys = new Set();
const pressed = new Set();
const sparks = [
  { x: 1.2, y: 1.35, z: 0.2, taken: false },
  { x: 10.7, y: 3.25, z: -1.6, taken: false },
  { x: 16.4, y: 1.35, z: 1.3, taken: false }
];
const platforms = [
  { x: -1, z: 0, top: 0, width: 10, depth: 9 },
  { x: 6, z: 0.4, top: 1, width: 4, depth: 4 },
  { x: 10.7, z: -1.6, top: 2, width: 3.4, depth: 3.4 },
  { x: 16, z: 0, top: 0, width: 9, depth: 9 },
  { x: 3.4, z: -2.4, top: 2.15, width: 2.5, depth: 2.4 },
  { x: 14.2, z: 2.4, top: 1.25, width: 2.7, depth: 2.6 }
];
const WATER_LEVEL = -1.05;
const enemies = [
  { kind: "prism", startX: 0, startZ: 1.2, floorY: 0, x: 0, y: 0, z: 1.2, phase: 0, direction: 1, range: 1, speed: 1.25, alive: true },
  { kind: "drone", startX: 9.6, startZ: -0.7, floorY: 2, x: 9.6, y: 3.1, z: -0.7, phase: 1.3, direction: -1, range: 0.65, speed: 1, alive: true }
];

const player = {
  x: -4,
  y: 0,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  facing: 0,
  grounded: false,
  jumpCount: 0,
  lastJumpAt: 0,
  wallNormalX: 0,
  wallNormalZ: 0,
  wallTouchTimer: 0,
  move: "VIAJANTE",
  moveTimer: 0,
  diveTimer: 0,
  rollTimer: 0,
  trickTimer: 0,
  groundPounding: false,
  hitTimer: 0,
  ledge: null
};

const cap = {
  state: "rest",
  mode: "forward",
  targetSpark: null,
  x: -4,
  y: 2,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  facing: 0,
  timer: 0
};

const camera = { yaw: 0.65, pitch: 0.38, distance: 9.5, target: [0, 1, 0] };
let cameraDragging = false;
let lastPointer = null;
let won = false;
let lastToast = 0;
let lastFrame = 0;
let elapsed = 0;

function say(message) {
  toast.textContent = message;
  toast.classList.remove("fade");
  lastToast = performance.now();
}

function setMove(name, duration = 0.75) {
  player.move = name;
  player.moveTimer = duration;
  moveTag.textContent = name;
}

function throwCap(mode = "forward") {
  if (cap.state !== "rest") {
    cap.state = "returning";
    cap.targetSpark = null;
    cap.timer = 0;
    say("O cap está voltando para você.");
    return;
  }

  const targetSpark = mode === "homing"
    ? sparks.filter(spark => !spark.taken).sort((a, b) =>
      Math.hypot(a.x - player.x, a.y - player.y, a.z - player.z) -
      Math.hypot(b.x - player.x, b.y - player.y, b.z - player.z))[0]
    : null;
  cap.mode = mode === "homing" && !targetSpark ? "forward" : mode;
  cap.targetSpark = targetSpark || null;
  const forwardX = Math.sin(player.facing);
  const forwardZ = Math.cos(player.facing);
  cap.state = "outbound";
  cap.x = player.x + forwardX * 0.75;
  cap.y = player.y + 1.65;
  cap.z = player.z + forwardZ * 0.75;
  cap.vx = forwardX * 12;
  cap.vy = 1.4;
  cap.vz = forwardZ * 12;
  cap.facing = player.facing;
  cap.timer = 0;
  if (cap.mode === "homing") {
    const dx = targetSpark.x - cap.x;
    const dy = targetSpark.y - cap.y;
    const dz = targetSpark.z - cap.z;
    const distance = Math.hypot(dx, dy, dz) || 1;
    cap.vx = dx / distance * 13;
    cap.vy = dy / distance * 13;
    cap.vz = dz / distance * 13;
    cap.facing = Math.atan2(dx, dz);
    say("Lançamento teleguiado! O cap espera por F depois de encontrar a faísca.");
  } else if (cap.mode === "spin") {
    say("Lançamento giratório! O cap fica no local; F chama de volta.");
  } else {
    say("Cap lançado! Pule sobre ele para ganhar impulso; F chama de volta.");
  }
}

function reset() {
  player.x = -4;
  player.y = 0;
  player.z = 0;
  player.vx = 0;
  player.vy = 0;
  player.vz = 0;
  player.facing = 0;
  player.grounded = false;
  player.jumpCount = 0;
  player.lastJumpAt = 0;
  player.wallNormalX = 0;
  player.wallNormalZ = 0;
  player.wallTouchTimer = 0;
  player.move = "VIAJANTE";
  player.moveTimer = 0;
  player.diveTimer = 0;
  player.rollTimer = 0;
  player.trickTimer = 0;
  player.groundPounding = false;
  player.hitTimer = 0;
  player.ledge = null;
  cap.state = "rest";
  cap.mode = "forward";
  cap.targetSpark = null;
  cap.x = player.x;
  cap.y = player.y + 2.2;
  cap.z = player.z;
  cap.vx = 0;
  cap.vy = 0;
  cap.vz = 0;
  cap.facing = 0;
  cap.timer = 0;
  camera.yaw = 0.65;
  camera.pitch = 0.38;
  camera.distance = 9.5;
  camera.target = [player.x, 1, player.z];
  for (const spark of sparks) spark.taken = false;
  for (const enemy of enemies) {
    enemy.x = enemy.startX;
    enemy.y = enemy.floorY;
    enemy.z = enemy.startZ;
    enemy.phase = 0;
    enemy.direction = 1;
    enemy.alive = true;
  }
  sparkCount.textContent = "0";
  moveTag.textContent = "VIAJANTE";
  won = false;
  winScreen.hidden = true;
  say("F lança o cap; pressione F novamente para chamá-lo de volta.");
}

function length2(x, z) {
  return Math.hypot(x, z);
}

function jump(now) {
  if (player.wallTouchTimer > 0 && (player.wallNormalX || player.wallNormalZ)) {
    player.vx = player.wallNormalX * 8;
    player.vz = player.wallNormalZ * 8;
    player.vy = 10.2;
    player.grounded = false;
    player.jumpCount = 1;
    player.lastJumpAt = now;
    player.wallNormalX = 0;
    player.wallNormalZ = 0;
    player.wallTouchTimer = 0;
    player.trickTimer = 0.45;
    setMove("SALTO NA PAREDE", 0.85);
    return;
  }

  if (player.grounded) {
    const crouching = keys.has("c");
    const horizontalSpeed = length2(player.vx, player.vz);
    if (crouching && horizontalSpeed > 2) {
      const directionLength = horizontalSpeed || 1;
      player.vx = player.vx / directionLength * 11;
      player.vz = player.vz / directionLength * 11;
      player.vy = 8.8;
      setMove("SALTO LONGO", 1.1);
    } else if (keys.has("r")) {
      player.vx += Math.cos(player.facing) * 3.2;
      player.vz -= Math.sin(player.facing) * 3.2;
      player.vy = 9.6;
      player.trickTimer = 0.6;
      setMove("SALTO GIRATÓRIO", 0.85);
    } else if (keys.has("z") || crouching) {
      player.vx = -Math.sin(player.facing) * 4.5;
      player.vz = -Math.cos(player.facing) * 4.5;
      player.vy = 11;
      player.trickTimer = 0.55;
      setMove("MORTAL PARA TRÁS", 0.9);
    } else if (keys.has("x")) {
      const side = keys.has("a") ? -1 : 1;
      player.vx = Math.cos(player.facing) * 7 * side;
      player.vz = -Math.sin(player.facing) * 7 * side;
      player.vy = 10.4;
      player.trickTimer = 0.5;
      setMove("SALTO LATERAL", 0.85);
    } else {
      player.vy = keys.has("shift") ? 10 : 8.6;
      setMove(keys.has("shift") ? "SALTO POTENTE" : "SALTO", 0.7);
    }
    player.grounded = false;
    player.jumpCount = 1;
    player.lastJumpAt = now;
    return;
  }

  if (player.jumpCount < 3 && now - player.lastJumpAt < 700) {
    player.jumpCount += 1;
    player.vy = player.jumpCount === 3 ? 10.8 : 9.2;
    player.lastJumpAt = now;
    setMove(player.jumpCount === 3 ? "SALTO TRIPLO" : "SALTO DUPLO", 0.8);
  }
}

function moveHorizontally(dt) {
  const previousX = player.x;
  const previousZ = player.z;
  player.x += player.vx * dt;
  player.z += player.vz * dt;
  let wallNormalX = 0;
  let wallNormalZ = 0;

  for (const platform of platforms) {
    const overlapsHeight = player.y < platform.top - 0.02 && player.y + 1.9 > platform.top - 0.75;
    if (!overlapsHeight) continue;

    const overlapX = platform.width / 2 + 0.28 - Math.abs(player.x - platform.x);
    const overlapZ = platform.depth / 2 + 0.28 - Math.abs(player.z - platform.z);
    if (overlapX <= 0 || overlapZ <= 0) continue;

    if (overlapX < overlapZ) {
      player.x = previousX;
      player.vx = 0;
      wallNormalX = previousX <= platform.x ? -1 : 1;
    } else {
      player.z = previousZ;
      player.vz = 0;
      wallNormalZ = previousZ <= platform.z ? -1 : 1;
    }
  }

  if (wallNormalX || wallNormalZ) {
    player.wallNormalX = wallNormalX;
    player.wallNormalZ = wallNormalZ;
    player.wallTouchTimer = 0.24;
  } else {
    player.wallTouchTimer = Math.max(0, player.wallTouchTimer - dt);
    if (player.wallTouchTimer === 0) {
      player.wallNormalX = 0;
      player.wallNormalZ = 0;
    }
  }
}

function collectSpark(spark) {
  if (spark.taken) return;
  spark.taken = true;
  const total = sparks.filter(item => item.taken).length;
  sparkCount.textContent = String(total);
  say(total === 3 ? "As três faíscas! O portal está desperto." : "Faísca encontrada. Continue explorando!");
}

function updateEnemies(dt, previousY, now) {
  for (const enemy of enemies) {
    if (!enemy.alive) continue;

    enemy.phase += dt;
    if (enemy.kind === "prism") {
      enemy.x += enemy.direction * enemy.speed * dt;
      if (Math.abs(enemy.x - enemy.startX) > enemy.range) {
        enemy.x = enemy.startX + Math.sign(enemy.x - enemy.startX) * enemy.range;
        enemy.direction *= -1;
      }
      enemy.y = enemy.floorY + Math.abs(Math.sin(enemy.phase * 7)) * 0.08;
      enemy.z = enemy.startZ + Math.sin(enemy.phase * 1.8) * 0.18;
    } else {
      enemy.x = enemy.startX + Math.sin(enemy.phase * 1.4) * enemy.range;
      enemy.y = enemy.floorY + 1.1 + Math.sin(enemy.phase * 3.2) * 0.22;
      enemy.z = enemy.startZ + Math.cos(enemy.phase * 1.7) * 0.22;
    }

    const enemyTop = enemy.kind === "prism" ? enemy.y + 0.82 : enemy.y + 0.42;
    const enemyBottom = enemy.kind === "prism" ? enemy.y : enemy.y - 0.42;
    const horizontalDistance = Math.hypot(player.x - enemy.x, player.z - enemy.z);
    if (horizontalDistance > 0.82) continue;

    if (player.vy < 0 && previousY >= enemyTop - 0.08 && player.y <= enemyTop + 0.12) {
      enemy.alive = false;
      player.y = enemyTop + 0.08;
      player.vy = 9.8;
      player.grounded = false;
      player.jumpCount = 1;
      player.lastJumpAt = now;
      player.groundPounding = false;
      setMove("REBOTE NO SENTINELA", 0.8);
      say("Sentinela desativado! Você saltou sobre ele.");
      continue;
    }

    const verticalOverlap = player.y < enemyTop && player.y + 1.6 > enemyBottom;
    if (verticalOverlap && player.hitTimer === 0) {
      const directionX = player.x - enemy.x || Math.sin(player.facing);
      const directionZ = player.z - enemy.z || Math.cos(player.facing);
      const directionLength = Math.hypot(directionX, directionZ) || 1;
      player.vx = directionX / directionLength * 7;
      player.vz = directionZ / directionLength * 7;
      player.vy = 6.5;
      player.grounded = false;
      player.hitTimer = 0.9;
      setMove("ATINGIDO", 0.65);
      say("Cuidado com os sentinelas: pule sobre eles ou use o cap.");
    }
  }
}

function tryGrabLedge() {
  if (player.grounded || player.vy >= 0 || player.y < WATER_LEVEL + 0.55) return false;

  for (const platform of platforms) {
    const bodyNearTop = player.y < platform.top && player.y + 1.6 > platform.top - 0.05;
    if (!bodyNearTop) continue;

    const offsetX = player.x - platform.x;
    const offsetZ = player.z - platform.z;
    const nearXEdge = Math.abs(Math.abs(offsetX) - platform.width / 2) < 0.58;
    const nearZEdge = Math.abs(Math.abs(offsetZ) - platform.depth / 2) < 0.58;

    if (nearXEdge && Math.abs(offsetZ) < platform.depth / 2 + 0.25) {
      const side = Math.sign(offsetX) || (player.vx >= 0 ? 1 : -1);
      player.ledge = {
        x: platform.x + side * (platform.width / 2 + 0.28),
        z: Math.max(platform.z - platform.depth / 2 + 0.28,
          Math.min(platform.z + platform.depth / 2 - 0.28, player.z)),
        top: platform.top,
        normalX: side,
        normalZ: 0
      };
    } else if (nearZEdge && Math.abs(offsetX) < platform.width / 2 + 0.25) {
      const side = Math.sign(offsetZ) || (player.vz >= 0 ? 1 : -1);
      player.ledge = {
        x: Math.max(platform.x - platform.width / 2 + 0.28,
          Math.min(platform.x + platform.width / 2 - 0.28, player.x)),
        z: platform.z + side * (platform.depth / 2 + 0.28),
        top: platform.top,
        normalX: 0,
        normalZ: side
      };
    }

    if (player.ledge) {
      player.x = player.ledge.x;
      player.y = platform.top - 1.4;
      player.z = player.ledge.z;
      player.vx = 0;
      player.vy = 0;
      player.vz = 0;
      player.grounded = false;
      setMove("AGARRADO NA BORDA", 0.5);
      say("Agarrado à borda! Espaço sobe; S solta.");
      return true;
    }
  }
  return false;
}

function handleLedge(dt, now) {
  const ledge = player.ledge;
  if (pressed.has("f")) throwCap(keys.has("g") ? "homing" : keys.has("r") ? "spin" : "forward");
  if (pressed.has(" ") || pressed.has("arrowup")) {
    player.x = ledge.x - ledge.normalX * 0.58;
    player.z = ledge.z - ledge.normalZ * 0.58;
    player.y = ledge.top;
    player.vy = 0;
    player.grounded = true;
    player.jumpCount = 0;
    player.ledge = null;
    setMove("SUBIU NA BORDA", 0.7);
  } else if (pressed.has("s") || pressed.has("arrowdown")) {
    player.y = ledge.top - 1.4;
    player.vy = -2.5;
    player.grounded = false;
    player.ledge = null;
    setMove("SOLTOU A BORDA", 0.6);
  } else {
    moveTag.textContent = "AGARRADO NA BORDA";
  }

  updateCap(dt, player.y, now);
  player.hitTimer = Math.max(0, player.hitTimer - dt);
  player.moveTimer = Math.max(0, player.moveTimer - dt);
  pressed.clear();
}

function updateCap(dt, previousY, now) {
  if (cap.state === "rest") {
    cap.x = player.x;
    cap.y = player.y + 2.2;
    cap.z = player.z;
    cap.facing = player.facing;
    return;
  }

  cap.timer += dt;
  if (cap.state === "outbound") {
    if (cap.mode === "spin") {
      const angle = cap.facing + cap.timer * 11;
      cap.x = player.x + Math.sin(angle) * 1.35;
      cap.y = player.y + 1.55 + Math.sin(cap.timer * 14) * 0.12;
      cap.z = player.z + Math.cos(angle) * 1.35;
    } else if (cap.mode === "homing" && cap.targetSpark && cap.targetSpark.taken) {
      cap.targetSpark = null;
      cap.state = "hover";
      cap.mode = "forward";
      cap.timer = 0;
      cap.vx = 0;
      cap.vy = 0;
      cap.vz = 0;
    } else if (cap.mode === "homing" && cap.targetSpark && !cap.targetSpark.taken) {
      const dx = cap.targetSpark.x - cap.x;
      const dy = cap.targetSpark.y - cap.y;
      const dz = cap.targetSpark.z - cap.z;
      const distance = Math.hypot(dx, dy, dz) || 1;
      if (distance < 0.55) {
        collectSpark(cap.targetSpark);
        cap.targetSpark = null;
        cap.state = "hover";
        cap.mode = "forward";
        cap.timer = 0;
        cap.vx = 0;
        cap.vy = 0;
        cap.vz = 0;
      } else {
        const step = Math.min(distance, 13 * dt) / distance;
        cap.x += dx * step;
        cap.y += dy * step;
        cap.z += dz * step;
        cap.facing = Math.atan2(dx, dz);
      }
    } else {
      cap.x += cap.vx * dt;
      cap.y += cap.vy * dt;
      cap.z += cap.vz * dt;
      cap.vy -= 5 * dt;
    }

    const flightLimit = cap.mode === "spin" ? 0.72 : cap.mode === "homing" ? 1.1 : 0.42;
    const maxDistance = cap.mode === "forward" ? 5.2 : 12;
    if (cap.timer > flightLimit || Math.hypot(cap.x - player.x, cap.z - player.z) > maxDistance) {
      cap.state = "hover";
      cap.timer = 0;
      cap.vx = 0;
      cap.vy = 0;
      cap.vz = 0;
      cap.mode = "forward";
    }
  } else if (cap.state === "hover") {
    cap.timer = 0;
  } else if (cap.state === "returning") {
    const dx = player.x - cap.x;
    const dy = player.y + 2.2 - cap.y;
    const dz = player.z - cap.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance < 0.55) {
      cap.state = "rest";
      cap.mode = "forward";
      cap.targetSpark = null;
      cap.timer = 0;
    } else {
      const step = Math.min(distance, 14 * dt) / distance;
      cap.x += dx * step;
      cap.y += dy * step;
      cap.z += dz * step;
      cap.facing = Math.atan2(dx, dz);
    }
  }

  if (cap.state === "hover" && !player.grounded && player.vy < 0) {
    const surfaceY = cap.y - 0.08;
    const horizontalDistance = Math.hypot(player.x - cap.x, player.z - cap.z);
    if (previousY >= surfaceY - 0.12 && player.y <= surfaceY + 0.15 && horizontalDistance < 0.72) {
      player.y = surfaceY + 0.03;
      player.vy = 11.4;
      player.jumpCount = 1;
      player.lastJumpAt = now;
      player.grounded = false;
      cap.timer = 0;
      setMove("IMPULSO DO CAP", 0.8);
      say("Impulso recebido! Pressione F para chamar o cap de volta.");
    }
  }

  for (const spark of sparks) {
    if (!spark.taken && Math.hypot(cap.x - spark.x, cap.y - spark.y, cap.z - spark.z) < 0.65) {
      collectSpark(spark);
    }
  }

  if (cap.state === "outbound" || cap.state === "hover") {
    for (const enemy of enemies) {
      if (!enemy.alive) continue;
      const enemyY = enemy.kind === "prism" ? enemy.y + 0.42 : enemy.y;
      if (Math.hypot(cap.x - enemy.x, cap.y - enemyY, cap.z - enemy.z) < 0.72) {
        enemy.alive = false;
        if (cap.mode !== "spin") {
          cap.state = "hover";
          cap.mode = "forward";
          cap.targetSpark = null;
          cap.timer = 0;
          cap.vx = 0;
          cap.vy = 0;
          cap.vz = 0;
        }
        say("O cap desativou um sentinela!");
        break;
      }
    }
  }
}

function updatePlayer(dt, now) {
  if (player.ledge) {
    handleLedge(dt, now);
    return;
  }

  const swimming = player.y < WATER_LEVEL + 0.55;
  const forwardInput = Number(keys.has("w") || keys.has("arrowup")) - Number(keys.has("s") || keys.has("arrowdown"));
  const rightInput = Number(keys.has("d") || keys.has("arrowright")) - Number(keys.has("a") || keys.has("arrowleft"));
  const inputLength = Math.hypot(forwardInput, rightInput);
  const inputForward = inputLength ? forwardInput / inputLength : 0;
  const inputRight = inputLength ? rightInput / inputLength : 0;
  const crouching = !swimming && keys.has("c") && player.grounded;
  const rolling = !swimming && keys.has("shift") && keys.has("c") && inputLength && player.grounded;
  const speed = swimming ? (keys.has("shift") ? 5.2 : 3.4)
    : rolling ? 10.5
    : crouching ? 2.8
    : keys.has("shift") ? 8.3
    : 5.4;
  const forwardX = -Math.sin(camera.yaw);
  const forwardZ = -Math.cos(camera.yaw);
  const rightX = Math.cos(camera.yaw);
  const rightZ = -Math.sin(camera.yaw);
  const targetVX = (forwardX * inputForward + rightX * inputRight) * speed;
  const targetVZ = (forwardZ * inputForward + rightZ * inputRight) * speed;
  const acceleration = swimming ? 8 : player.grounded ? 24 : 10;

  player.vx += Math.max(-acceleration * dt, Math.min(acceleration * dt, targetVX - player.vx));
  player.vz += Math.max(-acceleration * dt, Math.min(acceleration * dt, targetVZ - player.vz));
  if (!inputLength && player.grounded) {
    player.vx *= Math.max(0, 1 - 12 * dt);
    player.vz *= Math.max(0, 1 - 12 * dt);
  }
  if (inputLength) player.facing = Math.atan2(player.vx, player.vz);

  if (pressed.has("f")) throwCap(keys.has("g") ? "homing" : keys.has("r") ? "spin" : "forward");
  if (swimming && (pressed.has(" ") || pressed.has("arrowup"))) {
    player.vy = 5.6;
    setMove("BRAÇADA", 0.45);
  } else if (pressed.has(" ") || pressed.has("arrowup")) {
    jump(now);
  }

  if (swimming && pressed.has("e")) {
    const direction = length2(player.vx, player.vz) > 0.5
      ? [player.vx, player.vz]
      : [Math.sin(player.facing), Math.cos(player.facing)];
    const magnitude = length2(direction[0], direction[1]) || 1;
    player.vx = direction[0] / magnitude * 8;
    player.vz = direction[1] / magnitude * 8;
    setMove("IMPULSO AQUÁTICO", 0.55);
  } else if (pressed.has("e") && !player.grounded) {
    const direction = length2(player.vx, player.vz) > 0.5
      ? [player.vx, player.vz]
      : [Math.sin(player.facing), Math.cos(player.facing)];
    const magnitude = length2(direction[0], direction[1]) || 1;
    player.vx = direction[0] / magnitude * 12;
    player.vz = direction[1] / magnitude * 12;
    player.vy = -2.6;
    player.diveTimer = 0.45;
    setMove("MERGULHO", 0.65);
  }
  if (swimming && pressed.has("q")) {
    player.vy = -4.5;
    setMove("MERGULHO AQUÁTICO", 0.55);
  } else if (pressed.has("q") && !player.grounded) {
    player.vy = -24;
    player.groundPounding = true;
    setMove("IMPACTO", 0.7);
  }
  if (keys.has("shift") && keys.has("c") && player.grounded && inputLength && !player.rollTimer) {
    player.rollTimer = 0.55;
    setMove("ROLAMENTO", 0.65);
  }

  moveHorizontally(dt);
  const wallSliding = !swimming && player.wallTouchTimer > 0 && player.vy < 0 && !player.grounded;
  if (wallSliding && player.moveTimer === 0) setMove("DESLIZANDO NA PAREDE", 0.3);
  const oldY = player.y;
  if (swimming) {
    const floatHeight = WATER_LEVEL - 0.55;
    player.vy += ((floatHeight - player.y) * 5 - player.vy * 2.2) * dt;
  } else {
    player.vy -= 25 * dt;
  }
  if (wallSliding) player.vy = Math.max(player.vy, -2.5);
  player.y += player.vy * dt;
  player.grounded = false;
  updateEnemies(dt, oldY, now);

  if (player.vy <= 0) {
    for (const platform of platforms) {
      const withinX = Math.abs(player.x - platform.x) < platform.width / 2 + 0.28;
      const withinZ = Math.abs(player.z - platform.z) < platform.depth / 2 + 0.28;
      if (withinX && withinZ && oldY >= platform.top - 0.02 && player.y <= platform.top) {
        player.y = platform.top;
        if (player.groundPounding) {
          player.groundPounding = false;
          player.vy = 11.6;
          player.grounded = false;
          player.jumpCount = 1;
          player.lastJumpAt = now;
          setMove("SALTO DE IMPACTO", 0.85);
          say("Impacto no chão! O rebote lançou você para cima.");
          break;
        }
        player.vy = 0;
        player.grounded = true;
        player.jumpCount = 0;
      }
    }
  }

  if (!player.grounded) tryGrabLedge();

  if (player.y < -12) {
    player.x = -4;
    player.y = 3;
    player.z = 0;
    player.vx = 0;
    player.vy = 0;
    player.vz = 0;
    player.groundPounding = false;
    say("Você caiu! Voltou ao começo do vale.");
  }

  updateCap(dt, oldY, now);

  for (const spark of sparks) {
    if (!spark.taken && Math.hypot(player.x - spark.x, player.y + 0.9 - spark.y, player.z - spark.z) < 1.05) {
      collectSpark(spark);
    }
  }

  if (sparks.every(spark => spark.taken) && player.x > 18.1 && Math.abs(player.z) < 2.5) {
    won = true;
    winScreen.hidden = false;
  }

  player.diveTimer = Math.max(0, player.diveTimer - dt);
  player.rollTimer = Math.max(0, player.rollTimer - dt);
  player.trickTimer = Math.max(0, player.trickTimer - dt);
  player.hitTimer = Math.max(0, player.hitTimer - dt);
  player.moveTimer = Math.max(0, player.moveTimer - dt);
  if (player.moveTimer === 0) {
    const state = swimming ? "NADANDO" : player.grounded ? (inputLength ? (keys.has("shift") ? "CORRIDA" : "CAMINHADA") : "VIAJANTE") : "NO AR";
    player.move = state;
    moveTag.textContent = state;
  }

  pressed.clear();
}

function resize() {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(rect.width * ratio));
  const height = Math.max(1, Math.round(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
    gl.viewport(0, 0, width, height);
  }
}

function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

function normalize(vector) {
  const size = Math.hypot(vector[0], vector[1], vector[2]) || 1;
  return [vector[0] / size, vector[1] / size, vector[2] / size];
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function lookAt(eye, target) {
  const z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = normalize(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1
  ]);
}

function multiplyMatrices(a, b) {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      out[column * 4 + row] =
        a[row] * b[column * 4] +
        a[4 + row] * b[column * 4 + 1] +
        a[8 + row] * b[column * 4 + 2] +
        a[12 + row] * b[column * 4 + 3];
    }
  }
  return out;
}

function colorValues(color, shade = 1) {
  return [color[0] * shade, color[1] * shade, color[2] * shade];
}

function addTriangle(vertices, colors, a, b, c, color) {
  for (const point of [a, b, c]) {
    vertices.push(point[0], point[1], point[2]);
    colors.push(color[0], color[1], color[2]);
  }
}

function addBox(vertices, colors, x, y, z, width, height, depth, color, rotation = 0) {
  const faces = [
    [[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]],
    [[.5,-.5,-.5],[-.5,-.5,-.5],[-.5,.5,-.5],[.5,.5,-.5]],
    [[-.5,-.5,-.5],[-.5,-.5,.5],[-.5,.5,.5],[-.5,.5,-.5]],
    [[.5,-.5,.5],[.5,-.5,-.5],[.5,.5,-.5],[.5,.5,.5]],
    [[-.5,.5,.5],[.5,.5,.5],[.5,.5,-.5],[-.5,.5,-.5]],
    [[-.5,-.5,-.5],[.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,.5]]
  ];
  const shades = [0.92, 0.62, 0.76, 0.82, 1.12, 0.55];
  const cosine = Math.cos(rotation);
  const sine = Math.sin(rotation);
  const transform = point => [
    x + point[0] * width * cosine + point[2] * depth * sine,
    y + point[1] * height,
    z - point[0] * width * sine + point[2] * depth * cosine
  ];
  for (let index = 0; index < faces.length; index++) {
    const face = faces[index].map(transform);
    const shade = colorValues(color, shades[index]);
    addTriangle(vertices, colors, face[0], face[1], face[2], shade);
    addTriangle(vertices, colors, face[0], face[2], face[3], shade);
  }
}

function addSphere(vertices, colors, x, y, z, sx, sy, sz, color, segments = 10, rings = 7) {
  for (let ring = 0; ring < rings; ring++) {
    const top = Math.PI * ring / rings;
    const bottom = Math.PI * (ring + 1) / rings;
    for (let segment = 0; segment < segments; segment++) {
      const left = Math.PI * 2 * segment / segments;
      const right = Math.PI * 2 * (segment + 1) / segments;
      const point = (latitude, longitude) => [
        x + Math.sin(latitude) * Math.cos(longitude) * sx,
        y + Math.cos(latitude) * sy,
        z + Math.sin(latitude) * Math.sin(longitude) * sz
      ];
      const a = point(top, left);
      const b = point(bottom, left);
      const c = point(bottom, right);
      const d = point(top, right);
      const shade = 0.88 + 0.22 * Math.cos(left) * Math.sin(top);
      const shaded = colorValues(color, shade);
      addTriangle(vertices, colors, a, b, c, shaded);
      addTriangle(vertices, colors, a, c, d, shaded);
    }
  }
}

function addGem(vertices, colors, spark, time) {
  if (spark.taken) return;
  const spin = time * 0.0015;
  const radius = 0.31;
  const points = [
    [0, 0.46, 0], [radius, 0, 0], [0, 0, radius],
    [-radius, 0, 0], [0, 0, -radius], [0, -0.46, 0]
  ];
  const rotatePoint = point => [
    spark.x + point[0] * Math.cos(spin) + point[2] * Math.sin(spin),
    spark.y + point[1],
    spark.z - point[0] * Math.sin(spin) + point[2] * Math.cos(spin)
  ];
  const faces = [
    [0,1,2],[0,2,3],[0,3,4],[0,4,1],
    [5,2,1],[5,3,2],[5,4,3],[5,1,4]
  ];
  const palette = [[1,.87,.43],[1,.72,.28],[1,.94,.68],[.96,.68,.29]];
  faces.forEach((face, index) => {
    addTriangle(vertices, colors, rotatePoint(points[face[0]]), rotatePoint(points[face[1]]), rotatePoint(points[face[2]]), palette[index % palette.length]);
  });
}

function addCap(vertices, colors, x, y, z, facing, time) {
  const spinning = cap.mode === "spin" || cap.state === "outbound" || cap.state === "returning";
  const angle = facing + (spinning ? time * 0.012 : 0);
  const forwardX = Math.sin(angle);
  const forwardZ = Math.cos(angle);
  addSphere(vertices, colors, x, y, z, 0.37, 0.27, 0.36, [0.12, 0.63, 0.64], 12, 8);
  addSphere(vertices, colors, x + forwardX * 0.15, y - 0.16, z + forwardZ * 0.15,
    0.55, 0.065, 0.42, [0.08, 0.39, 0.48], 12, 6);
  addBox(vertices, colors, x, y - 0.01, z, 0.44, 0.08, 0.13, [0.24, 0.82, 0.75], angle);
  addSphere(vertices, colors, x - forwardX * 0.04, y + 0.27, z - forwardZ * 0.04,
    0.12, 0.13, 0.12, [1, 0.79, 0.36], 8, 6);

  if (spinning) {
    for (let i = 1; i <= 3; i++) {
      addSphere(vertices, colors, x - forwardX * i * 0.28, y - i * 0.035, z - forwardZ * i * 0.28,
        0.07 - i * 0.012, 0.07 - i * 0.012, 0.07 - i * 0.012, [0.96, 0.78, 0.4], 6, 4);
    }
  }
}

function addEnemy(vertices, colors, enemy, time) {
  if (!enemy.alive) return;

  if (enemy.kind === "prism") {
    const rotation = enemy.phase * enemy.direction * 1.2;
    const centerY = enemy.y + 0.42;
    addBox(vertices, colors, enemy.x, centerY, enemy.z, 0.7, 0.68, 0.7, [0.28, 0.39, 0.56], rotation);
    addSphere(vertices, colors, enemy.x, centerY + 0.04, enemy.z, 0.18, 0.2, 0.18, [0.9, 0.54, 0.28], 8, 6);
    for (let i = 0; i < 3; i++) {
      const angle = rotation + i * Math.PI * 2 / 3;
      addBox(vertices, colors,
        enemy.x + Math.cos(angle) * 0.48,
        centerY + 0.08 + Math.sin(enemy.phase * 4 + i) * 0.07,
        enemy.z + Math.sin(angle) * 0.48,
        0.22, 0.28, 0.22, [0.42, 0.75, 0.76], angle);
    }
  } else {
    const centerY = enemy.y;
    const rotation = enemy.phase * 1.7;
    addSphere(vertices, colors, enemy.x, centerY, enemy.z, 0.38, 0.35, 0.38, [0.28, 0.34, 0.51], 10, 7);
    addSphere(vertices, colors, enemy.x, centerY, enemy.z, 0.16, 0.17, 0.16, [0.96, 0.69, 0.33], 8, 6);
    for (let i = 0; i < 4; i++) {
      const angle = rotation + i * Math.PI / 2;
      addBox(vertices, colors,
        enemy.x + Math.cos(angle) * 0.62,
        centerY + Math.sin(time * 0.006 + i) * 0.08,
        enemy.z + Math.sin(angle) * 0.62,
        0.2, 0.2, 0.2, [0.33, 0.72, 0.82], angle);
    }
  }
}

function addPortal(vertices, colors, x, y, z, time) {
  const segments = 36;
  const tubeSegments = 7;
  const pulse = 1 + Math.sin(time * 0.003) * 0.035;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < tubeSegments; j++) {
      const ringPoint = (angle, tube) => {
        const radius = 0.72 * pulse + Math.cos(tube) * 0.1;
        return [
          x + Math.sin(tube) * 0.1,
          y + Math.cos(angle) * radius,
          z + Math.sin(angle) * radius * 0.67
        ];
      };
      const a = i * Math.PI * 2 / segments;
      const b = (i + 1) * Math.PI * 2 / segments;
      const c = j * Math.PI * 2 / tubeSegments;
      const d = (j + 1) * Math.PI * 2 / tubeSegments;
      const p1 = ringPoint(a, c), p2 = ringPoint(b, c), p3 = ringPoint(b, d), p4 = ringPoint(a, d);
      const glow = [1, 0.81 + Math.sin(a) * 0.08, 0.39];
      addTriangle(vertices, colors, p1, p2, p3, glow);
      addTriangle(vertices, colors, p1, p3, p4, glow);
    }
  }
}

function buildScene(time) {
  const vertices = [];
  const colors = [];

  addBox(vertices, colors, 0, -2.5, 0, 100, 0.4, 100, [0.12, 0.35, 0.44]);
  addBox(vertices, colors, 5, WATER_LEVEL - 0.04, 0, 40, 0.08, 24, [0.13, 0.48, 0.61]);
  for (let i = 0; i < 5; i++) {
    const rippleX = -11 + i * 7.5 + Math.sin(time * 0.0007 + i) * 0.8;
    const rippleZ = -7 + (i % 3) * 6;
    addBox(vertices, colors, rippleX, WATER_LEVEL + 0.006, rippleZ,
      2.8 + (i % 2) * 1.2, 0.012, 0.08, [0.43, 0.76, 0.8]);
  }
  platforms.forEach((platform, index) => {
    const thickness = 0.75;
    addBox(vertices, colors, platform.x, platform.top - thickness / 2, platform.z,
      platform.width, thickness, platform.depth, index % 2 ? [0.39, 0.34, 0.31] : [0.43, 0.36, 0.31]);
    addBox(vertices, colors, platform.x, platform.top - 0.055, platform.z,
      platform.width + 0.06, 0.11, platform.depth + 0.06, [0.43, 0.62, 0.37]);
    addBox(vertices, colors, platform.x, platform.top + 0.012, platform.z,
      platform.width, 0.025, platform.depth, [0.68, 0.72, 0.43]);
  });

  addSphere(vertices, colors, -7, 2.5, -8, 3.2, 4.5, 2.8, [0.37, 0.58, 0.57], 9, 6);
  addSphere(vertices, colors, 2, 2.8, -11, 4.1, 4.7, 3.1, [0.32, 0.53, 0.54], 9, 6);
  addSphere(vertices, colors, 19, 3.2, -10, 4.5, 5.1, 3.6, [0.4, 0.59, 0.53], 9, 6);
  addSphere(vertices, colors, 26, 2.4, -7, 3.8, 4.1, 3.2, [0.34, 0.55, 0.55], 9, 6);

  for (let i = 0; i < 10; i++) {
    const x = -6 + i * 3.1;
    const z = -5.8 - (i % 3) * 1.2;
    const bob = Math.sin(time * 0.001 + i) * 0.08;
    addSphere(vertices, colors, x, 4.2 + bob, z, 0.9 + (i % 2) * 0.4, 0.23, 0.48, [0.94, 0.94, 0.84], 8, 5);
  }

  enemies.forEach(enemy => addEnemy(vertices, colors, enemy, time));
  sparks.forEach(spark => addGem(vertices, colors, spark, time));
  if (sparks.every(spark => spark.taken)) addPortal(vertices, colors, 19.25, 1.38, 0, time);

  const swimming = player.y < WATER_LEVEL + 0.55;
  const walking = Math.min(1, length2(player.vx, player.vz) / 5.5);
  const legSwing = Math.sin(time * 0.015) * walking * 0.24;
  const bob = swimming
    ? Math.sin(time * 0.006) * 0.06
    : player.grounded ? Math.abs(Math.sin(time * 0.015)) * walking * 0.08 : 0;
  const roll = player.rollTimer > 0 || player.diveTimer > 0 || player.trickTimer > 0 || player.groundPounding;
  const crouching = keys.has("c") && player.grounded && !roll;
  if (roll) {
    addSphere(vertices, colors, player.x, player.y + 0.42, player.z, 0.48, 0.42, 0.48, [0.88, 0.38, 0.25], 12, 8);
    addSphere(vertices, colors, player.x, player.y + 0.58, player.z + 0.15, 0.28, 0.26, 0.28, [0.96, 0.76, 0.57], 10, 7);
  } else if (crouching) {
    addBox(vertices, colors, player.x, player.y + 0.56 + bob, player.z, 0.7, 0.5, 0.54, [0.86, 0.34, 0.24], player.facing);
    addSphere(vertices, colors, player.x, player.y + 1.02 + bob, player.z, 0.39, 0.34, 0.39, [0.94, 0.72, 0.54], 12, 8);
    addSphere(vertices, colors, player.x, player.y + 1.3 + bob, player.z - 0.02, 0.4, 0.18, 0.4, [0.96, 0.66, 0.28], 12, 6);
    addSphere(vertices, colors, player.x - 0.2, player.y + 0.18, player.z, 0.2, 0.2, 0.2, [0.27, 0.3, 0.4], 8, 6);
    addSphere(vertices, colors, player.x + 0.2, player.y + 0.18, player.z, 0.2, 0.2, 0.2, [0.27, 0.3, 0.4], 8, 6);
  } else {
    addBox(vertices, colors, player.x, player.y + 0.86 + bob, player.z, 0.64, 0.76, 0.44, [0.86, 0.34, 0.24], player.facing);
    addSphere(vertices, colors, player.x, player.y + 1.55 + bob, player.z, 0.42, 0.43, 0.4, [0.94, 0.72, 0.54], 12, 8);
    addSphere(vertices, colors, player.x, player.y + 1.89 + bob, player.z - 0.02, 0.43, 0.21, 0.43, [0.96, 0.66, 0.28], 12, 6);
    addBox(vertices, colors, player.x, player.y + 1.28 + bob, player.z + 0.04, 0.72, 0.16, 0.5, [0.96, 0.79, 0.39], player.facing);
    addSphere(vertices, colors, player.x - 0.19, player.y + 0.2 + legSwing, player.z, 0.18, 0.25, 0.19, [0.27, 0.3, 0.4], 8, 6);
    addSphere(vertices, colors, player.x + 0.19, player.y + 0.2 - legSwing, player.z, 0.18, 0.25, 0.19, [0.27, 0.3, 0.4], 8, 6);
    addSphere(vertices, colors, player.x - 0.4, player.y + 0.86 + bob, player.z, 0.16, 0.37, 0.16, [0.94, 0.72, 0.54], 8, 6);
    addSphere(vertices, colors, player.x + 0.4, player.y + 0.86 + bob, player.z, 0.16, 0.37, 0.16, [0.94, 0.72, 0.54], 8, 6);
  }

  const capBob = cap.state === "hover" ? Math.sin(time * 0.008) * 0.08 : 0;
  addCap(vertices, colors, cap.x, cap.y + capBob, cap.z, cap.facing, time);

  return { vertices, colors };
}

function render(time) {
  resize();
  const target = [
    camera.target[0],
    camera.target[1],
    camera.target[2]
  ];
  const horizontalDistance = Math.cos(camera.pitch) * camera.distance;
  const eye = [
    target[0] + Math.sin(camera.yaw) * horizontalDistance,
    target[1] + Math.sin(camera.pitch) * camera.distance,
    target[2] + Math.cos(camera.yaw) * horizontalDistance
  ];
  const projection = perspective(Math.PI / 3.1, canvas.width / canvas.height, 0.1, 150);
  const viewProjection = multiplyMatrices(projection, lookAt(eye, target));
  const scene = buildScene(time);
  const interleaved = new Float32Array(scene.vertices.length + scene.colors.length);
  for (let vertex = 0; vertex < scene.vertices.length / 3; vertex++) {
    const vertexOffset = vertex * 6;
    const sourceOffset = vertex * 3;
    interleaved[vertexOffset] = scene.vertices[sourceOffset];
    interleaved[vertexOffset + 1] = scene.vertices[sourceOffset + 1];
    interleaved[vertexOffset + 2] = scene.vertices[sourceOffset + 2];
    interleaved[vertexOffset + 3] = scene.colors[sourceOffset];
    interleaved[vertexOffset + 4] = scene.colors[sourceOffset + 1];
    interleaved[vertexOffset + 5] = scene.colors[sourceOffset + 2];
  }

  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0.47, 0.74, 0.83, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(positionAttribute);
  gl.enableVertexAttribArray(colorAttribute);
  gl.vertexAttribPointer(positionAttribute, 3, gl.FLOAT, false, 24, 0);
  gl.vertexAttribPointer(colorAttribute, 3, gl.FLOAT, false, 24, 12);
  gl.uniformMatrix4fv(viewProjectionUniform, false, viewProjection);
  gl.drawArrays(gl.TRIANGLES, 0, scene.vertices.length / 3);
}

function frame(time) {
  const dt = Math.min(0.04, Math.max(0, (time - lastFrame) / 1000));
  lastFrame = time;
  elapsed += dt;
  if (!won) updatePlayer(dt, time);
  const desiredTarget = [player.x, player.y + 1.05, player.z];
  const follow = Math.min(1, dt * 5);
  camera.target = camera.target.map((value, index) => value + (desiredTarget[index] - value) * follow);
  render(time);
  if (performance.now() - lastToast > 3600) toast.classList.add("fade");
  requestAnimationFrame(frame);
}

window.addEventListener("keydown", event => {
  const key = event.key.toLowerCase();
  if ([" ", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key)) event.preventDefault();
  if (!keys.has(key)) pressed.add(key);
  keys.add(key);
});

window.addEventListener("keyup", event => {
  const key = event.key.toLowerCase();
  keys.delete(key);
});

window.addEventListener("blur", () => {
  keys.clear();
  pressed.clear();
  cameraDragging = false;
});

canvas.addEventListener("pointerdown", event => {
  cameraDragging = true;
  lastPointer = [event.clientX, event.clientY];
  canvas.setPointerCapture(event.pointerId);
  canvas.focus();
});

canvas.addEventListener("pointermove", event => {
  if (!cameraDragging || !lastPointer) return;
  const dx = event.clientX - lastPointer[0];
  const dy = event.clientY - lastPointer[1];
  camera.yaw -= dx * 0.006;
  camera.pitch = Math.max(0.12, Math.min(1.05, camera.pitch + dy * 0.005));
  lastPointer = [event.clientX, event.clientY];
});

canvas.addEventListener("pointerup", () => {
  cameraDragging = false;
  lastPointer = null;
});

canvas.addEventListener("pointercancel", () => {
  cameraDragging = false;
  lastPointer = null;
});

canvas.addEventListener("wheel", event => {
  event.preventDefault();
  camera.distance = Math.max(5, Math.min(16, camera.distance + event.deltaY * 0.008));
}, { passive: false });

document.querySelector("#restart").addEventListener("click", reset);
window.addEventListener("resize", resize);

reset();
requestAnimationFrame(frame);
