'use client';

import { useEffect, useRef } from 'react';
import s from './Landing.module.css';

type Rgb = [number, number, number];
type Theme = 'dark' | 'light';

const BAYER8 = (() => {
  let matrix = [[0]];
  let size = 1;
  while (size < 8) {
    const next = Array.from({ length: size * 2 }, () => new Array<number>(size * 2).fill(0));
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const value = matrix[y]![x]! * 4;
        next[y]![x] = value;
        next[y]![x + size] = value + 2;
        next[y + size]![x] = value + 3;
        next[y + size]![x + size] = value + 1;
      }
    }
    matrix = next;
    size *= 2;
  }
  return matrix.map((row) => row.map((value) => (value + 0.5) / 64));
})();

function hex(value: string): Rgb {
  const parts = value.replace('#', '').match(/../g) ?? ['00', '00', '00'];
  return [Number.parseInt(parts[0]!, 16), Number.parseInt(parts[1]!, 16), Number.parseInt(parts[2]!, 16)];
}

const PALETTES: Record<Theme, Rgb[]> = {
  dark: ['#02110e', '#04281f', '#074736', '#0b604a', '#107a5c', '#1b9573', '#2fb88a', '#45c98a', '#79ddb7', '#b4f4d6', '#e6fff5', '#53bdeb'].map(hex),
  light: ['#03291f', '#063c2e', '#0a523f', '#0d6a51', '#108262', '#1a9c76', '#38b98e', '#6fd3ae', '#a5e8ca', '#d3f7e5', '#f2fff9', '#ffffff'].map(hex),
};

const SCENES: Record<
  Theme,
  { sky: Array<[number, Rgb]>; auroraA: Rgb; auroraB: Rgb; cloudRamp: Rgb[]; cloudShadow: Rgb; auroraStrength: number }
