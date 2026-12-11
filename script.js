import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/vision_bundle.mjs";

const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

const CHORD_COLOR = "#0059cf";

/* ---------- sound ---------- */
let audioReady = false, samplesLoaded = false;
const guitar = SampleLibrary.load({
  instruments: "guitar-acoustic",
  baseUrl: "https://nbrosowsky.github.io/tonejs-instruments/samples/",
  onload: () => { samplesLoaded = true; }
});
guitar.toDestination();
guitar.release = 0.3;

async function unlockAudio() { await Tone.start(); audioReady = true; }
document.addEventListener("pointerdown", unlockAudio);
document.addEventListener("keydown", unlockAudio);

function strum(notes, down = true, velocity = 0.8) {
  if (!audioReady || !samplesLoaded) return;
  guitar.releaseAll();
  const order = down ? notes : [...notes].reverse();
  order.forEach((n, i) => guitar.triggerAttack(n, Tone.now() + i * 0.02, velocity));
}

/* ---------- chord engine ---------- */
const ROOTS = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
const TYPES = {
  "major": { suffix: "",     iv: [0, 4, 7] },
  "minor": { suffix: "m",    iv: [0, 3, 7] },
  "7":     { suffix: "7",    iv: [0, 4, 7, 10] },
  "maj7":  { suffix: "maj7", iv: [0, 4, 7, 11] },
  "m7":    { suffix: "m7",   iv: [0, 3, 7, 10] },
  "sus2":  { suffix: "sus2", iv: [0, 2, 7] },
  "sus4":  { suffix: "sus4", iv: [0, 5, 7] },
  "dim":   { suffix: "dim",  iv: [0, 3, 6] },
  "aug":   { suffix: "aug",  iv: [0, 4, 8] }
};

function buildChord(rootIndex, typeKey) {
  const t = TYPES[typeKey];
  const base = 40 + ((rootIndex - 4 + 12) % 12);
  const notes = [];
  for (let i = 0; i < 6; i++) {
    const midi = base + t.iv[i % t.iv.length] + 12 * Math.floor(i / t.iv.length);
    notes.push(Tone.Frequency(midi, "midi").toNote());
  }
  return { name: ROOTS[rootIndex] + t.suffix, notes };
}

/* used only until you teach your first gesture */
const defaultChords = {
  1: { name: "G",  notes: ["G2","B2","D3","G3","B3","G4"] },
  2: { name: "C",  notes: ["C3","E3","G3","C4","E4","G4"] },
  3: { name: "D",  notes: ["D3","A3","D4","F#4","A4","D5"] },
  4: { name: "Em", notes: ["E2","B2","E3","G3","B3","E4"] }
};

/* ---------- taught gestures ---------- */
let taught = {};
try { taught = JSON.parse(localStorage.getItem("gc_gestures") || "{}"); } catch (e) { taught = {}; }
function saveTaught() { try { localStorage.setItem("gc_gestures", JSON.stringify(taught)); } catch (e) {} }

const THRESH = 0.35;
function poseVector(hand) {
  const w = hand[0], m = hand[9];
  const size = Math.hypot(m.x - w.x, m.y - w.y) || 1;
  return hand.map(p => [(p.x - w.x) / size, (p.y - w.y) / size]);
}
function poseDist(a, b) {
  let s = 0;
  for (let i = 0; i < 21; i++) s += Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]);
  return s / 21;
}
function matchPose(vec) {
  let best = null, bestD = Infinity;
  for (const name in taught) {
    for (const s of taught[name].samples) {
      const d = poseDist(vec, s);
      if (d < bestD) { bestD = d; best = name; }
    }
  }
  return { name: best, dist: bestD };
}

/* ---------- panel ---------- */
const rootSel = document.getElementById("root");
const typeSel = document.getElementById("type");
const listEl = document.getElementById("list");
ROOTS.forEach((r, i) => rootSel.add(new Option(r, i)));
Object.keys(TYPES).forEach(t => typeSel.add(new Option(t, t)));

function renderList() {
  const names = Object.keys(taught);
  if (names.length === 0) {
    listEl.innerHTML = "<small>No gestures yet. Using fingers 1 to 4 for G, C, D, Em.</small>";
    return;
  }
  listEl.innerHTML = names.map(n => `<div><span>${n}</span><button data-name="${n}">x</button></div>`).join("");
}
listEl.onclick = (e) => {
  const n = e.target.dataset.name;
  if (!n) return;
  delete taught[n];
  if (currentChord && currentChord.name === n) currentChord = null;
  saveTaught(); renderList();
};
document.getElementById("clear").onclick = () => { taught = {}; currentChord = null; saveTaught(); renderList(); };
renderList();

let recState = null, toast = { text: "", until: 0 };
document.getElementById("rec").onclick = () => {
  const root = Number(rootSel.value), type = typeSel.value;
  const name = buildChord(root, type).name;
  const now = performance.now();
  recState = { name, root, type, samples: [], phase: "countdown", until: now + 3000, deadline: now + 12000 };
};

