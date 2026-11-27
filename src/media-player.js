const waveBars = 72;
const maxWaveformBytes = 32 * 1024 * 1024;
const players = new WeakMap();

function timeLabel(seconds) {
  const whole = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function waveformPath(buffer) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const barFrames = buffer.length / waveBars;
  const peaks = Array.from({ length: waveBars }, (_, index) => {
    const start = Math.floor(index * barFrames), end = Math.floor((index + 1) * barFrames);
    const step = Math.max(1, Math.floor((end - start) / 192));
    let peak = 0;
    for (const channel of channels) {
      for (let frame = start; frame < end; frame += step) peak = Math.max(peak, Math.abs(channel[frame]));
    }
    return peak;
  });
  const scale = Math.max(.15, ...peaks);
  return peaks.map((peak, index) => {
    const x = 2 + index * 4, h = 1 + Math.sqrt(peak / scale) * 16;
    return `M${x} ${(20 - h).toFixed(2)}v${(2 * h).toFixed(2)}`;
  }).join(' ');
}

function bindAudio(card, audio) {
  const play = card.querySelector('[data-audio-play]');
  const seek = card.querySelector('[data-audio-seek]');
  const elapsed = card.querySelector('[data-audio-time]');
  const duration = card.querySelector('[data-audio-duration]');
  const update = () => {
    const length = Number.isFinite(audio.duration) ? audio.duration : 0;
    elapsed.textContent = timeLabel(audio.currentTime);
    duration.textContent = timeLabel(length);
    seek.disabled = !length;
    seek.value = length ? audio.currentTime / length * 1000 : 0;
    seek.setAttribute('aria-valuetext', timeLabel(audio.currentTime));
    card.style.setProperty('--audio-progress', `${Number(seek.value) / 10}%`);
    play.dataset.playing = String(!audio.paused && !audio.ended);
    play.setAttribute('aria-label', play.dataset.playing === 'true' ? 'Pause' : 'Play');
  };
  play.addEventListener('click', () => {
    if (audio.paused) audio.play().catch(() => {
      card.querySelector('[data-media-error]').classList.remove('hidden');
    });
    else audio.pause();
  });
  seek.addEventListener('input', () => { audio.currentTime = Number(seek.value) / 1000 * audio.duration; });
  for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended']) audio.addEventListener(event, update);
}

