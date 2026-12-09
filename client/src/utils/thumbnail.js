function scaleDimensions(w, h, maxWidth = 320) {
  if (!w || !h) return { width: 320, height: 180 };
  if (w <= maxWidth) return { width: w, height: h };
  const ratio = maxWidth / w;
  return { width: Math.round(w * ratio), height: Math.round(h * ratio) };
}

export async function extractMediaMeta(file) {
  const mime = String(file?.type || '').toLowerCase();

  if (mime.startsWith('image/') && !mime.includes('svg')) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      const timer = setTimeout(() => {
        URL.revokeObjectURL(url);
        resolve({ thumbnail: null, duration: 0 });
      }, 4000);

      img.onload = () => {
        clearTimeout(timer);
        try {
          const { width, height } = scaleDimensions(img.naturalWidth, img.naturalHeight, 320);
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          const thumbnail = canvas.toDataURL('image/jpeg', 0.72);
          URL.revokeObjectURL(url);
          resolve({ thumbnail: thumbnail.length <= 80000 ? thumbnail : null, duration: 0 });
        } catch {
          URL.revokeObjectURL(url);
          resolve({ thumbnail: null, duration: 0 });
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve({ thumbnail: null, duration: 0 });
      };
      img.src = url;
    });
  }

  if (mime.startsWith('video/')) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;

      let finished = false;
      const cleanup = (result) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
        resolve(result);
      };

      const timer = setTimeout(() => cleanup({ thumbnail: null, duration: 0 }), 6000);

      video.onloadedmetadata = () => {
        const dur = Number.isFinite(video.duration) ? video.duration : 0;
        const targetTime = dur > 1 ? Math.min(2, dur * 0.15) : 0;
        if (targetTime > 0) {
          video.currentTime = targetTime;
        }
      };

      const captureFrame = () => {
        try {
          const dur = Math.round(Number.isFinite(video.duration) ? video.duration : 0);
          const { width, height } = scaleDimensions(video.videoWidth, video.videoHeight, 320);
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(video, 0, 0, width, height);
          const thumbnail = canvas.toDataURL('image/jpeg', 0.72);
          cleanup({ thumbnail: thumbnail.length <= 80000 ? thumbnail : null, duration: dur });
        } catch {
          cleanup({ thumbnail: null, duration: 0 });
        }
      };

      video.onseeked = captureFrame;
      video.onloadeddata = () => {
        if (video.currentTime === 0) captureFrame();
      };
      video.onerror = () => cleanup({ thumbnail: null, duration: 0 });
      video.src = url;
    });
  }

  return { thumbnail: null, duration: 0 };
}
