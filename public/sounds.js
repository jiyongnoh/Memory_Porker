const gameSound = (() => {
  const AudioContext = window.AudioContext ?? window.webkitAudioContext;
  const toggles = document.querySelectorAll('[data-sound-toggle]');
  const sliders = document.querySelectorAll('[data-sound-volume]');
  const readouts = document.querySelectorAll('[data-sound-level]');
  const preferenceKey = 'memory-poker-sound';
  const volumeKey = 'memory-poker-sound-volume';
  const cues = ['countdown', 'close', 'reveal', 'win', 'loss', 'draw'];
  const buffers = new Map();
  const voices = new Set();
  let enabled = true;
  let level = 65;
  let files;
  let context;
  let volume;

  try {
    enabled = localStorage.getItem(preferenceKey) !== 'off';
    const stored = localStorage.getItem(volumeKey);
    if (stored !== null && Number.isFinite(Number(stored))) {
      level = Math.round(Math.max(0, Math.min(100, Number(stored))));
    }
  } catch {
    // Use the session setting when browser storage is unavailable.
  }

  function isAudible() {
    return enabled && context?.state === 'running';
  }

  function updateControls() {
    const audible = isAudible();
    for (const toggle of toggles) {
      toggle.textContent = audible ? '소리 끄기' : '소리 켜기';
    }
  }

  function updateVolume() {
    if (volume) {
      const now = context.currentTime;
      volume.gain.cancelScheduledValues(now);
      volume.gain.setTargetAtTime(level / 100, now, 0.015);
    }
    for (const slider of sliders) {
      slider.value = level;
      slider.setAttribute('aria-valuetext', `${level}%`);
    }
    for (const readout of readouts) readout.textContent = `${level}%`;
  }

  function preload() {
    files ??= cues.map(async cue => {
      try {
        const response = await fetch(`/sounds/${cue}.mp3`);
        return response.ok ? await response.arrayBuffer() : null;
      } catch {
        return null;
      }
    });
  }

  function unlock() {
    if (!context) {
      preload();
      context = new AudioContext();
      volume = context.createGain();
      volume.gain.value = level / 100;
      volume.connect(context.destination);
      context.addEventListener('statechange', updateControls);
      cues.forEach(async (cue, index) => {
        try {
          const data = await files[index];
          if (data) buffers.set(cue, await context.decodeAudioData(data));
        } catch {
          // A missing sound can be skipped while the game continues.
        }
      });
    }
    if (context.state !== 'running') context.resume().then(updateControls).catch(updateControls);
  }

  if (AudioContext) {
    if (enabled) preload();
    for (const controls of document.querySelectorAll('[data-sound-controls]')) controls.hidden = false;
    for (const toggle of toggles) {
      toggle.addEventListener('click', () => {
        enabled = !isAudible();
        try {
          localStorage.setItem(preferenceKey, enabled ? 'on' : 'off');
        } catch {
          // Sound can still be toggled for the current session.
        }
        if (enabled) unlock();
        else {
          for (const voice of voices) voice.stop();
          voices.clear();
        }
        updateControls();
      });
    }
    for (const slider of sliders) {
      slider.addEventListener('input', () => {
        level = slider.valueAsNumber;
        updateVolume();
        try {
          localStorage.setItem(volumeKey, String(level));
        } catch {
          // Volume can still be adjusted for the current session.
        }
      });
    }
    document.addEventListener('click', event => {
      if (enabled && event.isTrusted && !isAudible() && !event.target.closest('[data-sound-toggle]')) unlock();
    }, { capture: true });
    updateControls();
    updateVolume();
  }

  return {
    play(cue, rate = 1) {
      if (!isAudible() || document.hidden) return;
      const buffer = buffers.get(cue);
      if (!buffer) return;
      const voice = context.createBufferSource();
      voice.buffer = buffer;
      voice.playbackRate.value = rate;
      voice.connect(volume);
      voices.add(voice);
      voice.addEventListener('ended', () => {
        voices.delete(voice);
        voice.disconnect();
      }, { once: true });
      voice.start();
    },
  };
})();
