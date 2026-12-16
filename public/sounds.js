const gameSound = (() => {
  const AudioContext = window.AudioContext ?? window.webkitAudioContext;
  const toggles = document.querySelectorAll('[data-sound-toggle]');
  const preferenceKey = 'memory-poker-sound';
  const cues = ['countdown', 'close', 'reveal', 'win', 'loss', 'draw'];
  const buffers = new Map();
  const voices = new Set();
  let enabled = true;
  let files;
  let context;
  let volume;

  try {
    enabled = localStorage.getItem(preferenceKey) !== 'off';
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
      volume.gain.value = 0.65;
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
    for (const toggle of toggles) {
      toggle.hidden = false;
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
    document.addEventListener('click', event => {
      if (enabled && event.isTrusted && !isAudible() && !event.target.closest('[data-sound-toggle]')) unlock();
    }, { capture: true });
    updateControls();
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
