import { useLayoutEffect, useRef, type RefObject } from 'react';
import { fitDockLens, springStep, type Spring } from './dockPhysics';
import { continuousCapture } from './continuousCapture';
import { createGlassRenderer } from './glassRenderer';
import { NativeWebView } from '../platform/nativeWebViewPlugin';
import { TaskStatus } from '../platform/taskStatusPlugin';
import { lensDisplacement } from './lensDisplacement';
import { dockRelativeLuminance, guardDockComposite } from './dockContrast';
import {
  liquidGlassStore,
  resolveDockGlassOpticsProfile,
  type DockOpticsProfile,
} from '../desktop/liquidGlassStore';

const spring = (value: number): Spring => ({ value, target: value, velocity: 0 });
export type GlassBackdrop = { dataUrl: string; bounds: { x: number; y: number; width: number; height: number } };
export type DockGlassSource = { capture: (bounds: DOMRect) => Promise<GlassBackdrop>; available: () => Promise<boolean> };

export function computeDockBackdropTones(
  averageLuminance: number,
  dark: boolean,
  profile: Pick<DockOpticsProfile, 'quality' | 'contentReadability' | 'tintRgb'>
): { sceneTone: 'light' | 'dark'; backdropTone: 'light' | 'dark' } {
  const sceneTone: 'light' | 'dark' = averageLuminance > 155 ? 'light' : 'dark';
  let tone = averageLuminance;
  if (profile.quality === 'ultra') {
    const t = Math.max(0, Math.min(1, (tone / 255 - 0.2) / 0.75));
    const contrast = t * t * (3 - 2 * t);
    const veil = dark
      ? Math.max(0.48, Math.min(0.90, 0.50 + profile.contentReadability * 0.34 + 0.10 * contrast))
      : Math.max(0.46, Math.min(0.90, 0.48 + profile.contentReadability * 0.36 + 0.08 * (1 - contrast)));
    const tintLuma = profile.tintRgb[0] * 0.2126 + profile.tintRgb[1] * 0.7152 + profile.tintRgb[2] * 0.0722;
    tone = tone * (1 - veil) + tintLuma * veil;
  }
  const composite = guardDockComposite([tone / 255, tone / 255, tone / 255], dark);
  return { sceneTone, backdropTone: dockRelativeLuminance(composite) > 0.179 ? 'light' : 'dark' };
}

export function resolveDockGlassCaptureCadence(reduced: boolean, active: boolean): number {
  if (active) return reduced ? 180 : 120;
  return reduced ? 360 : 280;
}

