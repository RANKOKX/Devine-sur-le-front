(() => {
  "use strict";

  const ROUND_SECONDS = 60;
  const TILT_THRESHOLD = 22;
  const RETURN_THRESHOLD = 10;
  const DEBOUNCE_MS = 260;
  const NEUTRAL_SAMPLES = 12;

  const $ = (id) => document.getElementById(id);
  const screens = { home: $("home-screen"), game: $("game-screen"), end: $("end-screen") };
  const select = $("catalogue-select");
  const startButton = $("start-button");
  const timerEl = $("timer");
  const scoreEl = $("score");
  const wordEl = $("word");
  const wordCard = $("word-card");
  const countdownOverlay = $("countdown-overlay");
  const countdownNumber = $("countdown-number");
  const fallbackControls = $("fallback-controls");
  const sensorStatus = $("sensor-status");
  const landscapeWarning = $("landscape-warning");
  const feedbackFlash = $("feedback-flash");

  let phase = "home";
  let words = [];
  let wordIndex = 0;
  let score = 0;
  let found = [];
  let passed = [];
  let timerInterval = null;
  let countdownInterval = null;
  let startedAt = 0;
  let remaining = ROUND_SECONDS;
  let sensorActive = false;
  let sensorSeen = false;
  let orientationHandler = null;
  let neutral = null;
  let neutralSamples = [];
  let armed = false;
  let lastActionAt = 0;
  let wakeLock = null;
  let audioContext = null;
  let lastScreenAngle = 0;
  let smoothedPitch = null;
  let lastStatusAt = 0;

  function showScreen(name) {
    Object.entries(screens).forEach(([key, element]) => element.classList.toggle("hidden", key !== name));
  }

  function shuffle(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function populateCatalogues() {
    const catalogues = window.CATALOGUES || {};
    Object.entries(catalogues).forEach(([key, catalogue]) => {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = catalogue.label;
      select.appendChild(option);
    });
  }

  function getScreenAngle() {
    if (screen.orientation && Number.isFinite(screen.orientation.angle)) return screen.orientation.angle;
    if (Number.isFinite(window.orientation)) return (window.orientation + 360) % 360;
    return 0;
  }

  function isLandscape() {
    return window.innerWidth > window.innerHeight;
  }

  function updateLandscapeWarning() {
    landscapeWarning.classList.toggle("hidden", isLandscape() || phase !== "playing");
  }

  function currentPitch(event) {
    // Inclinaison avant/arrière déduite de la composante de gravité
    // perpendiculaire à l'écran : fiable en paysage sur le front, là où
    // gamma sature à ±90°. Positif = haut du téléphone penché vers l'avant
    // (vers le bas, « trouvé »), négatif = penché vers l'arrière (« passé »).
    const beta = (Number(event.beta) || 0) * Math.PI / 180;
    const gamma = (Number(event.gamma) || 0) * Math.PI / 180;
    const facing = Math.max(-1, Math.min(1, Math.cos(beta) * Math.cos(gamma)));
    return Math.asin(facing) * 180 / Math.PI;
  }

  function requestFullscreen() {
    const target = document.documentElement;
    if (target.requestFullscreen) target.requestFullscreen().catch(() => {});
    if (screen.orientation && screen.orientation.lock) {
      screen.orientation.lock("landscape").catch(() => {});
    }
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator)) return;
    try { wakeLock = await navigator.wakeLock.request("screen"); }
    catch (_) { wakeLock = null; }
  }

  async function releaseWakeLock() {
    if (wakeLock) {
      try { await wakeLock.release(); } catch (_) {}
      wakeLock = null;
    }
  }

  async function enableMotion() {
    sensorSeen = false;
    sensorActive = false;
    const OrientationEvent = window.DeviceOrientationEvent;
    if (!OrientationEvent) return false;
    try {
      if (typeof OrientationEvent.requestPermission === "function") {
        const permission = await OrientationEvent.requestPermission();
        if (permission !== "granted") return false;
      }
    } catch (_) { return false; }

    orientationHandler = handleOrientation;
    window.addEventListener("deviceorientation", orientationHandler, true);
    // Give the browser a short moment to deliver the first sensor event.
    await new Promise(resolve => setTimeout(resolve, 900));
    sensorActive = sensorSeen;
    if (!sensorActive) {
      window.removeEventListener("deviceorientation", orientationHandler, true);
      orientationHandler = null;
    }
    return sensorActive;
  }


  function finishCalibration() {
    const mean = neutralSamples.length
      ? neutralSamples.reduce((sum, value) => sum + value, 0) / neutralSamples.length
      : 0;
    // Un neutre aberrant (téléphone encore en mouvement) ne doit jamais
    // rendre un sens impossible : on le borne près de la verticale.
    neutral = Math.max(-12, Math.min(12, mean));
    phase = "playing";
    armed = true;
    startedAt = Date.now();
    sensorStatus.textContent = "Capteur actif · bas = trouvé · haut = passé";
  }

  function handleOrientation(event) {
    if (typeof event.beta !== "number" || typeof event.gamma !== "number") return;
    // Mark the sensor as available even during the permission/probe window.
    // Motion samples are only used for calibration once the round actually begins.
    sensorSeen = true;
    if (phase !== "calibrating" && phase !== "playing") return;
    const rawPitch = currentPitch(event);
    smoothedPitch = smoothedPitch === null ? rawPitch : smoothedPitch + (rawPitch - smoothedPitch) * 0.4;
    const pitch = smoothedPitch;

    if (phase === "calibrating") {
      // On ne garde que les lectures stables : si le téléphone bouge encore,
      // on repart de zéro plutôt que de calibrer sur un geste.
      if (neutralSamples.length && Math.abs(pitch - neutralSamples[neutralSamples.length - 1]) > 6) {
        neutralSamples = [];
      }
      neutralSamples.push(pitch);
      if (neutralSamples.length >= NEUTRAL_SAMPLES) finishCalibration();
      return;
    }

    if (phase !== "playing" || neutral === null) return;
    const delta = normalizeAngle(pitch - neutral);
    const nowStatus = Date.now();
    if (nowStatus - lastStatusAt > 150) {
      lastStatusAt = nowStatus;
      sensorStatus.textContent = `Inclinaison : ${Math.round(delta)}° · bas = trouvé · haut = passé`;
    }
    if (!armed) {
      // Réarmement au retour près du neutre, ou après 1 s si le téléphone
      // n'est plus au-delà du seuil (évite de rester bloqué entre deux mots).
      if (Math.abs(delta) <= RETURN_THRESHOLD ||
          (Date.now() - lastActionAt > 1000 && Math.abs(delta) < TILT_THRESHOLD)) {
        armed = true;
      }
      return;
    }
    const now = Date.now();
    if (now - lastActionAt < DEBOUNCE_MS) return;
    if (delta >= TILT_THRESHOLD) {
      lastActionAt = now;
      armed = false;
      handleAnswer(true);
    } else if (delta <= -TILT_THRESHOLD) {
      lastActionAt = now;
      armed = false;
      handleAnswer(false);
    }
  }

  function normalizeAngle(value) {
    let angle = value;
    while (angle > 180) angle -= 360;
    while (angle < -180) angle += 360;
    return angle;
  }

  function playTone(type) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioContext) audioContext = new AudioCtx();
      if (audioContext.state === "suspended") audioContext.resume();
      const now = audioContext.currentTime;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      const settings = type === "good"
        ? { frequency: 740, end: 1040, duration: .16, wave: "sine" }
        : type === "pass"
          ? { frequency: 310, end: 230, duration: .14, wave: "triangle" }
          : { frequency: 520, end: 180, duration: .5, wave: "sawtooth" };
      oscillator.type = settings.wave;
      oscillator.frequency.setValueAtTime(settings.frequency, now);
      oscillator.frequency.exponentialRampToValueAtTime(settings.end, now + settings.duration);
      gain.gain.setValueAtTime(.0001, now);
      gain.gain.exponentialRampToValueAtTime(.16, now + .018);
      gain.gain.exponentialRampToValueAtTime(.0001, now + settings.duration);
      oscillator.start(now);
      oscillator.stop(now + settings.duration + .02);
    } catch (_) { /* Audio is optional. */ }
  }

  function vibrate(pattern) {
    if (navigator.vibrate) {
      try { navigator.vibrate(pattern); } catch (_) {}
    }
  }

  function showFeedback(kind) {
    wordCard.classList.remove("good", "pass");
    wordCard.classList.add(kind);
    feedbackFlash.className = "feedback-flash " + kind;
    window.setTimeout(() => {
      wordCard.classList.remove("good", "pass");
      feedbackFlash.className = "feedback-flash hidden";
    }, 300);
  }

  function setWord() {
    wordEl.textContent = words[wordIndex] || "Terminé !";
    $("round-label").textContent = `MOT ${wordIndex + 1} / ${words.length}`;
  }

  function handleAnswer(isFound) {
    if (phase !== "playing") return;
    const currentWord = words[wordIndex];
    if (!currentWord) return;
    if (isFound) {
      score += 1;
      found.push(currentWord);
      playTone("good");
      vibrate(35);
      showFeedback("good");
      $("live-region").textContent = `${currentWord}, trouvé.`;
    } else {
      passed.push(currentWord);
      playTone("pass");
      vibrate([18, 35, 18]);
      showFeedback("pass");
      $("live-region").textContent = `${currentWord}, passé.`;
    }
    scoreEl.textContent = String(score);
    wordIndex += 1;
    if (wordIndex >= words.length) {
      // Refill only after every word has been shown, preventing duplicates within a cycle.
      words = shuffle(window.CATALOGUES[select.value].words);
      wordIndex = 0;
    }
    setWord();
  }

  function startCountdown() {
    let count = 3;
    countdownOverlay.classList.remove("hidden");
    countdownNumber.textContent = String(count);
    countdownInterval = window.setInterval(() => {
      count -= 1;
      if (count > 0) {
        countdownNumber.textContent = String(count);
        countdownNumber.style.animation = "none";
        void countdownNumber.offsetWidth;
        countdownNumber.style.animation = "";
      } else {
        window.clearInterval(countdownInterval);
        countdownInterval = null;
        countdownOverlay.classList.add("hidden");
        beginRound();
      }
    }, 1000);
  }

  function beginRound() {
    phase = "calibrating";
    neutral = null;
    neutralSamples = [];
    smoothedPitch = null;
    armed = false;
    lastActionAt = 0;
    if (sensorActive) {
      sensorStatus.textContent = "Garde le téléphone immobile pour calibrer…";
      // If sensor stream has already started, calibration completes after several readings.
      window.setTimeout(() => {
        if (phase === "calibrating") finishCalibration();
      }, 2500);
    } else {
      phase = "playing";
      startedAt = Date.now();
      fallbackControls.classList.remove("hidden");
      sensorStatus.textContent = "Mode ordinateur · utilise les boutons ou les flèches du clavier.";
    }
    remaining = ROUND_SECONDS;
    timerEl.textContent = String(remaining);
    timerInterval = window.setInterval(updateTimer, 100);
    updateLandscapeWarning();
  }

  function currentFallbackNeutral() {
    return 0;
  }

  function updateTimer() {
    if (phase === "calibrating") return;
    const elapsed = (Date.now() - startedAt) / 1000;
    remaining = Math.max(0, ROUND_SECONDS - elapsed);
    timerEl.textContent = String(Math.ceil(remaining));
    if (remaining <= 0) finishRound();
  }

  function finishRound() {
    if (phase === "ended" || phase === "home") return;
    phase = "ended";
    if (timerInterval) window.clearInterval(timerInterval);
    timerInterval = null;
    if (countdownInterval) window.clearInterval(countdownInterval);
    countdownInterval = null;
    countdownOverlay.classList.add("hidden");
    playTone("end");
    vibrate([80, 60, 120]);
    if (orientationHandler) {
      window.removeEventListener("deviceorientation", orientationHandler, true);
      orientationHandler = null;
    }
    sensorActive = false;
    fallbackControls.classList.add("hidden");
    releaseWakeLock();
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
    renderResults();
    showScreen("end");
  }

  function renderResults() {
    $("final-score").textContent = String(score);
    $("found-count").textContent = String(found.length);
    $("passed-count").textContent = String(passed.length);
    renderList($("found-list"), found);
    renderList($("passed-list"), passed);
  }

  function renderList(listElement, items) {
    listElement.replaceChildren();
    if (!items.length) {
      const li = document.createElement("li");
      li.textContent = "Aucun mot";
      listElement.appendChild(li);
      return;
    }
    items.forEach(item => {
      const li = document.createElement("li");
      li.textContent = item;
      listElement.appendChild(li);
    });
  }

  async function startGame() {
    const catalogue = window.CATALOGUES && window.CATALOGUES[select.value];
    if (!catalogue || !Array.isArray(catalogue.words) || catalogue.words.length < 2) {
      sensorStatus.textContent = "Catalogue indisponible.";
      return;
    }
    score = 0;
    wordIndex = 0;
    found = [];
    passed = [];
    words = shuffle(catalogue.words);
    scoreEl.textContent = "0";
    setWord();
    showScreen("game");
    requestFullscreen();
    requestWakeLock();
    fallbackControls.classList.add("hidden");
    sensorStatus.textContent = "Activation du capteur…";
    const hasSensor = await enableMotion();
    sensorActive = hasSensor;
    if (!hasSensor) {
      fallbackControls.classList.remove("hidden");
      sensorStatus.textContent = "Capteur indisponible ou autorisation refusée · commandes tactiles activées.";
    } else {
      sensorStatus.textContent = "Capteur prêt · place le téléphone en position neutre.";
    }
    phase = "countdown";
    startCountdown();
  }

  function goHome() {
    phase = "home";
    if (timerInterval) window.clearInterval(timerInterval);
    if (countdownInterval) window.clearInterval(countdownInterval);
    if (orientationHandler) window.removeEventListener("deviceorientation", orientationHandler, true);
    orientationHandler = null;
    sensorActive = false;
    releaseWakeLock();
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    showScreen("home");
  }

  startButton.addEventListener("click", startGame);
  $("correct-button").addEventListener("click", () => handleAnswer(true));
  $("pass-button").addEventListener("click", () => handleAnswer(false));
  $("replay-button").addEventListener("click", startGame);
  $("change-catalogue-button").addEventListener("click", goHome);

  window.addEventListener("keydown", event => {
    if (phase !== "playing") return;
    if (event.key === "ArrowDown") { event.preventDefault(); handleAnswer(true); }
    if (event.key === "ArrowUp") { event.preventDefault(); handleAnswer(false); }
  });

  window.addEventListener("resize", updateLandscapeWarning);
  window.addEventListener("orientationchange", () => {
    lastScreenAngle = getScreenAngle();
    updateLandscapeWarning();
  });
  if (screen.orientation && screen.orientation.addEventListener) {
    screen.orientation.addEventListener("change", updateLandscapeWarning);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && phase === "playing") requestWakeLock();
  });

  // Prevent browser gestures that interfere with the forehead-game experience.
  document.addEventListener("touchmove", event => event.preventDefault(), { passive: false });
  document.addEventListener("gesturestart", event => event.preventDefault());
  document.addEventListener("dblclick", event => event.preventDefault());

  populateCatalogues();
  updateLandscapeWarning();
})();
