<script setup>
import { ref, onMounted } from "vue";
import SpineCanvas from "@/SpineCanvas.vue";

const currentPlay = ref(null);

onMounted(async () => {
  try {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", "./info.json", true);
    xhr.responseType = "text";
    xhr.onload = () => {
      if (xhr.status === 200 || xhr.status === 0) {
        const infoData = JSON.parse(xhr.responseText);
        const sidList = Object.keys(infoData);
        const activeSid = sidList[0] || "default";
        const charInfo = infoData[activeSid] || {};
        currentPlay.value = {
          sid: activeSid,
          resourceId: charInfo.resourceId || charInfo.sid || "",
          voice: charInfo.voice || charInfo.resourceId || charInfo.sid || "",
        };
      }
    };
    xhr.send();
  } catch (err) {
    console.error("Gagal memuat info.json:", err);
  }
});
</script>

<template>
  <SpineCanvas :currentPlay="currentPlay" />
</template>

<style>
@font-face {
  font-family: "Noto Sans";
  font-style: normal;
  font-display: swap;
  font-weight: 500;
  src: url("@fontsource/noto-sans/files/noto-sans-latin-500-normal.woff2")
    format("woff2");
}

html,
body,
#app {
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  overflow: hidden;
  background-color: #000011;
}
</style>