function bindVideo(card, video, signal, unavailable) {
  const play = card.querySelector('[data-video-play]');
  const seek = card.querySelector('[data-video-seek]');
  const elapsed = card.querySelector('[data-video-time]');
  const duration = card.querySelector('[data-video-duration]');
  const volumeMenu = card.querySelector('.video-volume');
  const volumeButton = card.querySelector('[data-video-volume-button]');
  const volumePanel = card.querySelector('.video-volume-panel');
  const volume = card.querySelector('[data-video-volume]');
  const fullscreen = card.querySelector('[data-video-fullscreen]');
  let lastVolume = video.volume || 1;
  const listen = { signal };
  const setLabel = (button, value) => {
    button.setAttribute('aria-label', value);
    button.title = value;
  };
  const updatePlayback = () => {
    const ready = video.readyState >= 1 && !video.error;
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    const progress = length ? Math.min(100, video.currentTime / length * 100) : 0;
    elapsed.textContent = timeLabel(video.currentTime);
    duration.textContent = timeLabel(length);
    seek.value = progress * 10;
    seek.style.setProperty('--slider-fill', `${progress}%`);
    seek.setAttribute('aria-valuetext', `${elapsed.textContent} of ${duration.textContent}`);
    seek.disabled = !ready || !length;
    play.disabled = !ready;
    fullscreen.disabled = !ready || !document.fullscreenEnabled;
    volumeButton.disabled = !ready;
    volume.disabled = !ready;
    const playing = !video.paused && !video.ended;
    play.dataset.playing = String(playing);
    setLabel(play, playing ? 'Pause' : 'Play');
  };
  const updateVolume = () => {
    if (video.volume > 0) lastVolume = video.volume;
    const muted = video.muted || video.volume === 0;
    const percent = muted ? 0 : Math.round(video.volume * 100);
    volume.value = percent;
    volume.style.setProperty('--slider-fill', `${percent}%`);
    volume.setAttribute('aria-valuetext', `${percent}%`);
    volumeButton.dataset.muted = String(muted);
    setLabel(volumeButton, muted ? 'Unmute' : 'Mute');
  };
  const updateFullscreen = () => {
    const full = document.fullscreenElement === card;
    fullscreen.dataset.fullscreen = String(full);
    setLabel(fullscreen, full ? 'Exit fullscreen' : 'Fullscreen');
  };
  play.addEventListener('click', () => {
    if (video.paused || video.ended) video.play().catch(unavailable);
    else video.pause();
  }, listen);
  seek.addEventListener('input', () => {
    if (Number.isFinite(video.duration)) video.currentTime = Number(seek.value) / 1000 * video.duration;
  }, listen);
  volumeButton.addEventListener('click', () => {
    video.muted = !(video.muted || video.volume === 0);
    if (!video.muted && video.volume === 0) video.volume = lastVolume;
    updateVolume();
  }, listen);
  volume.addEventListener('input', () => {
    video.volume = Number(volume.value) / 100;
    video.muted = false;
    updateVolume();
  }, listen);
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === card) await document.exitFullscreen();
      else await card.requestFullscreen();
    } catch { setLabel(fullscreen, 'Fullscreen unavailable'); }
  }, listen);
  for (const event of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'ended', 'error']) {
    video.addEventListener(event, updatePlayback, listen);
  }
  video.addEventListener('volumechange', updateVolume, listen);
  document.addEventListener('fullscreenchange', updateFullscreen, listen);
  volumeMenu.addEventListener('pointerenter', () => {
    volumeMenu.removeAttribute('data-volume-dismissed');
  }, listen);
  volumeMenu.addEventListener('focusin', event => {
    if (!volumeMenu.contains(event.relatedTarget)) volumeMenu.removeAttribute('data-volume-dismissed');
  }, listen);
  volumeMenu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || volumeMenu.hasAttribute('data-volume-dismissed') || getComputedStyle(volumePanel).visibility === 'hidden') return;
    event.stopPropagation();
    volumeMenu.setAttribute('data-volume-dismissed', '');
    volumeButton.focus({ preventScroll:true });
  }, listen);
  updatePlayback();
  updateVolume();
  updateFullscreen();
}

function bindPlayer(card, onVideoSize) {
  const media = card.querySelector('audio, video');
  const controller = new AbortController();
  const unavailable = () => {
    if (!controller.signal.aborted) card.querySelector('[data-media-error]').classList.remove('hidden');
  };
  if (media.tagName === 'AUDIO') bindAudio(card, media);
  else {
    bindVideo(card, media, controller.signal, unavailable);
    const updateSize = () => onVideoSize(card, media);
    media.addEventListener('loadedmetadata', updateSize, { signal:controller.signal });
    media.addEventListener('resize', updateSize, { signal:controller.signal });
  }
  media.addEventListener('error', unavailable);
  players.set(card, () => {
    controller.abort();
    media.pause();
    media.removeAttribute('src');
    media.load();
  });

  Promise.resolve(window.desktop?.mediaSource?.(card.dataset.mediaPath)).then(async source => {
    if (controller.signal.aborted) return;
    if (!source?.url) { unavailable(); return; }
    media.src = source.url;
    if (media.tagName !== 'AUDIO') return;
    card.querySelector('[data-audio-play]').disabled = false;
    if (source.size > maxWaveformBytes) return;
    try {
      const response = await fetch(source.url, { signal: controller.signal });
      if (!response.ok) return;
      const context = new OfflineAudioContext(1, 1, 24000);
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      const shape = waveformPath(buffer);
      card.querySelectorAll('.audio-wave path').forEach(path => path.setAttribute('d', shape));
      card.classList.add('has-waveform');
    } catch { /* Keep the seek bar available when waveform decoding is unavailable. */ }
  }).catch(unavailable);
}

export function syncMediaCards(root, previous, onVideoSize) {
  for (const card of root.querySelectorAll('[data-media-path]')) {
    const key = card.dataset.mediaKey;
    const prior = previous.get(key);
    if (prior?.dataset.mediaPath === card.dataset.mediaPath) {
      card.replaceWith(prior);
      previous.delete(key);
      const video = prior.querySelector('video');
      if (video?.videoWidth) onVideoSize(prior, video);
    } else bindPlayer(card, onVideoSize);
  }
  for (const card of previous.values()) players.get(card)?.();
}
