import { FilesetResolver, HandLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/vision_bundle.mjs";

const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");

let audioReady = false, samplesLoaded = false;

const guitar = SampleLibrary.load({
  instruments: "guitar-acoustic",
  baseUrl: "https://nbrosowsky.github.io/tonejs-instruments/samples/",
  onload: () => { samplesLoaded = true; }
});
guitar.toDestination();

async function unlockAudio() {
  await Tone.start();
  audioReady = true;
}
document.addEventListener("pointerdown", unlockAudio);
document.addEventListener("keydown", unlockAudio);

function strum(notes, down = true) {
  if (!audioReady || !samplesLoaded) return;
  guitar.releaseAll();
  guitar.release = 0.3;
  const order = down ? notes : [...notes].reverse();
  order.forEach((n, i) => guitar.triggerAttack(n, Tone.now() + i * 0.025));
}

const chords = {
  1: { name: "G",  notes: ["G2","B2","D3","G3","B3","G4"] },
  2: { name: "C",  notes: ["C3","E3","G3","C4","E4","G4"] },
  3: { name: "D",  notes: ["D3","A3","D4","F#4","A4","D5"] },
  4: { name: "Em", notes: ["E2","B2","E3","G3","B3","E4"] }
};
let currentChord = null, prevY = null, lastStrum = 0;

function countFingers(hand) {
  const tips = [8, 12, 16, 20], pips = [6, 10, 14, 18];
  return tips.filter((t, i) => hand[t].y < hand[pips[i]].y).length;
}

async function start() {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
  video.srcObject = stream;
  await video.play();
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;

  const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm");
  const handLandmarker = await HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      delegate: "GPU"
    },
    runningMode: "VIDEO",
    numHands: 2
  });

  function loop() {
    const result = handLandmarker.detectForVideo(video, performance.now());
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let sawStrumHand = false;

    for (const hand of result.landmarks) {
      for (const p of hand) {
        ctx.beginPath();
        ctx.arc((1 - p.x) * canvas.width, p.y * canvas.height, 5, 0, 2 * Math.PI);
        ctx.fillStyle = "lime";
        ctx.fill();
      }
      const screenX = 1 - hand[0].x;
      if (screenX < 0.5) {
        const c = chords[countFingers(hand)];
        if (c) currentChord = c;
      } else {
        sawStrumHand = true;
        const now = performance.now();
        if (prevY !== null && currentChord && now - lastStrum > 150) {
          const dy = hand[0].y - prevY;
          if (dy > 0.025) { strum(currentChord.notes, true); lastStrum = now; }
          else if (dy < -0.025) { strum(currentChord.notes, false); lastStrum = now; }
        }
        prevY = hand[0].y;
      }
    }
    if (!sawStrumHand) prevY = null;

    ctx.font = "36px sans-serif";
    ctx.fillStyle = "white";
    if (currentChord) ctx.fillText(currentChord.name, 20, 50);
    if (!audioReady) ctx.fillText("Click anywhere once to enable sound", 20, 100);
    else if (!samplesLoaded) ctx.fillText("Loading guitar sounds...", 20, 100);

    requestAnimationFrame(loop);
  }
  loop();
}

start();