> = {
  dark: {
    sky: [
      [0, hex('#02110e')],
      [0.2, hex('#04281f')],
      [0.42, hex('#074736')],
      [0.62, hex('#0b604a')],
      [0.82, hex('#107a5c')],
      [1, hex('#0a4a3a')],
    ],
    auroraA: hex('#45c98a'),
    auroraB: hex('#53bdeb'),
    cloudRamp: [hex('#083a2e'), hex('#0f5a48'), hex('#1b8268'), hex('#3fb592'), hex('#79ddb7'), hex('#d9fbee')],
    cloudShadow: hex('#052c22'),
    auroraStrength: 0.58,
  },
  light: {
    sky: [
      [0, hex('#043a2c')],
      [0.22, hex('#075440')],
      [0.46, hex('#0c7056')],
      [0.68, hex('#169472')],
      [0.86, hex('#2ab587')],
      [1, hex('#0e6f56')],
    ],
    auroraA: hex('#7ff0bd'),
    auroraB: hex('#a5e6ff'),
    cloudRamp: [hex('#1c8266'), hex('#43b48f'), hex('#78d5b5'), hex('#b3efd8'), hex('#e3fff4'), hex('#ffffff')],
    cloudShadow: hex('#0d5443'),
    auroraStrength: 0.55,
  },
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function valueNoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

function fbm(x: number, y: number, seed: number, octaves: number): number {
  let amplitude = 0.5;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += amplitude * valueNoise(x * frequency + i * 17.3, y * frequency + i * 9.1, seed + i * 31);
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return sum / norm;
}

function sampleGradient(stops: Array<[number, Rgb]>, t: number): Rgb {
  if (t <= stops[0]![0]) return stops[0]![1];
  for (let i = 1; i < stops.length; i += 1) {
    const [t0, c0] = stops[i - 1]!;
    const [t1, c1] = stops[i]!;
    if (t <= t1) return mix(c0, c1, (t - t0) / (t1 - t0));
  }
  return stops[stops.length - 1]![1];
}

function sceneColor(x: number, y: number, theme: Theme): Rgb {
  const scene = SCENES[theme];
  let color = sampleGradient(scene.sky, y);

  const side = smoothstep(0.05, 0.46, Math.abs(x - 0.5));
  const ribbonA = Math.exp(-Math.pow((y - (0.34 + Math.sin(x * 5.6 + 1.1) * 0.085 + Math.sin(x * 11.2 + 2.4) * 0.025)) / 0.075, 2));
  const ribbonB = Math.exp(-Math.pow((y - (0.54 + Math.sin(x * 3.9 + 3.2) * 0.06 + Math.sin(x * 8.3 + 0.7) * 0.022)) / 0.05, 2));
  const ribbonNoise = fbm(x * 3.4 + 4.1, y * 2.2 + 1.7, 41, 2);
  const aurora = clamp01((ribbonA * 0.62 + ribbonB * 0.55) * (0.25 + 0.75 * ribbonNoise) * (0.15 + 0.85 * side) * scene.auroraStrength);
  color = mix(color, scene.auroraA, aurora);
  const cool = clamp01(ribbonB * side * smoothstep(0.55, 0.85, ribbonNoise) * 0.22 * scene.auroraStrength);
  color = mix(color, scene.auroraB, cool);

  const nx = x * 4.4;
  const n1 = fbm(nx + 1.7, y * 3.3 + 0.4, 7, 4);
  const n2 = fbm(x * 8.6 + 4.2, y * 6.4 + 2.1, 17, 3);
  const billow = 1 - Math.abs(2 * fbm(nx * 0.9 + 5.1, y * 3.1 + 1.8, 23, 3) - 1);
  const n3 = fbm(x * 15.5 + 0.3, y * 12.5 + 5.2, 29, 2);
  const bottom = smoothstep(0.34, 1.04, y);
  const sideLift = Math.pow(Math.abs(x - 0.5) * 2, 2.6) * smoothstep(0.18, 0.74, y);
  const field = n1 * 0.46 + billow * 0.28 + n2 * 0.17 + n3 * 0.09 + bottom * 0.38 + sideLift * 0.27;
  const mask = smoothstep(0.745, 0.875, field);
  if (mask > 0.003) {
    const density = clamp01((field - 0.68) / 0.4);
    const shade = clamp01(density * 0.82 + billow * 0.24 + n2 * 0.2 - y * 0.32 + 0.1);
    const ramp = scene.cloudRamp;
    const index = clamp01(shade) * (ramp.length - 1);
    const low = Math.floor(index);
    const high = Math.min(ramp.length - 1, low + 1);
    let cloud = mix(ramp[low]!, ramp[high]!, index - low);
    cloud = mix(cloud, scene.cloudShadow, smoothstep(0.78, 1, y) * 0.24 * (1 - density));
    color = mix(color, cloud, mask);
  }
  return color;
}

function dither(color: Rgb, palette: Rgb[], threshold: number): Rgb {
  let first = 0;
  let second = 0;
  let firstDistance = Number.POSITIVE_INFINITY;
  let secondDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < palette.length; i += 1) {
    const p = palette[i]!;
    const dr = color[0] - p[0];
    const dg = color[1] - p[1];
    const db = color[2] - p[2];
    const distance = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
    if (distance < firstDistance) {
      secondDistance = firstDistance;
      second = first;
      firstDistance = distance;
      first = i;
    } else if (distance < secondDistance) {
      secondDistance = distance;
      second = i;
    }
  }
  const p1 = palette[first]!;
  const p2 = palette[second]!;
  const vr = p2[0] - p1[0];
  const vg = p2[1] - p1[1];
  const vb = p2[2] - p1[2];
  const wr = color[0] - p1[0];
  const wg = color[1] - p1[1];
  const wb = color[2] - p1[2];
  const denom = vr * vr * 0.3 + vg * vg * 0.59 + vb * vb * 0.11;
  const t = denom > 0 ? clamp01((wr * vr * 0.3 + wg * vg * 0.59 + wb * vb * 0.11) / denom) : 0;
  return t > threshold ? p2 : p1;
}

function paint(canvas: HTMLCanvasElement) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const cell = Math.max(2.2, rect.width / 820);
  const width = Math.max(2, Math.ceil(rect.width / cell));
  const height = Math.max(2, Math.ceil(rect.height / cell));
  const theme: Theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  if (canvas.width === width && canvas.height === height && canvas.dataset.theme === theme) return;
  canvas.width = width;
  canvas.height = height;
  canvas.dataset.theme = theme;

  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(width, height);
  const palette = PALETTES[theme];
  for (let py = 0; py < height; py += 1) {
    const y = py / (height - 1);
    const bayerRow = BAYER8[py & 7]!;
    for (let px = 0; px < width; px += 1) {
      const x = px / (width - 1);
      const rgb = dither(sceneColor(x, y, theme), palette, bayerRow[px & 7]!);
      const offset = (py * width + px) * 4;
      image.data[offset] = rgb[0];
      image.data[offset + 1] = rgb[1];
      image.data[offset + 2] = rgb[2];
      image.data[offset + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
}

export function DitheredSky() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        paint(canvas);
      });
    };

    schedule();
    const themeObserver = new MutationObserver(schedule);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(schedule);
      resizeObserver.observe(canvas);
    } else {
      window.addEventListener('resize', schedule);
    }

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      themeObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, []);

  return <canvas ref={ref} className={s.sky} aria-hidden="true" />;
}
