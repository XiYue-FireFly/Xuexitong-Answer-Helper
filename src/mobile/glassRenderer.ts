import { DOCK_OPTICAL_BLEED, fitDockLens } from './dockPhysics';
import type { BrowserBounds } from '../platform/nativeWebViewPlugin';
import { LIQUID_GLASS_THEME_TINT, type DockOpticsProfile } from '../desktop/liquidGlassStore';
import { DOCK_CONTRAST_GLSL } from './dockContrast';

/** Small WebGL 1 optical layer. CSS remains available when GPU rendering is lost. */
export type DockOptics = {
  x: number;
  width: number;
  lift: number;
  stretch: number;
  light: number;
  dark: boolean;
  originX: number;
  originY: number;
  vertical?: boolean;
  quality?: 'ultra' | 'standard';
  animating?: boolean;
  optics?: Partial<Pick<
    DockOpticsProfile,
    'blurStrength' | 'contentReadability' | 'chromaticAberration' | 'refractionIntensity' | 'saturationBoost' | 'tint'
  >>;
};

export function computeCanvasBackbufferSize(
  currentWidth: number,
  currentHeight: number,
  targetWidth: number,
  targetHeight: number,
  animating: boolean
): { width: number; height: number; resized: boolean } {
  const safeTargetW = Math.max(1, Math.round(Number.isFinite(targetWidth) ? targetWidth : 1));
  const safeTargetH = Math.max(1, Math.round(Number.isFinite(targetHeight) ? targetHeight : 1));
  if (animating && currentWidth > 0 && currentHeight > 0) {
    if (
      currentWidth >= safeTargetW
      && currentHeight >= safeTargetH
      && currentWidth <= Math.max(safeTargetW * 6, safeTargetW + 640)
      && currentHeight <= Math.max(safeTargetH * 6, safeTargetH + 640)
    ) {
      return { width: currentWidth, height: currentHeight, resized: false };
    }
    const growW = safeTargetW > currentWidth ? Math.ceil(safeTargetW / 64) * 64 : currentWidth;
    const growH = safeTargetH > currentHeight ? Math.ceil(safeTargetH / 64) * 64 : currentHeight;
    return {
      width: growW,
      height: growH,
      resized: growW !== currentWidth || growH !== currentHeight,
    };
  }
  const resized = currentWidth !== safeTargetW || currentHeight !== safeTargetH;
  return { width: safeTargetW, height: safeTargetH, resized };
}

