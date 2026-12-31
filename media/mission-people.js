/* Claude Control — Agent Office: the people.
   Rigged characters (Microsoft Rocketbox, MIT — see media/people/LICENSE) that
   share one skeleton and one set of motion-captured clips. This file loads them,
   clones one per seat, blends the clips, puts the hands on the keyboard and
   walks them across the room. It knows nothing about sessions: mission.js says
   where someone sits, what they are doing and where to go. */
(function (root) {
  root.CCPeople = function (THREE, base) {
    const BONES = {
      head: 'Bip01_Head',
      L: ['Bip01_L_UpperArm', 'Bip01_L_Forearm', 'Bip01_L_Hand'],
      R: ['Bip01_R_UpperArm', 'Bip01_R_Forearm', 'Bip01_R_Hand'],
    };
    const WALK_SPEED = 1.25; // m/s — matches the stride of the walk clip
    const FADE = 0.4;

    // ---- assets: each model and the clips are fetched once ----------------------
    const models = new Map();
    let clipsP = null;
    const get = async (f) => {
      const r = await fetch(base + f);
      if (!r.ok) throw new Error(f + ' ' + r.status);
      return r;
    };
    function clips() {
      if (!clipsP) {
        clipsP = Promise.all([get('clips.json').then((r) => r.json()), get('clips.bin').then((r) => r.arrayBuffer())]).then(
          ([list, buf]) => {
            const bin = new Int16Array(buf);
            const out = {};
            for (const c of list) {
              const tracks = c.tracks.map(([bone, prop, n, off]) => {
                const size = prop === 'p' ? 3 : 4;
                const k = (prop === 'p' ? 200 : 1) / 32767;
                const v = new Float32Array(n * size);
                for (let i = 0; i < v.length; i++) v[i] = bin[off + i] * k;
                const t = new Float32Array(n);
                for (let i = 1; i < n; i++) t[i] = (i / (n - 1)) * c.dur;
                return prop === 'p'
                  ? new THREE.VectorKeyframeTrack(bone + '.position', t, v)
                  : new THREE.QuaternionKeyframeTrack(bone + '.quaternion', t, v);
              });
              out[c.name] = new THREE.AnimationClip(c.name, c.dur, tracks);
            }
            return out;
          }
        );
      }
      return clipsP;
    }
    function model(i) {
      if (!models.has(i)) {
        models.set(
          i,
          new THREE.GLTFLoader().loadAsync(base + 'p' + i + '.glb').then((g) => {
            g.scene.traverse((m) => {
              if (!m.isMesh) return;
              m.castShadow = true;
              m.receiveShadow = true;
              // The bind-pose bounds say nothing about where a walking body is.
              m.frustumCulled = false;
              for (const tex of [m.material.map, m.material.normalMap]) if (tex) tex.anisotropy = 4;
            });
            return g.scene;
          })
        );
      }
      return models.get(i);
    }

    // ---- two-bone IK ------------------------------------------------------------
    const v = Array.from({ length: 6 }, () => new THREE.Vector3());
    const q = Array.from({ length: 4 }, () => new THREE.Quaternion());
    // Rotate a bone by a world-space quaternion, scaled by `w`.
    function turn(bone, world, w) {
      bone.parent.getWorldQuaternion(q[2]);
      q[3].copy(q[2]).invert().multiply(world).multiply(q[2]).multiply(bone.quaternion);
      bone.quaternion.slerp(q[3], w);
      bone.updateMatrixWorld(true);
    }
    function reach(arm, target, w) {
      const [up, fore, hand] = arm;
      const [a, b, c, d, ax] = v;
      a.setFromMatrixPosition(up.matrixWorld);
      b.setFromMatrixPosition(fore.matrixWorld);
      c.setFromMatrixPosition(hand.matrixWorld);
      const l1 = a.distanceTo(b);
      const l2 = b.distanceTo(c);
      const want = THREE.MathUtils.clamp(a.distanceTo(target), Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.005);
      // Elbow: open or close it to the angle that gives the right reach.
      const cos = (x) => Math.acos(THREE.MathUtils.clamp(x, -1, 1));
      const cur = cos((l1 * l1 + l2 * l2 - a.distanceToSquared(c)) / (2 * l1 * l2));
      const goal = cos((l1 * l1 + l2 * l2 - want * want) / (2 * l1 * l2));
      ax.copy(b).sub(a).cross(d.copy(c).sub(b));
      if (ax.lengthSq() < 1e-8) return;
      turn(fore, q[0].setFromAxisAngle(ax.normalize(), cur - goal), w);
      // Shoulder: aim the whole arm at the target.
      c.setFromMatrixPosition(hand.matrixWorld);
      turn(up, q[0].setFromUnitVectors(c.sub(a).normalize(), d.copy(target).sub(a).normalize()), w);
    }

    // ---- one person -------------------------------------------------------------
    const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    async function create(cast, scale, props) {
      const [src, lib] = await Promise.all([model(cast), clips()]);
      const body = THREE.cloneSkinned(src);
      const g = new THREE.Group();
      body.scale.multiplyScalar(0.01 * (scale || 1));
      g.add(body);
      const sex = cast < 5 ? 'f_' : 'm_';
      const mixer = new THREE.AnimationMixer(body);
      const bone = (n) => body.getObjectByName(n);
      const head = bone(BONES.head);
      const arms = { L: BONES.L.map(bone), R: BONES.R.map(bone) };
      const fingers = { L: [], R: [] };
      body.traverse((b) => {
        const m = /^Bip01_([LR])_Finger([1-4])$/.exec(b.name);
        if (m) fingers[m[1]].push(b);
      });
      // The mixer skips a bone whose clip value did not change, so whatever is added
      // on top of the clip must be undone before the next update or it piles up.
      const posed = [...arms.L, ...arms.R, ...fingers.L, ...fingers.R].map((b) => ({ b, q: b.quaternion.clone() }));
      const actions = {};
      let playing = '';
      const h = {
        root: g, head, state: 'seat', pos: new THREE.Vector3(), heading: 0, trip: null, k: 0, ik: 0, fresh: true, seed: Math.random() * 10,
      };

      function play(name) {
        if (playing === name) return;
        const next = actions[name] || (actions[name] = mixer.clipAction(lib[sex + name]));
        next.reset().setEffectiveWeight(1);
        // Two people in one clip must not breathe in step.
        next.time = name === 'wave' ? 0 : (h.seed * 3.7) % next.getClip().duration;
        next.play();
        if (playing) next.crossFadeFrom(actions[playing], FADE, false);
        playing = name;
      }

      // Go somewhere on foot: `out` and `back` are waypoint lists. On arrival the
      // person faces `face`, plays `act` for `stay` seconds, then returns.
      h.go = (trip) => {
        if (h.trip || !trip.out.length) return false;
        h.trip = { i: 0, phase: 'out', left: trip.stay || 3, ...trip };
        return true;
      };
      // Already up and resting somewhere: get up from there and go here instead.
      h.divert = (trip) => {
        if (!h.trip || h.trip.phase !== 'there' || !trip.out.length) return false;
        h.trip.next = trip;
        h.trip.onEnd = null;
        h.trip.left = 0;
        return true;
      };
      h.recall = () => {
        if (h.trip) h.trip.next = null;
        if (h.trip && h.trip.phase === 'down') (h.trip.phase = 'rise'), (h.trip.k = 1 - h.trip.k);
        else if (h.trip && h.trip.phase === 'there' && h.trip.seat) h.trip.left = 0;
        else if (h.trip && h.trip.phase !== 'back' && h.trip.phase !== 'rise') {
          h.trip.phase = 'back';
          h.trip.i = 0;
          // From wherever they are: skip the waypoints already behind them.
          let best = Infinity;
          h.trip.back.forEach((p, i) => {
            const d = Math.hypot(p.x - h.pos.x, p.z - h.pos.z);
            if (d < best) {
              best = d;
              h.trip.i = i;
            }
          });
        }
      };
      // Walk out for good: `done` runs at the door.
      h.leave = (path, done) => {
        h.state = 'up';
        h.fresh = false;
        h.trip = { i: 0, phase: 'back', out: [], back: path, left: 0, onEnd: done };
      };
      h.enter = (path) => {
        // Walk in from the door: a trip that only has its way back.
        h.state = 'up';
        h.fresh = false;
        h.pos.set(path[0].x, 0, path[0].z);
        h.trip = { i: 0, phase: 'back', out: [], back: path, left: 0 };
      };

      function walk(points, dt) {
        const T = h.trip;
        const p = points[T.i];
        if (!p) return true;
        const dx = p.x - h.pos.x;
        const dz = p.z - h.pos.z;
        const dist = Math.hypot(dx, dz);
        const stepLen = WALK_SPEED * dt;
        if (dist <= stepLen + 0.02) {
          T.i++;
          return T.i >= points.length;
        }
        const want = Math.atan2(dx, dz);
        const off = angle(want - h.heading);
        h.heading += THREE.MathUtils.clamp(off, -7 * dt, 7 * dt);
        // Slow down through a sharp turn instead of sliding sideways.
        const v2 = stepLen * Math.max(0.15, Math.cos(Math.min(Math.PI / 2, Math.abs(off))));
        h.pos.x += (dx / dist) * v2;
        h.pos.z += (dz / dist) * v2;
        play('walk');
        return false;
      }
      const face = (to, dt) => {
        h.heading += angle(to - h.heading) * (1 - Math.exp(-6 * dt));
      };

      // c: { seat:{x,z,heading}, exit:{x,z}, pose, look, hands:{L,R}, busy, calm }
      h.update = (dt, t, c) => {
        const up = c.pose === 'waiting' || !!h.trip;
        if (h.fresh) {
          h.fresh = false;
          h.state = up ? 'up' : 'seat';
          h.pos.set(up ? c.exit.x : c.seat.x, 0, up ? c.exit.z : c.seat.z);
          h.heading = c.seat.heading;
        }
        if (h.state === 'seat' && up) (h.state = 'rise'), (h.k = 0);
        if (h.state === 'up' && !up) (h.state = 'sit'), (h.k = 0);
        if (h.state === 'rise' || h.state === 'sit') {
          h.k = Math.min(1, h.k + dt / 0.75);
          const e = h.k * h.k * (3 - 2 * h.k);
          const w = h.state === 'rise' ? e : 1 - e;
          h.pos.set(c.seat.x + (c.exit.x - c.seat.x) * w, 0, c.seat.z + (c.exit.z - c.seat.z) * w);
          face(c.seat.heading, dt);
          play(h.state === 'rise' ? 'stand' : c.pose === 'idle' ? 'relax' : 'table');
          if (h.k >= 1) h.state = h.state === 'rise' ? 'up' : 'seat';
        } else if (h.state === 'seat') {
          h.pos.set(c.seat.x, 0, c.seat.z);
          h.heading = c.seat.heading;
          play(c.pose === 'idle' ? 'relax' : 'table');
        } else if (h.trip) {
          const T = h.trip;
          if (T.phase === 'out') {
            if (walk(T.out, dt)) {
              T.phase = T.seat ? 'down' : 'there';
              T.k = 0;
              T.from = { x: h.pos.x, z: h.pos.z };
              if (T.onArrive) T.onArrive();
            }
          } else if (T.phase === 'down' || T.phase === 'rise') {
            // Onto the sofa and off it again.
            T.k = Math.min(1, T.k + dt / 0.9);
            const e = T.k * T.k * (3 - 2 * T.k);
            const w = T.phase === 'down' ? e : 1 - e;
            h.pos.set(T.from.x + (T.seat.x - T.from.x) * w, 0, T.from.z + (T.seat.z - T.from.z) * w);
            face(T.seat.heading, dt);
            play(T.phase === 'down' ? 'relax' : 'stand');
            if (T.k >= 1) {
              T.phase = T.phase === 'down' ? 'there' : 'back';
              T.i = 0;
            }
          } else if (T.phase === 'there') {
            T.left -= dt;
            if (T.face) face(Math.atan2(T.face.x - h.pos.x, T.face.z - h.pos.z), dt);
            play(T.seat ? T.act || 'relax' : T.act === 'drink' || T.act === 'read' ? 'stand' : T.act || 'stand');
            if (T.left <= 0) {
              T.phase = T.seat ? 'rise' : 'back';
              T.k = 0;
              T.i = 0;
            }
          } else if (T.next) {
            h.trip = { i: 0, phase: 'out', left: T.next.stay || 3, ...T.next };
          } else if (walk(T.back, dt)) {
            h.trip = null;
            if (T.onEnd) T.onEnd();
          }
        } else {
          // Standing by the desk, waiting for you: looks at the camera and waves.
          h.pos.x += (c.exit.x - h.pos.x) * (1 - Math.exp(-6 * dt));
          h.pos.z += (c.exit.z - h.pos.z) * (1 - Math.exp(-6 * dt));
          face(Math.atan2(c.look.x - h.pos.x, c.look.z - h.pos.z), dt);
          const w = (t + h.seed) % 9;
          play(!c.calm && w < lib[sex + 'wave'].duration - FADE ? 'wave' : 'stand');
        }
        g.position.set(h.pos.x, 0, h.pos.z);
        g.rotation.y = h.heading;
        for (const x of posed) x.b.quaternion.copy(x.q);
        mixer.update(c.calm ? dt * 0.4 : dt);
        for (const x of posed) x.q.copy(x.b.quaternion);

        h.hold(dt);
        // Both hands under a box, on the way there.
        if (h.load) {
          g.updateMatrixWorld(true);
          const fx = Math.sin(h.heading);
          const fz = Math.cos(h.heading);
          for (const [side, r] of [['L', -0.17], ['R', 0.17]]) reach(arms[side], v[5].set(h.pos.x + fx * 0.32 - fz * r, 1.02, h.pos.z + fz * 0.32 + fx * r), 1);
          h.load.position.set(h.pos.x + fx * 0.38, 1.1, h.pos.z + fz * 0.38);
          h.load.rotation.y = h.heading;
        }
        // A hand out over the game table, to where the piece goes.
        const to = h.trip && h.trip.phase === 'there' ? h.trip.reach : null;
        if (to) h.aim = to;
        h.arm = (h.arm || 0) + ((to ? 1 : 0) - (h.arm || 0)) * (1 - Math.exp(-7 * dt));
        if (h.aim && h.arm > 0.01) {
          g.updateMatrixWorld(true);
          reach(arms.R, v[5].copy(h.aim), h.arm);
        }
        // Hands on the keys, once seated.
        const lent = h.trip && h.trip.phase === 'there' && h.trip.seat ? h.trip.hands : null; // a borrowed laptop
        if (lent) h.keys = lent;
        const hands = lent || (h.state === 'seat' && c.hands) || (h.trip && h.keys) || c.hands;
        if (!h.trip) h.keys = null;
        const goal = lent || (h.state === 'seat' && c.hands) ? 1 : 0;
        h.ik += (goal - h.ik) * (1 - Math.exp(-6 * dt));
        if (h.ik > 0.01 && hands) {
          g.updateMatrixWorld(true);
          for (const side of ['L', 'R']) {
            const ph = side === 'L' ? 0 : 1.7;
            const tap = (c.busy || lent) && !c.calm ? 1 : 0;
            v[5].copy(hands[side]);
            v[5].y += tap * 0.006 * Math.sin(t * 9 + ph + h.seed);
            v[5].x += tap * 0.012 * Math.sin(t * 2.3 + ph * 2 + h.seed);
            reach(arms[side], v[5], h.ik);
            fingers[side].forEach((f, i) => {
              f.rotateZ(tap * h.ik * 0.22 * Math.max(0, Math.sin(t * 13 + i * 2.1 + ph * 3 + h.seed)));
            });
          }
        }
      };
      // Something in the right hand. A cup is filled at the tap and taken to the
      // mouth twice; a book is held open at chest height.
      let held = null;
      h.hold = (dt) => {
        const T = h.trip;
        const want = T && T.phase === 'there' && T.left > 0.5 ? { drink: props.cup, read: props.book }[T.act] : null;
        if (want && !held) held = want;
        h.grip = (h.grip || 0) + ((want && want === held ? 1 : 0) - (h.grip || 0)) * (1 - Math.exp(-5 * dt));
        if (!held) return;
        held.visible = h.grip > 0.3;
        if (h.grip < 0.02) return void (held = null);
        g.updateMatrixWorld(true);
        if (want) h.heldFor = T.stay - T.left;
        const fx = Math.sin(h.heading);
        const fz = Math.cos(h.heading);
        // A point `f` ahead of the person and `r` to their right.
        const at = (f, r, y) => v[5].set(h.pos.x + fx * f - fz * r, y, h.pos.z + fz * f + fx * r);
        let tip = 0;
        if (held === props.cup) {
          const s = h.heldFor || 0;
          tip = s < 2 ? 0 : Math.max(0, Math.sin(((s - 2) / 2.2) * Math.PI)) ** 0.6;
          const y = head.getWorldPosition(v[4]).y - 0.03;
          at(0.36 + (0.2 - 0.36) * tip, 0.12 + (0.04 - 0.12) * tip, 1.02 + (y - 1.02) * tip);
        } else at(0.34, 0.08, 1.2);
        reach(arms.R, v[5], h.grip);
        arms.R[2].getWorldPosition(held.position);
        held.position.x += fx * 0.06;
        held.position.z += fz * 0.06;
        held.position.y += 0.03;
        held.rotation.set(0, h.heading, 0);
        held.rotateX(held === props.cup ? -tip * 0.7 : 0.9);
      };
      h.dispose = () => {
        props.cup.removeFromParent();
        props.book.removeFromParent();
        mixer.stopAllAction();
        mixer.uncacheRoot(body);
        // Geometry, materials and textures belong to the shared model.
        body.traverse((m) => {
          if (m.isSkinnedMesh) m.skeleton.dispose();
        });
        g.removeFromParent();
      };
      return h;
    }
    // ---- pets ---------------------------------------------------------------------
    // One animated fox in three coats. It keeps to its spot by the desk and trots
    // after its person when they get up; `route` gives it a way around furniture.
    const COATS = { fox: '', grey: 'grayscale(1) brightness(0.8) contrast(1.15)', snow: 'grayscale(1) brightness(1.75)' };
    const coats = new Map();
    let foxP = null;
    async function pet(coat) {
      if (!foxP) foxP = new THREE.GLTFLoader().loadAsync(base + 'fox.glb');
      const src = await foxP;
      const body = THREE.cloneSkinned(src.scene);
      if (!coats.has(coat)) {
        let m = null;
        src.scene.traverse((x) => (m = x.isMesh ? x.material : m));
        const mat = m.clone();
        mat.roughness = 0.95;
        mat.metalness = 0;
        const img = mat.map.image;
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext('2d');
        if (COATS[coat]) ctx.filter = COATS[coat];
        ctx.drawImage(img, 0, 0);
        const t = new THREE.CanvasTexture(c);
        t.flipY = false;
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        mat.map = t;
        coats.set(coat, mat);
      }
      body.traverse((x) => {
        if (!x.isMesh) return;
        x.material = coats.get(coat);
        x.castShadow = x.receiveShadow = true;
        x.frustumCulled = false;
      });
      body.scale.setScalar(0.0042);
      const g = new THREE.Group();
      g.add(body);
      const mixer = new THREE.AnimationMixer(body);
      const act = {};
      for (const c of src.animations) act[c.name] = mixer.clipAction(c);
      let on = '';
      const play = (n) => {
        if (on === n) return;
        act[n].reset().play();
        if (on) act[n].crossFadeFrom(act[on], 0.3, false);
        on = n;
      };
      const p = { root: g, coat, path: [], goal: null, fresh: true, heading: Math.random() * 6 };
      // A happy lap around where it is, when stroked.
      p.lap = (route) => {
        const o = { x: g.position.x, z: g.position.z };
        const ring = [];
        for (let i = 1; i <= 5; i++) ring.push({ x: o.x + Math.sin(i * 1.257) * 0.9, z: o.z + (1 - Math.cos(i * 1.257)) * 0.9 });
        let from = o;
        const way = [];
        for (const to of ring) {
          const leg = route(from, to).slice(1);
          way.push(...leg);
          if (leg.length) from = leg[leg.length - 1];
        }
        p.path = way;
      };
      p.update = (dt, goal, route) => {
        if (p.fresh) {
          g.position.set(goal.x, 0, goal.z);
          p.fresh = false;
        }
        // A new way is worked out only when the goal has really moved.
        if (!p.goal || Math.hypot(goal.x - p.goal.x, goal.z - p.goal.z) > 0.6) {
          p.goal = { x: goal.x, z: goal.z };
          p.path = Math.hypot(goal.x - g.position.x, goal.z - g.position.z) > 0.4 ? route({ x: g.position.x, z: g.position.z }, goal) : [];
        }
        const to = p.path[0];
        if (to) {
          const dx = to.x - g.position.x;
          const dz = to.z - g.position.z;
          const d = Math.hypot(dx, dz);
          const far = d + (p.path.length - 1) > 2.4;
          const step = (far ? 2.2 : 1.05) * dt;
          if (d <= step + 0.02) p.path.shift();
          else {
            g.position.x += (dx / d) * step;
            g.position.z += (dz / d) * step;
          }
          p.heading += angle(Math.atan2(dx, dz) - p.heading) * (1 - Math.exp(-8 * dt));
          play(far ? 'Run' : 'Walk');
        } else play('Survey');
        g.rotation.y = p.heading;
        mixer.update(dt);
      };
      p.dispose = () => {
        mixer.stopAllAction();
        mixer.uncacheRoot(body);
        body.traverse((x) => {
          if (x.isSkinnedMesh) x.skeleton.dispose();
        });
        g.removeFromParent();
      };
      return p;
    }
    return { create, pet };
  };
})(window);
