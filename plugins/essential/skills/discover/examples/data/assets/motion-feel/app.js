const cheap = document.getElementById("cheap");
const tuned = document.getElementById("tuned");
const ms = document.getElementById("ms");
const msOut = document.getElementById("msOut");
const reading = document.getElementById("reading");
const tunedLabel = document.getElementById("tunedLabel");
const controls = document.getElementById("controls");
const outcome = document.getElementById("outcome");

// the control points CSS gives each keyword, as cubic-bezier(x1, y1, x2, y2)
const CURVES = {
  linear: [0, 0, 1, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

// the moment the readout reports: below about 100ms motion stops being seen
const GLANCE_MS = 100;

function bezier(a, b, s) {
  return 3 * a * (1 - s) ** 2 * s + 3 * b * (1 - s) * s ** 2 + s ** 3;
}

// share of the distance covered once `x` of the duration has passed
function progress(name, x) {
  const [x1, y1, x2, y2] = CURVES[name];
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (bezier(x1, x2, mid) < x) lo = mid;
    else hi = mid;
  }
  return bezier(y1, y2, (lo + hi) / 2);
}

function percentAt(name, duration) {
  return Math.round(progress(name, Math.min(1, GLANCE_MS / duration)) * 100);
}

function curve() {
  return controls.querySelector('input[name="curve"]:checked').value;
}

function apply() {
  const duration = `${ms.value}ms`;
  tuned.style.transition = `transform ${duration} ${curve()}, opacity ${duration} ${curve()}`;
  msOut.textContent = duration;
  tunedLabel.textContent = `${curve()} · ${duration}`;
  reading.textContent = `linear · 500ms against ${curve()} · ${duration}`;
  outcome.replaceChildren(
    `After ${GLANCE_MS}ms, what you shipped is ${percentAt("linear", 500)}% of the way there; what you asked for is `,
    Object.assign(document.createElement("strong"), {
      textContent: `${percentAt(curve(), Number(ms.value))}%`,
    }),
    ".",
  );
}

function play() {
  cheap.classList.remove("in");
  tuned.classList.remove("in");
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      cheap.classList.add("in");
      tuned.classList.add("in");
    });
  });
}

controls.addEventListener("input", apply);
document.getElementById("play").addEventListener("click", play);

apply();
play();
