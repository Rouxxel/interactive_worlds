// @types/d3-contour imports @types/d3-array, whose `blurImage` signature names the DOM's ImageData.
// tsconfig.node.json has no DOM lib (and skipLibCheck is false), so declare the subset of the DOM
// interface that signature needs. tools/trace never uses ImageData itself.
interface ImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}
