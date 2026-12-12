const MASK_SOFTNESS = 0.35;

export function createSoftMaskRenderer(getDeps) {
  let softMask = null;

  const createMaskTarget = (w, h) => {
    const { gl } = getDeps();
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      w,
      h,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      tex,
      0,
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return { fbo, tex };
  };

  const compileMaskProgram = () => {
    const { gl } = getDeps();
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s);
        gl.deleteShader(s);
        throw new Error(log || "SoftMask shader compile error");
      }
      return s;
    };
    const vs = compile(
      gl.VERTEX_SHADER,
      `attribute vec2 aPos;varying vec2 v_uv;void main(){v_uv=aPos*0.5+0.5;gl_Position=vec4(aPos,0.0,1.0);}`,
    );
    let fs;
    try {
      fs = compile(
        gl.FRAGMENT_SHADER,
        `precision mediump float;
varying vec2 v_uv;
uniform sampler2D uLightTex;
uniform sampler2D uMaskTex;
uniform float uMaskSoftness;
uniform vec2 uTexelSize;
void main(){
  vec4 light=texture2D(uLightTex,v_uv);
  float m=texture2D(uMaskTex,v_uv).a;
  if(uMaskSoftness<=0.5){
    float edge=max(uMaskSoftness,0.005);
    m=smoothstep(0.5-edge,0.5+edge,m);
  }else{
    vec2 r=(uMaskSoftness-0.5)*4.0*uTexelSize;
    m=m*0.4
      +texture2D(uMaskTex,v_uv+vec2(r.x,0.0)).a*0.15
      +texture2D(uMaskTex,v_uv-vec2(r.x,0.0)).a*0.15
      +texture2D(uMaskTex,v_uv+vec2(0.0,r.y)).a*0.15
      +texture2D(uMaskTex,v_uv-vec2(0.0,r.y)).a*0.15;
  }
  gl_FragColor=light*m;
}`,
      );
    } catch (err) {
      gl.deleteShader(vs);
      throw err;
    }
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new Error(log || "SoftMask program link error");
    }
    return program;
  };

  const ensureSoftMask = (rawW, rawH) => {
    const { gl } = getDeps();
    if (!gl || gl.isContextLost?.()) return { sm: null, changed: false };
    if (softMask && softMask.gl !== gl) {
      disposeSoftMask();
    }
    const w = Math.max(1, Math.round(rawW));
    const h = Math.max(1, Math.round(rawH));
    const maskW = Math.max(1, Math.round(w * 0.5));
    const maskH = Math.max(1, Math.round(h * 0.5));
    let changed = false;
    if (!softMask) {
      const program = compileMaskProgram();
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW,
      );
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      const mask = createMaskTarget(maskW, maskH);
      const light = createMaskTarget(w, h);
      const uLightLoc = gl.getUniformLocation(program, "uLightTex");
      const uMaskLoc = gl.getUniformLocation(program, "uMaskTex");
      const uSoftnessLoc = gl.getUniformLocation(program, "uMaskSoftness");
      const uTexelLoc = gl.getUniformLocation(program, "uTexelSize");
      gl.useProgram(program);
      gl.uniform1i(uLightLoc, 0);
      gl.uniform1i(uMaskLoc, 1);
      gl.uniform1f(uSoftnessLoc, MASK_SOFTNESS);
      gl.uniform2f(uTexelLoc, 1 / maskW, 1 / maskH);
      gl.useProgram(null);
      softMask = {
        gl,
        maskFbo: mask.fbo,
        maskTex: mask.tex,
        lightFbo: light.fbo,
        lightTex: light.tex,
        program,
        vbo,
        posLoc: gl.getAttribLocation(program, "aPos"),
        uLightLoc,
        uMaskLoc,
        uSoftnessLoc,
        uTexelLoc,
        maskW,
        maskH,
        width: w,
        height: h,
      };
      changed = true;
    } else if (softMask.width !== w || softMask.height !== h) {
      gl.bindTexture(gl.TEXTURE_2D, softMask.maskTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        maskW,
        maskH,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.bindTexture(gl.TEXTURE_2D, softMask.lightTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        w,
        h,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.useProgram(softMask.program);
      gl.uniform2f(softMask.uTexelLoc, 1 / maskW, 1 / maskH);
      gl.useProgram(null);
      softMask.maskW = maskW;
      softMask.maskH = maskH;
      softMask.width = w;
      softMask.height = h;
      changed = true;
    }
    return { sm: softMask, changed };
  };

  const disposeSoftMask = () => {
    if (!softMask) return;
    const { gl } = getDeps();
    const targetGl = softMask.gl || gl;
    if (targetGl && !targetGl.isContextLost?.()) {
      if (softMask.maskTex) targetGl.deleteTexture(softMask.maskTex);
      if (softMask.lightTex) targetGl.deleteTexture(softMask.lightTex);
      if (softMask.maskFbo) targetGl.deleteFramebuffer(softMask.maskFbo);
      if (softMask.lightFbo) targetGl.deleteFramebuffer(softMask.lightFbo);
      if (softMask.vbo) targetGl.deleteBuffer(softMask.vbo);
      if (softMask.program) targetGl.deleteProgram(softMask.program);
    }
    softMask.gl = null;
    softMask.maskTex = null;
    softMask.lightTex = null;
    softMask.maskFbo = null;
    softMask.lightFbo = null;
    softMask.vbo = null;
    softMask.program = null;
    softMask = null;
  };

  const bindActiveTarget = (usePostProcess, canvasW, canvasH) => {
    const { gl, postController } = getDeps();
    if (usePostProcess) {
      postController.bindSceneTarget();
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvasW, canvasH);
    }
  };

  const drawSlotRange = (
    skeleton,
    mvp,
    isPma,
    origDrawOrder,
    scratch,
    startIdx,
    endIdx,
  ) => {
    if (endIdx < startIdx) return;
    const { shader, batcher, skeletonRenderer } = getDeps();
    scratch.length = 0;
    for (let j = startIdx; j <= endIdx; j++) {
      scratch.push(origDrawOrder[j]);
    }
    skeleton.drawOrder = scratch;
    shader.bind();
    shader.setUniformi(window.spine.Shader.SAMPLER, 0);
    shader.setUniform4x4f(window.spine.Shader.MVP_MATRIX, mvp.values);
    batcher.begin(shader);
    skeletonRenderer.premultipliedAlpha = Boolean(isPma);
    skeletonRenderer.draw(batcher, skeleton);
    batcher.end();
    shader.unbind();
    skeleton.drawOrder = origDrawOrder;
  };

  const drawMaskedRange = (
    sm,
    usePostProcess,
    canvasW,
    canvasH,
    skeleton,
    mvp,
    isPma,
    origDrawOrder,
    scratch,
    maskSlotIdx,
    startIdx,
    endIdx,
  ) => {
    const { gl } = getDeps();
    gl.bindFramebuffer(gl.FRAMEBUFFER, sm.maskFbo);
    gl.viewport(0, 0, sm.maskW, sm.maskH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const maskSlot = origDrawOrder[maskSlotIdx];
    const prevAlpha = maskSlot.color.a;
    maskSlot.color.a = 1.0;
    drawSlotRange(
      skeleton,
      mvp,
      isPma,
      origDrawOrder,
      scratch,
      maskSlotIdx,
      maskSlotIdx,
    );
    maskSlot.color.a = prevAlpha;

    gl.bindFramebuffer(gl.FRAMEBUFFER, sm.lightFbo);
    gl.viewport(0, 0, canvasW, canvasH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    drawSlotRange(
      skeleton,
      mvp,
      isPma,
      origDrawOrder,
      scratch,
      startIdx,
      endIdx,
    );

    bindActiveTarget(usePostProcess, canvasW, canvasH);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(sm.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, sm.vbo);
    gl.enableVertexAttribArray(sm.posLoc);
    gl.vertexAttribPointer(sm.posLoc, 2, gl.FLOAT, false, 8, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sm.lightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, sm.maskTex);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(sm.posLoc);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.useProgram(null);
  };

  return {
    ensureSoftMask,
    drawMaskedRange,
    disposeSoftMask,
    dispose: disposeSoftMask,
    bindActiveTarget,
    drawSlotRange,
    getState: () => softMask,
  };
}
