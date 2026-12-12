export const createWebGLBokehRenderer = (glCtx) => {
  if (!glCtx || glCtx.isContextLost?.()) return null;
  const vsSource = `
    attribute vec2 a_pos;
    attribute vec2 a_uv;
    attribute vec4 a_color;
    attribute float a_softness;
    attribute float a_gradient;
    attribute float a_ringCenter;
    attribute float a_ringFalloff;
    varying vec2 v_uv;
    varying vec4 v_color;
    varying float v_softness;
    varying float v_gradient;
    varying float v_ringCenter;
    varying float v_ringFalloff;
    void main() {
      gl_Position = vec4(a_pos, 0.0, 1.0);
      v_uv = a_uv;
      v_color = a_color;
      v_softness = a_softness;
      v_gradient = a_gradient;
      v_ringCenter = a_ringCenter;
      v_ringFalloff = a_ringFalloff;
    }
  `;

  const fsSource = `
    precision mediump float;
    varying vec2 v_uv;
    varying vec4 v_color;
    varying float v_softness;
    varying float v_gradient;
    varying float v_ringCenter;
    varying float v_ringFalloff;
    void main() {
      float dist = length(v_uv);
      if (dist > 1.0) discard;
      float solidEdge = clamp(1.0 - v_softness, 0.05, 0.999);
      float outerMask = 1.0 - smoothstep(solidEdge, 1.0, dist);
      float t = smoothstep(0.0, solidEdge, dist);
      float ringWeight = mix(clamp(v_ringCenter, 0.0, 1.0), 1.0, pow(t, max(0.01, v_ringFalloff)));
      float shapeFactor = mix(1.0, ringWeight, clamp(v_gradient, 0.0, 1.0));
      gl_FragColor = vec4(v_color.rgb, v_color.a * outerMask * shapeFactor);
    }
  `;

  const compile = (type, src) => {
    const s = glCtx.createShader(type);
    if (!s) return null;
    glCtx.shaderSource(s, src);
    glCtx.compileShader(s);
    if (!glCtx.getShaderParameter(s, glCtx.COMPILE_STATUS)) {
      glCtx.deleteShader(s);
      return null;
    }
    return s;
  };

  const vs = compile(glCtx.VERTEX_SHADER, vsSource);
  const fs = compile(glCtx.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) {
    if (vs) glCtx.deleteShader(vs);
    if (fs) glCtx.deleteShader(fs);
    return null;
  }

  let program = glCtx.createProgram();
  if (!program) {
    glCtx.deleteShader(vs);
    glCtx.deleteShader(fs);
    return null;
  }
  glCtx.attachShader(program, vs);
  glCtx.attachShader(program, fs);
  glCtx.linkProgram(program);
  glCtx.deleteShader(vs);
  glCtx.deleteShader(fs);
  if (!glCtx.getProgramParameter(program, glCtx.LINK_STATUS)) {
    glCtx.deleteProgram(program);
    return null;
  }

  let buffer = glCtx.createBuffer();
  if (!buffer) {
    glCtx.deleteProgram(program);
    return null;
  }
  let disposed = false;
  const aPos = glCtx.getAttribLocation(program, "a_pos");
  const aUv = glCtx.getAttribLocation(program, "a_uv");
  const aColor = glCtx.getAttribLocation(program, "a_color");
  const aSoftness = glCtx.getAttribLocation(program, "a_softness");
  const aGradient = glCtx.getAttribLocation(program, "a_gradient");
  const aRingCenter = glCtx.getAttribLocation(program, "a_ringCenter");
  const aRingFalloff = glCtx.getAttribLocation(program, "a_ringFalloff");

  const MAX_PARTICLES = 128;
  const FLOATS_PER_VERTEX = 12;
  const vertexData = new Float32Array(MAX_PARTICLES * 6 * FLOATS_PER_VERTEX);
  glCtx.bindBuffer(glCtx.ARRAY_BUFFER, buffer);
  glCtx.bufferData(glCtx.ARRAY_BUFFER, vertexData.byteLength, glCtx.DYNAMIC_DRAW);
  glCtx.bindBuffer(glCtx.ARRAY_BUFFER, null);
  let vertexCount = 0;

  return {
    begin() {
      vertexCount = 0;
    },
    pushCircle(
      cx,
      cy,
      radius,
      canvasW,
      canvasH,
      r,
      g,
      b,
      a,
      softness,
      isGradient,
      ringCenter = 0.22,
      ringFalloff = 1.0,
    ) {
      if (vertexCount + 6 > MAX_PARTICLES * 6) return;
      if (canvasW <= 0 || canvasH <= 0) return;
      const x0 = ((cx - radius) / canvasW) * 2 - 1;
      const x1 = ((cx + radius) / canvasW) * 2 - 1;
      const y0 = 1 - ((cy - radius) / canvasH) * 2;
      const y1 = 1 - ((cy + radius) / canvasH) * 2;
      const gradVal = isGradient ? 1.0 : 0.0;

      let offset = vertexCount * FLOATS_PER_VERTEX;
      vertexData[offset++] = x0; vertexData[offset++] = y0; vertexData[offset++] = -1; vertexData[offset++] = -1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = softness; vertexData[offset++] = gradVal; vertexData[offset++] = ringCenter; vertexData[offset++] = ringFalloff;

      vertexData[offset++] = x1; vertexData[offset++] = y0; vertexData[offset++] = 1; vertexData[offset++] = -1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = softness; vertexData[offset++] = gradVal; vertexData[offset++] = ringCenter; vertexData[offset++] = ringFalloff;

      vertexData[offset++] = x0; vertexData[offset++] = y1; vertexData[offset++] = -1; vertexData[offset++] = 1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = softness; vertexData[offset++] = gradVal; vertexData[offset++] = ringCenter; vertexData[offset++] = ringFalloff;

      vertexData[offset++] = x0; vertexData[offset++] = y1; vertexData[offset++] = -1; vertexData[offset++] = 1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = softness; vertexData[offset++] = gradVal; vertexData[offset++] = ringCenter; vertexData[offset++] = ringFalloff;

      vertexData[offset++] = x1; vertexData[offset++] = y0; vertexData[offset++] = 1; vertexData[offset++] = -1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = softness; vertexData[offset++] = gradVal; vertexData[offset++] = ringCenter; vertexData[offset++] = ringFalloff;

      vertexData[offset++] = x1; vertexData[offset++] = y1; vertexData[offset++] = 1; vertexData[offset++] = 1;
      vertexData[offset++] = r; vertexData[offset++] = g; vertexData[offset++] = b; vertexData[offset++] = a;
      vertexData[offset++] = softness; vertexData[offset++] = gradVal; vertexData[offset++] = ringCenter; vertexData[offset++] = ringFalloff;
      vertexCount += 6;
    },
    flush() {
      if (disposed || vertexCount === 0 || !glCtx || glCtx.isContextLost?.()) return;
      glCtx.useProgram(program);
      glCtx.bindBuffer(glCtx.ARRAY_BUFFER, buffer);
      glCtx.bufferSubData(
        glCtx.ARRAY_BUFFER,
        0,
        vertexData.subarray(0, vertexCount * FLOATS_PER_VERTEX),
      );

      const stride = FLOATS_PER_VERTEX * 4;
      glCtx.enableVertexAttribArray(aPos);
      glCtx.vertexAttribPointer(aPos, 2, glCtx.FLOAT, false, stride, 0);
      glCtx.enableVertexAttribArray(aUv);
      glCtx.vertexAttribPointer(aUv, 2, glCtx.FLOAT, false, stride, 8);
      glCtx.enableVertexAttribArray(aColor);
      glCtx.vertexAttribPointer(aColor, 4, glCtx.FLOAT, false, stride, 16);
      glCtx.enableVertexAttribArray(aSoftness);
      glCtx.vertexAttribPointer(aSoftness, 1, glCtx.FLOAT, false, stride, 32);
      glCtx.enableVertexAttribArray(aGradient);
      glCtx.vertexAttribPointer(aGradient, 1, glCtx.FLOAT, false, stride, 36);
      glCtx.enableVertexAttribArray(aRingCenter);
      glCtx.vertexAttribPointer(aRingCenter, 1, glCtx.FLOAT, false, stride, 40);
      glCtx.enableVertexAttribArray(aRingFalloff);
      glCtx.vertexAttribPointer(
        aRingFalloff,
        1,
        glCtx.FLOAT,
        false,
        stride,
        44,
      );

      glCtx.disable(glCtx.DEPTH_TEST);
      glCtx.disable(glCtx.CULL_FACE);
      glCtx.enable(glCtx.BLEND);
      glCtx.blendFuncSeparate(
        glCtx.SRC_ALPHA,
        glCtx.ONE_MINUS_SRC_ALPHA,
        glCtx.ONE,
        glCtx.ONE_MINUS_SRC_ALPHA,
      );
      glCtx.drawArrays(glCtx.TRIANGLES, 0, vertexCount);

      glCtx.disableVertexAttribArray(aPos);
      glCtx.disableVertexAttribArray(aUv);
      glCtx.disableVertexAttribArray(aColor);
      glCtx.disableVertexAttribArray(aSoftness);
      glCtx.disableVertexAttribArray(aGradient);
      glCtx.disableVertexAttribArray(aRingCenter);
      glCtx.disableVertexAttribArray(aRingFalloff);
      glCtx.bindBuffer(glCtx.ARRAY_BUFFER, null);
      glCtx.useProgram(null);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (glCtx && !glCtx.isContextLost?.()) {
        if (buffer) glCtx.deleteBuffer(buffer);
        if (program) glCtx.deleteProgram(program);
      }
      buffer = null;
      program = null;
    },
  };
};
