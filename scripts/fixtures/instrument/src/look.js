export const SPREAD = 0.62;
export const HALF = SPREAD / 2;
export const sway = { reach: 0.1, rate: 0.4 };
export const PAINT = [
  { ink: "#ff5a1f", ground: "#101430" },
];
export const DOT = { scale: 1.2 };

export class Lens {
  constructor(reach) {
    this.reach = reach;
    this.aspect = 1;
    this.scale = [1, 1];
    this.steps = 0;
    this.updateScale();
  }
  updateScale() {
    this.scale[0] = this.reach / this.aspect;
    this.scale[1] = this.reach;
  }
  update() {
    this.steps += 1;
  }
}
