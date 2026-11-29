/** WCAG relative luminance bounds for the final optical surface, not raw scene
 * brightness. Compression is applied only outside the readable range; texture,
 * refraction, chroma and the capsule alpha/edge geometry remain intact. */
export const DOCK_CONTRAST_LIMITS = { lightMinimum: 0.45, darkMaximum: 0.075 } as const;
export type DockRgb = readonly [number, number, number];

const linear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const srgb = (value: number) => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
const clamp = (value: number) => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));

export function dockRelativeLuminance(rgb: DockRgb): number {
  return linear(clamp(rgb[0])) * 0.2126 + linear(clamp(rgb[1])) * 0.7152 + linear(clamp(rgb[2])) * 0.0722;
}

export function dockContrastRatio(first: DockRgb, second: DockRgb): number {
  const a = dockRelativeLuminance(first), b = dockRelativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function guardDockComposite(rgb: DockRgb, dark: boolean): [number, number, number] {
  const channels = rgb.map(clamp).map(linear);
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  if (dark && luminance > DOCK_CONTRAST_LIMITS.darkMaximum) {
    return channels.map(value => srgb(value * DOCK_CONTRAST_LIMITS.darkMaximum / luminance)) as [number, number, number];
  }
  if (!dark && luminance < DOCK_CONTRAST_LIMITS.lightMinimum) {
    const blend = (DOCK_CONTRAST_LIMITS.lightMinimum - luminance) / (1 - luminance);
    return channels.map(value => srgb(value + (1 - value) * blend)) as [number, number, number];
  }
  return rgb.map(clamp) as [number, number, number];
}

// Constants are shared with the CPU policy above. Run after all lens/rim blends
// so a highlight or a raised lens cannot bypass the text contrast floor.
export const DOCK_CONTRAST_GLSL = `
  vec3 dockLinear(vec3 c){return mix(c/12.92,pow((c+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),c));}
  vec3 dockSrgb(vec3 c){return mix(c*12.92,1.055*pow(c,vec3(1.0/2.4))-0.055,step(vec3(0.0031308),c));}
  vec3 guardDockComposite(vec3 c){
    vec3 value=dockLinear(clamp(c,0.0,1.0));
    float luminance=dot(value,vec3(0.2126,0.7152,0.0722));
    if(dark>0.5&&luminance>${DOCK_CONTRAST_LIMITS.darkMaximum.toFixed(3)})value*=${DOCK_CONTRAST_LIMITS.darkMaximum.toFixed(3)}/luminance;
    if(dark<0.5&&luminance<${DOCK_CONTRAST_LIMITS.lightMinimum.toFixed(3)})value=mix(value,vec3(1.0),(${DOCK_CONTRAST_LIMITS.lightMinimum.toFixed(3)}-luminance)/(1.0-luminance));
    return dockSrgb(value);
  }
`;