export function useDockGlass(
  trackRef: RefObject<HTMLDivElement>,
  scrollRef: RefObject<HTMLDivElement>,
  navRef: RefObject<HTMLElement>,
  theme: string,
  source?: DockGlassSource,
  vertical = false,
  collapsed = false,
  quality: 'ultra' | 'standard' = 'ultra'
) {
  const options = useRef({ vertical, collapsed, quality, theme });
  options.current = { vertical, collapsed, quality, theme };
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const motion = useRef({ x: spring(0), width: spring(44), lift: spring(0), stretch: spring(0), pull: spring(0) });
  const frame = useRef(0), previous = useRef(0), dark = useRef(theme === 'dark'); dark.current = theme === 'dark';
  const renderer = useRef<ReturnType<typeof createGlassRenderer>>(null);
  const dropping = useRef(false);
  const transitioning = useRef(false);
  const profileRef = useRef<DockOpticsProfile>(resolveDockGlassOpticsProfile(liquidGlassStore.getSnapshot(), theme));
  profileRef.current = resolveDockGlassOpticsProfile(liquidGlassStore.getSnapshot(), theme);
  const syncLifecycleRef = useRef<(() => void) | null>(null);
  const contents = useRef<{ button: HTMLButtonElement; base: HTMLElement | null; magnified: HTMLElement | null; map: Element | null; warps: Element[]; active: boolean }[]>([]);
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const paint = (now: number) => {
    frame.current = 0;
    const track = trackRef.current, nav = navRef.current;
    if (!track || !nav) return;
    const dt = previous.current ? (now - previous.current) / 1000 : 1 / 60; previous.current = now;
    const m = motion.current;
    const { vertical, collapsed, quality } = options.current;
    const profile = profileRef.current;
    const effectiveQuality = profile.useGpu ? (quality === 'standard' ? 'standard' : profile.quality) : 'standard';
    const length = vertical ? nav.clientHeight : nav.clientWidth, cross = vertical ? nav.clientWidth : nav.clientHeight;
    const acceleration = (m.x.target - m.x.value) * 600 - m.x.velocity * 35;
    const braking = Math.max(0, -acceleration * Math.sign(m.x.velocity));
    m.stretch.target = .10 * Math.tanh(Math.abs(m.x.velocity) / 400) - .07 * Math.tanh(braking / 2500);
    let moving = false;
    for (const key of ['x', 'width', 'lift', 'stretch', 'pull'] as const) {
      if (reduced()) { m[key].value = m[key].target; m[key].velocity = 0; }
      else moving = springStep(m[key], dt, key === 'x' ? 1024 : key === 'stretch' ? 160 : key === 'lift' ? 400 : 600,
        key === 'x' ? 60 : key === 'stretch' ? 20 : key === 'lift' ? 28 : 40) || moving;
    }
    if (dropping.current && (reduced() || (m.lift.value >= .975 && Math.abs(m.x.target - m.x.value) < .25))) {
      dropping.current = false; m.lift.target = 0; m.pull.target = 0; moving = true;
    }
    const lift = Math.max(0, Math.min(1.12, m.lift.value));
    const navBounds = nav.getBoundingClientRect();
    const offset = vertical ? track.getBoundingClientRect().top - navBounds.top : track.getBoundingClientRect().left - navBounds.left;
    const geometry = contents.current.map(content => ({
      ...content,
      left: vertical ? content.button.offsetTop : content.button.offsetLeft,
      width: vertical ? content.button.offsetHeight : content.button.offsetWidth,
      height: vertical ? content.button.offsetWidth : content.button.offsetHeight,
    }));
    const lens = fitDockLens(m.x.value + offset + m.pull.value + m.width.value / 2, m.width.value, lift,
      m.stretch.value, length, cross, effectiveQuality === 'ultra' ? 16 : 4);
    track.style.setProperty('--dock-active-x', `${lens.x - offset}px`);
    track.style.setProperty('--dock-active-width', `${lens.width}px`);
    track.style.setProperty('--dock-active-height', `${lens.height}px`);
    track.style.setProperty('--dock-lift', `${lift}`);
    track.style.setProperty('--dock-stretch', `${m.stretch.value}`);
    track.style.setProperty('--dock-pull', `${m.pull.value}px`);
    const center = m.x.value + m.width.value / 2;
    for (const [index, content] of geometry.entries()) {
      const { button, base, magnified, map, warps, left: buttonLeft, width: buttonWidth, height: buttonHeight } = content;
      const weight = Math.max(0, 1 - Math.abs(buttonLeft + buttonWidth / 2 - center) / (m.width.value * 0.65));
      const intersects = !collapsed && lift > .4 && lens.x - offset < buttonLeft + buttonWidth && lens.x - offset + lens.width > buttonLeft;
      if (!intersects && !content.active) continue;
      contents.current[index].active = intersects;
      button.style.setProperty('--dock-magnify', `${1 + lift * 0.16 * weight}`);
      if (base && magnified) {
        const along = lens.x - offset - buttonLeft, across = (buttonHeight - lens.height) / 2;
        const left = vertical ? across : along, top = vertical ? along : across;
        const w = vertical ? lens.height : lens.width, h = vertical ? lens.width : lens.height, r = Math.min(w, h) / 2;
        const path = `M${left+r} ${top}H${left+w-r}Q${left+w} ${top} ${left+w} ${top+r}V${top+h-r}Q${left+w} ${top+h} ${left+w-r} ${top+h}H${left+r}Q${left} ${top+h} ${left} ${top+h-r}V${top+r}Q${left} ${top} ${left+r} ${top}Z`;
        base.style.clipPath = intersects ? `path(evenodd, "M-20 -20H${(vertical ? buttonHeight : buttonWidth)+20}V${(vertical ? buttonWidth : buttonHeight)+20}H-20Z ${path}")` : '';
        magnified.style.clipPath = `path("${path}")`;
        magnified.style.opacity = intersects ? '1' : '0';
        if (map) {
          map.setAttribute('x', String(left)); map.setAttribute('y', String(top));
          map.setAttribute('width', String(w)); map.setAttribute('height', String(h));
        }
        warps.forEach(warp => warp.setAttribute('scale', String(lift * (effectiveQuality === 'ultra'
          ? (6 + profile.refractionIntensity * 10) + Number(warp.getAttribute('data-channel') || 0) * (profile.chromaticAberration * 5.2)
          : 6 * Math.max(0.2, profile.refractionIntensity)))));
      }
    }
    if (profile.useGpu && renderer.current) {
      renderer.current.draw(nav.clientWidth, nav.clientHeight, {
        x: collapsed ? 2 : m.x.value + offset + m.pull.value,
        width: collapsed ? length - 4 : m.width.value,
        vertical,
        quality: effectiveQuality,
        lift: collapsed ? 0 : lift,
        stretch: m.stretch.value,
        light: (center / Math.max(1, vertical ? track.offsetHeight : track.offsetWidth) - 0.5) * 2,
        dark: dark.current,
        originX: navBounds.x,
        originY: navBounds.y,
        animating: moving || transitioning.current,
        optics: profile,
      });
    }
    if (moving) frame.current = requestAnimationFrame(paint); else previous.current = 0;
  };
  const animate = () => { if (!frame.current && !document.hidden) frame.current = requestAnimationFrame(paint); };
  const target = (x: number, width: number, immediate = false) => {
    const m = motion.current; m.width.target = Math.max(32, width - 4); m.x.target = x + width / 2 - m.width.target / 2;
    if (immediate) { m.x.value = m.x.target; m.width.value = m.width.target; }
    animate();
  };
  const lift = (value: number) => {
    if (value) { dropping.current = false; motion.current.lift.target = value; }
    else if (motion.current.lift.target < .9) { dropping.current = false; motion.current.lift.target = 0; motion.current.pull.target = 0; }
    else dropping.current = true;
    animate();
  };

  useLayoutEffect(() => {
    const canvas = canvasRef.current, track = trackRef.current, scroller = scrollRef.current, nav = navRef.current;
    if (!canvas || !track || !scroller || !nav) return;
    contents.current = Array.from(track.querySelectorAll<HTMLButtonElement>('.mobile-tab')).map(button => ({
      button,
      base: button.querySelector<HTMLElement>('.mobile-tab__content'),
      magnified: button.querySelector<HTMLElement>('.mobile-tab__lens'),
      map: nav.querySelector(`[data-warp-map="${button.dataset.tool}"]`),
      warps: Array.from(nav.querySelectorAll(`[data-warp-scale="${button.dataset.tool}"]`)),
      active: false,
    }));
    const field = lensDisplacement(), mapCanvas = document.createElement('canvas');
    mapCanvas.width = field.width; mapCanvas.height = field.height;
    const mapContext = mapCanvas.getContext('2d');
    if (mapContext) {
      mapContext.putImageData(new ImageData(field.pixels, field.width, field.height), 0, 0);
      const uri = mapCanvas.toDataURL();
      nav.querySelectorAll('[data-warp-map]').forEach(map => map.setAttribute('href', uri));
    }

    let disposed = false, revision = 0, foreground = true, capabilitiesAvailable = false;
    let lastCapture = 0;
    let activeUntil = 0;
    let transitionTimer: ReturnType<typeof setTimeout> | undefined;

    const gpuAllowed = () => !disposed && capabilitiesAvailable && profileRef.current.useGpu;

    const teardownGpu = () => {
      ++revision;
      captures.setVisible(false);
      renderer.current?.dispose();
      renderer.current = null;
      track.dataset.optics = 'css';
      delete nav.dataset.backdropTone;
      delete nav.dataset.sceneTone;
    };

    const create = () => {
      if (!gpuAllowed()) {
        teardownGpu();
        return;
      }
      renderer.current?.dispose();
      renderer.current = createGlassRenderer(canvas);
      track.dataset.optics = renderer.current && !source ? 'gpu' : 'css';
      animate();
    };

    const lost = (event: Event) => {
      event.preventDefault();
      renderer.current?.dispose();
      renderer.current = null;
      track.dataset.optics = 'css';
    };

    const capture = async () => {
      if (!foreground || document.hidden || !gpuAllowed() || !renderer.current) return;
      const now = performance.now();
      const travelling = Math.abs(motion.current.x.velocity) > 20 || Math.abs(motion.current.x.target - motion.current.x.value) > 2;
      if (travelling && now - lastCapture < 320) return;
      const cadence = resolveDockGlassCaptureCadence(reduced(), now < activeUntil || transitioning.current);
      if (lastCapture > 0 && now - lastCapture < cadence) return;
      lastCapture = now;
      const request = ++revision;
      const snapshotTheme = options.current.theme;
      try {
        const { x, y, width, height } = nav.getBoundingClientRect();
        if (width <= 0 || height <= 0) return;
        const result = source
          ? await source.capture(nav.getBoundingClientRect())
          : await NativeWebView.captureDockBackdrop({ x, y, width, height });
        if (disposed || !gpuAllowed() || request !== revision || snapshotTheme !== options.current.theme) return;
        if (!result.dataUrl) {
          if (source) {
            track.dataset.optics = 'css';
            delete nav.dataset.backdropTone;
          }
          return;
        }
        const image = new Image();
        image.src = result.dataUrl;
        await image.decode();
        const current = nav.getBoundingClientRect();
        if (
          !disposed
          && foreground
          && gpuAllowed()
          && request === revision
          && snapshotTheme === options.current.theme
          && renderer.current
          && Math.abs(current.x - x) < 1
          && Math.abs(current.y - y) < 1
          && Math.abs(current.width - width) < 1
          && Math.abs(current.height - height) < 1
        ) {
          renderer.current.image(image, result.bounds);
          track.dataset.optics = 'gpu';
          const sample = document.createElement('canvas');
          sample.width = sample.height = 4;
          const context = sample.getContext('2d', { willReadFrequently: true });
          if (context) {
            context.drawImage(image, 0, 0, 4, 4);
            const pixels = context.getImageData(0, 0, 4, 4).data;
            let luminance = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              luminance += pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722;
            }
            const tones = computeDockBackdropTones(luminance / 16, dark.current, profileRef.current);
            nav.dataset.sceneTone = tones.sceneTone;
            nav.dataset.backdropTone = tones.backdropTone;
          }
          animate();
        }
      } catch { /* CSS material remains available without a snapshot. */ }
    };

    const captures = continuousCapture(capture, reduced() ? 180 : 120);

    const visible = () => {
      const canCapture = foreground && !document.hidden && gpuAllowed() && !!renderer.current;
      captures.setVisible(canCapture);
      if (!foreground || document.hidden) {
        ++revision;
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        previous.current = 0;
      } else {
        animate();
      }
    };

    const syncLifecycle = () => {
      if (disposed) return;
      profileRef.current = resolveDockGlassOpticsProfile(liquidGlassStore.getSnapshot(), options.current.theme);
      if (!gpuAllowed()) {
        teardownGpu();
        return;
      }
      if (!renderer.current) {
        create();
      }
      activeUntil = performance.now() + 800;
      visible();
      animate();
    };
    syncLifecycleRef.current = syncLifecycle;

    const markTransitionStart = () => {
      transitioning.current = true;
      activeUntil = performance.now() + 900;
      clearTimeout(transitionTimer);
      transitionTimer = setTimeout(() => {
        transitioning.current = false;
        animate();
      }, 540);
    };
    const markTransitionEnd = () => {
      clearTimeout(transitionTimer);
      transitioning.current = false;
      activeUntil = performance.now() + 400;
      animate();
    };

    track.dataset.optics = 'css';
    void (source ? source.available() : TaskStatus.getCapabilities().then(capabilities => capabilities.api >= 30)).then(available => {
      if (disposed) return;
      capabilitiesAvailable = Boolean(available);
      syncLifecycle();
    }).catch(() => { /* Base glass remains usable without native capabilities. */ });

    const unsubscribeSettings = liquidGlassStore.subscribe(() => {
      ++revision;
      syncLifecycle();
    });

    const onResize = () => {
      activeUntil = performance.now() + 600;
      animate();
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(scroller);
    observer.observe(nav);
    const nativeVisibility = source
      ? Promise.resolve(null)
      : NativeWebView.onVisibilityChanged(state => {
        foreground = state.visible;
        if (foreground && gpuAllowed() && !renderer.current) create();
        visible();
      });
    const contextLost = (event: Event) => {
      lost(event);
      captures.setVisible(false);
      ++revision;
    };
    const restored = () => {
      if (!gpuAllowed()) {
        teardownGpu();
        return;
      }
      create();
      visible();
    };
    canvas.addEventListener('webglcontextlost', contextLost);
    canvas.addEventListener('webglcontextrestored', restored);
    nav.addEventListener('transitionrun', markTransitionStart);
    nav.addEventListener('transitionend', markTransitionEnd);
    nav.addEventListener('transitioncancel', markTransitionEnd);
    document.addEventListener('visibilitychange', visible);
    scroller.addEventListener('scroll', onResize, { passive: true });
    return () => {
      disposed = true;
      syncLifecycleRef.current = null;
      ++revision;
      clearTimeout(transitionTimer);
      unsubscribeSettings();
      captures.dispose();
      observer.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      renderer.current?.dispose();
      renderer.current = null;
      void nativeVisibility.then(listener => listener?.remove());
      canvas.removeEventListener('webglcontextlost', contextLost);
      canvas.removeEventListener('webglcontextrestored', restored);
      nav.removeEventListener('transitionrun', markTransitionStart);
      nav.removeEventListener('transitionend', markTransitionEnd);
      nav.removeEventListener('transitioncancel', markTransitionEnd);
      document.removeEventListener('visibilitychange', visible);
      scroller.removeEventListener('scroll', onResize);
    };
  }, []);

  useLayoutEffect(() => {
    syncLifecycleRef.current?.();
    animate();
  }, [theme, vertical, collapsed, quality]);

  return { canvasRef, target, lift, animate, pull: (value: number) => { motion.current.pull.target = value; animate(); } };
}
