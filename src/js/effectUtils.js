// src/js/effectUtils.js
// Shared math, cached asset loaders, and color helpers for SpineCanvas, BokehLayer, GlitterLayer, and unityPostProcess.

const textCache = new Map();
const jsonCache = new Map();
const imageCache = new Map();

export const clamp = (value, min, max) =>
  value < min ? min : value > max ? max : value;

export const parseColorRgb = (raw, fallback = [255, 255, 255]) => {
  if (Array.isArray(raw) && raw.length >= 3) {
    const isNorm = raw[0] <= 1 && raw[1] <= 1 && raw[2] <= 1;
    return [
      isNorm
        ? Math.round(clamp(raw[0], 0, 1) * 255)
        : Math.round(clamp(raw[0], 0, 255)),
      isNorm
        ? Math.round(clamp(raw[1], 0, 1) * 255)
        : Math.round(clamp(raw[1], 0, 255)),
      isNorm
        ? Math.round(clamp(raw[2], 0, 1) * 255)
        : Math.round(clamp(raw[2], 0, 255)),
    ];
  }
  if (typeof raw === "string") {
    const hex = raw.trim().replace(/^#/, "");
    if (/^[0-9a-f]{6}$/i.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  return fallback;
};

export const loadFileBuffer = (url) => {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, true);
    xhr.responseType = "arraybuffer";
    xhr.onload = () => {
      if (xhr.status === 200 || xhr.status === 0) {
        resolve(new Uint8Array(xhr.response));
      } else {
        reject(new Error(`Failed to load ${url} (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error(`Failed to load ${url}`));
    xhr.send();
  });
};

export const loadFileText = (url) => {
  if (textCache.has(url)) {
    return textCache.get(url);
  }
  const promise = new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, true);
    xhr.responseType = "text";
    xhr.timeout = 8000;
    const fail = (msg) => {
      textCache.delete(url);
      reject(new Error(msg));
    };
    xhr.onload = () => {
      const okStatus = xhr.status === 200 || (xhr.status === 0 && Boolean(xhr.responseText));
      if (okStatus) {
        resolve(xhr.responseText);
      } else {
        fail(`Failed to load ${url} (${xhr.status})`);
      }
    };
    xhr.onerror = () => fail(`Failed to load ${url}`);
    xhr.onabort = () => fail(`Aborted loading ${url}`);
    xhr.ontimeout = () => fail(`Timed out loading ${url}`);
    xhr.send();
  });
  textCache.set(url, promise);
  return promise;
};

export const loadJsonCached = (url) => {
  if (jsonCache.has(url)) {
    return jsonCache.get(url);
  }
  const promise = loadFileText(url).then((text) => JSON.parse(text));
  promise.catch(() => jsonCache.delete(url));
  jsonCache.set(url, promise);
  return promise;
};

export const loadImageCached = (url) => {
  if (imageCache.has(url)) {
    return imageCache.get(url);
  }
  const promise = (async () => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    return img;
  })();
  promise.catch(() => imageCache.delete(url));
  imageCache.set(url, promise);
  return promise;
};
