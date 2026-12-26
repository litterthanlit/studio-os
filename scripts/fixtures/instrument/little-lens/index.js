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
