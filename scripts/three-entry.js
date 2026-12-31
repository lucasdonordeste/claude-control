// three.js for the Agent Office, bundled into one IIFE (media/vendor/three.min.js)
// so the webview loads it with a nonce like every other script and the
// extension stays build-free at runtime. The whole core is exported — it is one
// module, so naming a subset saved almost nothing — plus the addons the scene uses.
// Rebuild with `npm run vendor:three` after bumping the `three` devDependency.
export * from 'three';
export { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
export { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
export { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
export { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
export { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
export { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
export { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
export { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
// The live tuning panel (G in the office): exposure, light, environment, fog, bloom.
export { GUI } from 'lil-gui';
// The people: rigged GLB characters, cloned per desk.
export { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
export { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
