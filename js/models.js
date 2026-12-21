// Every file the app needs to work offline, with sizes for download progress.
export const TK_FILES = {
  backbone: ['backbone0.bin', 'backbone1.bin', 'backbone2.bin'],
  scorer: 'scorer.bin',
  consts: ['windows', 'freq2mels', 'vel0_w', 'vel0_b', 'vel3_w', 'vel3_b', 'of0_w', 'of0_b', 'of3_w', 'of3_b'],
};
export const MODEL_FILES = [
  ...TK_FILES.backbone.map(f => 'models/transkun/' + f), 'models/transkun/' + TK_FILES.scorer,
  ...TK_FILES.consts.map(f => `models/transkun/${f}.bin`),
  'models/basicpitch/model.json', 'models/basicpitch/group1-shard1of1.bin',
  'vendor/ort/ort-wasm-simd-threaded.wasm', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort.wasm.min.mjs',
  'vendor/basicpitch.min.mjs',
];
export const MODEL_BYTES = 70_000_000; // approximate total, for progress
