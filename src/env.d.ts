// Type helpers for non-TS assets imported by wrangler bundler

declare module "*.wasm" {
  const mod: WebAssembly.Module;
  export default mod;
}

declare module "*.ttf" {
  const buf: ArrayBuffer;
  export default buf;
}
