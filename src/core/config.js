// World-wide constants. Sun is low and warm: long tree shadows across the trails.
import { MAP } from '../maps/current.js';
export const WORLD_SIZE = MAP.size;
const [az, el] = MAP.theme.sun;
export const SUN_DIR = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)]; // from ground toward the sun
export const SUN_COLOR = MAP.theme.sunColor;
export const SEED = 1093;
export const QUALITY = {
  low:    { id: 0, name: 'low',    pixelRatio: 0.75, shadow: 1024, cascades: 2, grass: 0.25, trees: 0.5, volumetric: 0, reflection: 0.25, taa: true, mblur: false, ao: false, viewDist: 1800 },
  medium: { id: 1, name: 'medium', pixelRatio: 1.0,  shadow: 1536, cascades: 3, grass: 0.55, trees: 0.8, volumetric: 16, reflection: 0.35, taa: true, mblur: true, ao: true, viewDist: 2800 },
  high:   { id: 2, name: 'high',   pixelRatio: 1.25, shadow: 2048, cascades: 3, grass: 1.0,  trees: 1.0, volumetric: 28, reflection: 0.5,  taa: true, mblur: true, ao: true, viewDist: 4000 },
};
