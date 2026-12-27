(() => {
  let player;
  let ready = false;
  let timer;
  let deadline;
  let stopped = false;
  let wanted = true;
  let request;
  const message = document.getElementById('message');
  function report(extra = {}) {
    const state = ready ? player.getPlayerState() : -1;
    videoHost.report({
      paused: state !== 1, ended: state === 0,
      currentTime: ready ? player.getCurrentTime() : request?.position || 0,
      duration: ready ? player.getDuration() : 0, ...extra,
    });
  }
  function failed() {
    if (stopped) return;
    stopped = true;
    clearTimeout(deadline);
    clearInterval(timer);
    report({ error: true, paused: true });
    player?.destroy?.();
    ready = false;
    message.hidden = false;
    message.textContent = 'Видео недоступно для встраивания. Открой его в YouTube Music.';
  }
  window.onYouTubeIframeAPIReady = () => {
    if (stopped) return;
    message.hidden = true;
    player = new YT.Player('video', {
      width: '100%', height: '100%', videoId: request.videoId,
      playerVars: { start: Math.floor(request.position), playsinline: 1, controls: 1 },
      events: {
        onReady: () => {
          clearTimeout(deadline);
          ready = true;
          player.setVolume(Math.round(request.volume * 100));
          if (wanted && !document.hidden) player.playVideo();
          report();
        },
        onStateChange: ({ data }) => {
          clearInterval(timer);
          if (data === 1) {
            if (document.hidden) player.pauseVideo();
            else timer = setInterval(report, 500);
          }
          report();
        },
        onError: failed,
      },
    });
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && ready) player.pauseVideo();
  });
  videoHost.subscribe((action, data) => {
    if (action === 'open') {
      request = data;
      deadline = setTimeout(failed, 30000);
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = failed;
      document.head.append(script);
      return;
    }
    if (action === 'play' || action === 'pause') wanted = action === 'play';
    if (!ready) {
      if (request && action === 'volume') request.volume = data;
      if (request && action === 'seek') request.position = data;
      return;
    }
    if (action === 'play' && !document.hidden) player.playVideo();
    if (action === 'pause') player.pauseVideo();
    if (action === 'seek') player.seekTo(data, true);
    if (action === 'volume') player.setVolume(Math.round(100 * data));
  });
})();