export function resolveGlassUniformValues(state: DockOptics) {
  const palette = state.dark ? LIQUID_GLASS_THEME_TINT.dark : LIQUID_GLASS_THEME_TINT.light;
  const optics = state.optics;
  const clamp = (value: number | undefined, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
  const tint: [number, number, number] = optics?.tint && optics.tint.length === 3
    ? [clamp(optics.tint[0], palette.r / 255), clamp(optics.tint[1], palette.g / 255), clamp(optics.tint[2], palette.b / 255)]
    : [palette.r / 255, palette.g / 255, palette.b / 255];
  return {
    blurStrength: clamp(optics?.blurStrength, 0.60),
    contentReadability: clamp(optics?.contentReadability, 0.62),
    chromaticAberration: clamp(optics?.chromaticAberration, 0.56),
    refractionIntensity: clamp(optics?.refractionIntensity, 0.65),
    saturationBoost: clamp(optics?.saturationBoost, 0.62),
    tint,
  };
}

export function createGlassRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const vertex = `attribute vec2 point; varying vec2 uv; void main(){uv=(point+1.0)*0.5;gl_Position=vec4(point,0.0,1.0);}`;
  const fragment = `precision mediump float;
    varying vec2 uv; uniform sampler2D scene; uniform vec2 size; uniform float barHeight; uniform vec4 sceneFrame;
    uniform vec4 lens; uniform float lift; uniform float dark; uniform float light; uniform float vertical; uniform float ultra;
    uniform float uBlurStrength; uniform float uReadability; uniform float uChromatic; uniform float uRefraction; uniform float uSaturation; uniform vec3 uTint;
    ${DOCK_CONTRAST_GLSL}
    float capsule(vec2 p,vec4 r){float radius=min(r.z,r.w)*0.5;vec2 q=abs(p-r.xy)-r.zw*0.5+radius;return length(max(q,0.0))+min(max(q.x,q.y),0.0)-radius;}
    vec3 sampleScene(vec2 p){vec2 t=clamp(sceneFrame.xy+mix(p,p.yx,vertical)*sceneFrame.zw,vec2(0.002),vec2(0.998));return texture2D(scene,t).rgb;}
    vec3 blurredScene(vec2 p,float radius){
      vec3 c=sampleScene(p)*0.20;
      c+=(sampleScene(p+vec2(radius,0.0))+sampleScene(p-vec2(radius,0.0))+sampleScene(p+vec2(0.0,radius))+sampleScene(p-vec2(0.0,radius)))*0.12;
      vec2 a=vec2(radius*0.7);c+=(sampleScene(p+a)+sampleScene(p-a)+sampleScene(p+vec2(a.x,-a.y))+sampleScene(p+vec2(-a.x,a.y)))*0.08;
      return c;
    }
    vec3 pane(vec2 p,vec4 r,float raised){
      float d=capsule(p,r);vec2 n=normalize(vec2(capsule(p+vec2(0.6,0.0),r)-d,capsule(p+vec2(0.0,0.6),r)-d)+0.00001);
      float depth=max(-d,0.0);float bevel=mix(mix(10.0,20.0,ultra),5.5,raised);
      float slope=1.0-clamp(depth/bevel,0.0,1.0);
      float curve=1.0-sqrt(max(0.0,1.0-slope*slope));
      float refractScale=0.15+uRefraction*0.95;
      vec2 insetRay=-n*curve*mix(12.0,56.0,ultra)*refractScale;
      vec2 liftedRay=n*mix(9.0+lift*7.0,4.3,ultra)*refractScale*smoothstep(0.0,bevel,depth)*(1.0-smoothstep(bevel,r.w*0.5,depth));
      vec2 ray=p+mix(insetRay,liftedRay,raised);
      float spread=(1.0-smoothstep(2.0,11.0,depth))*mix(mix(2.0,2.8,ultra),mix(4.0,6.5,ultra),raised)*uChromatic;
      vec3 c=sampleScene(ray);c.r=sampleScene(ray+n*spread).r;c.b=sampleScene(ray-n*spread).b;
      float blurRadius=mix(2.0+uBlurStrength*16.0,1.5,raised);
      float blurMix=mix(0.14+uBlurStrength*0.66,0.06,raised);
      c=mix(c,blurredScene(ray,blurRadius),blurMix);
      float luma=dot(c,vec3(0.2126,0.7152,0.0722));
      float satFactor=1.0+uSaturation*mix(1.10,0.92,dark)*(1.0-raised*0.45);
      c=mix(vec3(luma),c,satFactor);
      float contrast=smoothstep(0.2,0.95,luma);
      float veilLight=clamp(0.48+uReadability*0.36+0.08*(1.0-contrast),0.46,0.90);
      float veilDark=clamp(0.50+uReadability*0.34+0.10*contrast,0.48,0.90);
      float veil=mix(veilLight,veilDark,dark);
      c=mix(c,uTint,veil*mix(1.0,0.18,raised*ultra));
      c=mix(c,c+(vec3(1.0)-c)*0.22,dark*raised*ultra);
      float rim=exp(-depth/1.35);float spec=pow(max(0.0,dot(n,normalize(vec2(light*0.4,-1.0)))),2.0);
      c+=(vec3(1.0)-c)*rim*(0.14+uRefraction*(0.18+0.46*spec));c-=rim*abs(n.x)*0.09;
      c+=vec3(0.04)*raised*lift*exp(-dot(p-r.xy,p-r.xy)/900.0);
      return c;
    }
    void main(){vec2 raw=vec2(uv.x,1.0-uv.y);vec2 p=mix(raw,raw.yx,vertical)*size;
      vec4 bar=vec4(size.x*0.5,size.y*0.5,size.x-4.0,barHeight-4.0+lift*2.0);
      float db=capsule(p,bar);float dl=capsule(p,lens);
      float ab=1.0-smoothstep(-0.8,0.8,db);float al=(1.0-smoothstep(-0.8,0.8,dl))*mix(0.50,0.96,lift);
      vec3 base=pane(p,bar,0.0);
      vec3 restTint=mix(vec3(0.76,0.88,1.0),vec3(0.11,0.20,0.34),dark);
      vec3 rest=mix(base,restTint,mix(0.28,0.14,ultra));
      vec3 top=mix(rest,pane(p,lens,1.0),clamp(lift,0.0,1.0));
      float alpha=max(ab,al);vec3 color=mix(base,top,al);
      float rim=(1.0-smoothstep(0.0,1.0,abs(dl)))*mix(0.15,0.58,lift)*mix(1.0,lift,ultra);color+=vec3(rim);
      color=guardDockComposite(color);
      gl_FragColor=vec4(color*alpha,alpha);
    }`;
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!; gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { gl.deleteShader(shader); throw new Error('Glass shader unavailable'); }
    return shader;
  };
  let program: WebGLProgram | null = null;
  const shaders: WebGLShader[] = [];
  try {
    shaders.push(compile(gl.VERTEX_SHADER, vertex)); shaders.push(compile(gl.FRAGMENT_SHADER, fragment));
    program = gl.createProgram()!; shaders.forEach(shader => gl.attachShader(program!, shader)); gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Glass program unavailable');
  } catch { shaders.forEach(shader => gl.deleteShader(shader)); if (program) gl.deleteProgram(program); return null; }
  gl.useProgram(program);
  const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]), gl.STATIC_DRAW);
  const point = gl.getAttribLocation(program, 'point'); gl.enableVertexAttribArray(point); gl.vertexAttribPointer(point, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([14,25,45,255]));
  const uniformNames = [
    'size', 'lens', 'lift', 'dark', 'light', 'sceneFrame', 'barHeight', 'vertical', 'ultra',
    'uBlurStrength', 'uReadability', 'uChromatic', 'uRefraction', 'uSaturation', 'uTint',
  ] as const;
  const uniforms = Object.fromEntries(uniformNames.map(name => [name, gl.getUniformLocation(program!, name)])) as Record<typeof uniformNames[number], WebGLUniformLocation | null>;
  let bounds: BrowserBounds = { x: 0, y: 0, width: 1, height: 1 };
  return {
    image(image: HTMLImageElement, region: BrowserBounds) {
      if (!gl.isContextLost()) {
        bounds = region;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      }
    },
    draw(width: number, height: number, state: DockOptics) {
      if (gl.isContextLost() || width <= 0 || height <= 0) return;
      const ratio = Math.min(typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1, 1.75);
      const vertical = !!state.vertical;
      const length = vertical ? height : width, cross = vertical ? width : height;
      const opticalHeight = cross + DOCK_OPTICAL_BLEED * 2;
      const targetWidth = Math.round((vertical ? opticalHeight : width) * ratio);
      const targetHeight = Math.round((vertical ? height : opticalHeight) * ratio);
      const nextSize = computeCanvasBackbufferSize(canvas.width, canvas.height, targetWidth, targetHeight, Boolean(state.animating));
      if (nextSize.resized) {
        canvas.width = nextSize.width;
        canvas.height = nextSize.height;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      const lens = fitDockLens(state.x + state.width / 2, state.width, state.lift, state.stretch, length, cross, state.quality === 'standard' ? 4 : 16);
      const resolved = resolveGlassUniformValues(state);
      gl.uniform2f(uniforms.size, length, opticalHeight);
      gl.uniform1f(uniforms.barHeight, cross);
      gl.uniform4f(uniforms.sceneFrame, (state.originX - (vertical ? DOCK_OPTICAL_BLEED : 0) - bounds.x) / bounds.width, (state.originY - (vertical ? 0 : DOCK_OPTICAL_BLEED) - bounds.y) / bounds.height, 1 / bounds.width, 1 / bounds.height);
      gl.uniform4f(uniforms.lens, lens.x + lens.width / 2, opticalHeight / 2, lens.width, lens.height);
      gl.uniform1f(uniforms.lift, state.lift);
      gl.uniform1f(uniforms.dark, state.dark ? 1 : 0);
      gl.uniform1f(uniforms.light, state.light);
      gl.uniform1f(uniforms.vertical, vertical ? 1 : 0);
      gl.uniform1f(uniforms.ultra, state.quality === 'standard' ? 0 : 1);
      gl.uniform1f(uniforms.uBlurStrength, resolved.blurStrength);
      gl.uniform1f(uniforms.uReadability, resolved.contentReadability);
      gl.uniform1f(uniforms.uChromatic, resolved.chromaticAberration);
      gl.uniform1f(uniforms.uRefraction, resolved.refractionIntensity);
      gl.uniform1f(uniforms.uSaturation, resolved.saturationBoost);
      gl.uniform3f(uniforms.uTint, resolved.tint[0], resolved.tint[1], resolved.tint[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    },
    dispose() { gl.deleteTexture(texture); gl.deleteBuffer(buffer); shaders.forEach(shader => gl.deleteShader(shader)); gl.deleteProgram(program); },
  };
}