/* ---------- state ---------- */
let currentChord = null, lastStrum = 0, lastDir = 0;
let smoothY = null, prevT = 0, armed = true, lastVideoTime = -1;
let candidate = null, candCount = 0;
const VEL_ON = 0.9, VEL_OFF = 0.35;

function countFingers(hand) {
  const tips = [8, 12, 16, 20], pips = [6, 10, 14, 18];
  return tips.filter((t, i) => hand[t].y < hand[pips[i]].y).length;
}

function bigText(t) {
  ctx.save();
  ctx.font = "bold 48px sans-serif";
  ctx.textAlign = "center";
  ctx.fillStyle = "yellow";
  ctx.fillText(t, canvas.width / 2, canvas.height / 2);
  ctx.restore();
}

function handleChordHand(hand, now) {
  if (recState) {
    if (now > recState.deadline) {
      recState = null; toast = { text: "No hand seen, recording cancelled", until: now + 2500 };
      return;
    }
    if (recState.phase === "countdown") {
      const left = Math.ceil((recState.until - now) / 1000);
      if (left <= 0) recState.phase = "capture";
      else bigText(`Show ${recState.name} with your left hand: ${left}`);
    }
    if (recState.phase === "capture") {
      if (hand) recState.samples.push(poseVector(hand));
      bigText(`Recording ${recState.name}: ${recState.samples.length}/30`);
      if (recState.samples.length >= 30) {
        taught[recState.name] = { root: recState.root, type: recState.type, samples: recState.samples };
        saveTaught(); renderList();
        toast = { text: `Saved ${recState.name}`, until: now + 2000 };
        recState = null;
      }
    }
    return;
  }
  if (!hand) { candidate = null; candCount = 0; return; }

  if (Object.keys(taught).length === 0) {
    const c = defaultChords[countFingers(hand)];
    if (c) currentChord = c;
    return;
  }
  const m = matchPose(poseVector(hand));
  if (m.dist < THRESH) {
    if (m.name === candidate) candCount++; else { candidate = m.name; candCount = 1; }
    if (candCount >= 4 && (!currentChord || currentChord.name !== m.name)) {
      const t = taught[m.name];
      currentChord = buildChord(t.root, t.type);
    }
  } else { candidate = null; candCount = 0; }
}

/* ---------- main ---------- */
async function start() {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
  video.srcObject = stream;
  await video.play();
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;

  const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm");
  const modelPath = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
  let handLandmarker;
  try {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: modelPath, delegate: "GPU" },
      runningMode: "VIDEO", numHands: 2
    });
  } catch (e) {
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: modelPath, delegate: "CPU" },
      runningMode: "VIDEO", numHands: 2
    });
  }

  function loop() {
    if (video.currentTime === lastVideoTime) { requestAnimationFrame(loop); return; }
    lastVideoTime = video.currentTime;

    const result = handLandmarker.detectForVideo(video, performance.now());
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const now = performance.now();
    let sawStrumHand = false, chordHand = null;

    for (const hand of result.landmarks) {
      for (const p of hand) {
        ctx.beginPath();
        ctx.arc((1 - p.x) * canvas.width, p.y * canvas.height, 5, 0, 2 * Math.PI);
        ctx.fillStyle = "lime";
        ctx.fill();
      }
      const screenX = 1 - hand[0].x;
      if (screenX < 0.5) {
        chordHand = hand;
      } else {
        sawStrumHand = true;
        const palmY = (hand[0].y + hand[5].y + hand[9].y + hand[13].y + hand[17].y) / 5;
        if (smoothY === null) { smoothY = palmY; prevT = now; }
        else {
          const dt = Math.max(1, now - prevT);
          const next = smoothY * 0.4 + palmY * 0.6;
          const vel = (next - smoothY) / dt * 1000;
          smoothY = next; prevT = now;

          if (Math.abs(vel) < VEL_OFF) armed = true;
          if (armed && Math.abs(vel) > VEL_ON && currentChord) {
            const dir = vel > 0 ? 1 : -1;
            const minGap = dir === lastDir ? 140 : 70;
            if (now - lastStrum > minGap) {
              strum(currentChord.notes, dir === 1, Math.min(1, Math.max(0.4, Math.abs(vel) / 2.5)));
              lastStrum = now; lastDir = dir; armed = false;
            }
          }
        }
      }
    }
    if (!sawStrumHand) { smoothY = null; armed = true; }

    handleChordHand(chordHand, now);

    ctx.font = "bold 48px sans-serif";
    ctx.fillStyle = CHORD_COLOR;
    if (currentChord) ctx.fillText(currentChord.name, 20, 60);

    ctx.font = "26px sans-serif";
    ctx.fillStyle = "white";
    if (!audioReady) ctx.fillText("Click anywhere once to enable sound", 20, 110);
    else if (!samplesLoaded) ctx.fillText("Loading guitar sounds...", 20, 110);
    if (now < toast.until) { ctx.fillStyle = "yellow"; ctx.fillText(toast.text, 20, 160); }

    requestAnimationFrame(loop);
  }
  loop();
}

start();