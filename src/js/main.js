
import { createApp } from 'vue'
import App from '@/App.vue'

let language = 'en';
const preferLanguage = navigator.language.toLowerCase();
if (preferLanguage.includes('tw') || preferLanguage.includes('hk')) language = 'cht';
else if (preferLanguage.includes('zh')) language = 'chs';
else if (preferLanguage.includes('ko')) language = 'kr';
else if (preferLanguage.includes('ja')) language = 'jp';


const loadSpineRuntime = () =>
  new Promise((resolve, reject) => {
    if (window.spine) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = './js/spine-webgl-4.2.js';
    script.onload = resolve;
    script.onerror = () => reject(new Error('Failed to load Spine runtime'));
    document.head.appendChild(script);
  });

loadSpineRuntime()
  .then(() => createApp(App).provide('language', language).mount('#app'))
  .catch((error) => console.error(error));
