// Mezcla el sonido de las cámaras según lo que se ve, para pasar de una a otra sin corte.
export function createMixer() {
  const tracks = new Map(); // id -> { stream, gain }
  let context = null;
  let on = false;

  function plug(entry) {
    if (!context || entry.gain || !entry.stream.getAudioTracks().length) return;
    entry.gain = context.createGain();
    entry.gain.gain.value = 0;
    entry.source = context.createMediaStreamSource(entry.stream);
    entry.source.connect(entry.gain).connect(context.destination);
  }

  return {
    get on() { return on; },
    /** Debe llamarse desde un toque: el navegador no deja sonar antes. */
    toggle() {
      on = !on;
      if (on && !context) {
        // En iPhone, que suene aunque el teléfono esté en silencio, como un video normal.
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
        context = new AudioContext();
        tracks.forEach(plug);
      }
      (on ? context.resume() : context.suspend()).catch(() => {});
      return on;
    },
    add(id, stream) {
      const entry = { stream };
      tracks.set(id, entry);
      plug(entry);
    },
    remove(id) {
      const entry = tracks.get(id);
      entry?.source?.disconnect();
      entry?.gain?.disconnect();
      tracks.delete(id);
    },
    mix(videos) {
      if (!context) return;
      for (const [id, { gain }] of tracks) {
        const weight = videos.find((v) => v.id === id)?.weight ?? 0;
        gain?.gain.setTargetAtTime(weight, context.currentTime, 0.04);
      }
    },
  };
}
