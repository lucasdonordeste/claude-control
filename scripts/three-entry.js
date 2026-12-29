// The slice of three.js the Mission Control scene uses, bundled into one IIFE
// (media/vendor/three.min.js) so the webview loads it with a nonce like every
// other script and the extension stays build-free at runtime.
// Rebuild with `npm run vendor:three` after bumping the `three` devDependency.
export {
  WebGLRenderer, Scene, PerspectiveCamera, Color, Fog, FogExp2, Vector2, Vector3, Clock,
  Group, Mesh, Points, Line, LineLoop, LineSegments, Sprite, SpriteMaterial,
  BufferGeometry, BufferAttribute, Float32BufferAttribute,
  IcosahedronGeometry, SphereGeometry, TorusGeometry, RingGeometry, CylinderGeometry, OctahedronGeometry,
  MeshBasicMaterial, MeshStandardMaterial, MeshPhysicalMaterial, PointsMaterial, LineBasicMaterial, LineDashedMaterial,
  AmbientLight, PointLight, DirectionalLight, HemisphereLight,
  CanvasTexture, Raycaster, Timer, MathUtils, AdditiveBlending, DoubleSide, SRGBColorSpace, ACESFilmicToneMapping,
  EllipseCurve, QuadraticBezierCurve3,
} from 'three';
export { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
export { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
export { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
export { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
export { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
