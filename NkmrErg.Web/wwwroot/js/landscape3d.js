import * as THREE from './three/three.module.min.js';

const ENVIRONMENTS = {
    alpine: {
        skyTop: 0x2563eb,
        skyBottom: 0xbae6fd,
        fogColor: 0xc7e6fb,
        sunColor: 0xfffbeb,
        ambientColor: 0xe0f2fe,
        ambientIntensity: 0.78,
        dirColor: 0xfff7ed,
        dirIntensity: 1.05,
        groundLow: 0x4d9a4a,
        groundMid: 0x6b7280,
        groundHigh: 0xf1f5f9,
        mountainColor: 0x64748b,
        mountainPeak: 0xf8fafc,
        trunkColor: 0x5c4033,
        foliageColor: 0x1f6f3b,
        rockColor: 0x788291,
        roadColor: 0x2b313b,
        dashColor: 0xf8fafc,
        cloudColor: 0xffffff,
        isDesert: false
    },
    sunset: {
        skyTop: 0x1e1b4b,
        skyBottom: 0xfb923c,
        fogColor: 0xf59e6c,
        sunColor: 0xfdba74,
        ambientColor: 0xfde68a,
        ambientIntensity: 0.68,
        dirColor: 0xfb923c,
        dirIntensity: 1.1,
        groundLow: 0x4b6b3c,
        groundMid: 0x7c5e54,
        groundHigh: 0xfda4af,
        mountainColor: 0x4c3a4f,
        mountainPeak: 0xfb923c,
        trunkColor: 0x3f2a21,
        foliageColor: 0x264a35,
        rockColor: 0x6d5852,
        roadColor: 0x26262b,
        dashColor: 0xfef3c7,
        cloudColor: 0xfed7aa,
        isDesert: false
    },
    desert: {
        skyTop: 0x0284c7,
        skyBottom: 0xfde68a,
        fogColor: 0xf6d8a2,
        sunColor: 0xfef08a,
        ambientColor: 0xfef3c7,
        ambientIntensity: 0.85,
        dirColor: 0xfffbeb,
        dirIntensity: 1.15,
        groundLow: 0xd99b52,
        groundMid: 0xb4532a,
        groundHigh: 0xe7a968,
        mountainColor: 0x9a4826,
        mountainPeak: 0xd97742,
        trunkColor: 0x3f7d44,
        foliageColor: 0x4d8b55,
        rockColor: 0xa1522b,
        roadColor: 0x33353b,
        dashColor: 0xfef9c3,
        cloudColor: 0xfffbeb,
        isDesert: true
    }
};

function getQualityPreset(qualityKey) {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    const key = (qualityKey || 'auto').toLowerCase();
    if (key === 'eco') {
        return {
            maxDpr: 1.0,
            antialias: false,
            roadSegments: 64,
            treeCount: 44,
            rockCount: 22,
            postCount: 24,
            dashCount: 38,
            cloudCount: 8
        };
    }
    if (key === 'high') {
        return {
            maxDpr: 2.0,
            antialias: true,
            roadSegments: 100,
            treeCount: 124,
            rockCount: 52,
            postCount: 44,
            dashCount: 44,
            cloudCount: 16
        };
    }
    // auto
    return {
        maxDpr: isMobile ? 1.25 : 1.75,
        antialias: !isMobile,
        roadSegments: 84,
        treeCount: 84,
        rockCount: 36,
        postCount: 36,
        dashCount: 42,
        cloudCount: 12
    };
}

function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

function hash01(index, salt) {
    const x = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453123;
    return x - Math.floor(x);
}

function rawCurveX(s) {
    return Math.sin(s * 0.0085) * 18 + Math.sin(s * 0.019 + 1.2) * 7;
}

function rawCurveSlope(s) {
    return 18 * 0.0085 * Math.cos(s * 0.0085) + 7 * 0.019 * Math.cos(s * 0.019 + 1.2);
}

function ratioToSlopePct(ratio) {
    const r = clamp(ratio || 0.72, 0.4, 1.8);
    const delta = r - 0.72;
    if (delta <= 0) {
        return clamp(delta * 14, -5.0, 0);
    }
    return clamp(delta * 20 + Math.pow(delta, 1.65) * 18, 0, 22.0);
}

function ratioToGrade(ratio) {
    // Forte exagération verticale (4.3x) pour un ressenti visuel de mur très marqué sur les gros efforts
    return clamp((ratioToSlopePct(ratio) / 100) * 4.3, -0.22, 0.95);
}

export function createLandscapeEngine(containerEl, initialOptions, onFatalWebGLError) {
    const opts = {
        environment: (initialOptions?.environment || initialOptions?.Environment || 'alpine').toLowerCase(),
        quality: (initialOptions?.quality || initialOptions?.Quality || 'auto').toLowerCase(),
        cameraMode: (initialOptions?.cameraMode || initialOptions?.CameraMode || 'chase').toLowerCase()
    };

    const preset = getQualityPreset(opts.quality);
    const env = ENVIRONMENTS[opts.environment] || ENVIRONMENTS.alpine;

    // Dimensions de la route rendue (mètres)
    const Z_BACK = -24;
    const Z_FRONT = 220;
    const N = preset.roadSegments;
    const SLICE_COUNT = N + 1;
    const ROAD_HALF_W = 3.6;
    const SHOULDER_HALF_W = 3.98;
    const TERRAIN_OFFSETS = [0, 3.8, 12, 26, 52, 86, 128]; // 7 colonnes => 6 bandes par côté

    // Vérification création WebGLRenderer
    let renderer;
    try {
        renderer = new THREE.WebGLRenderer({
            antialias: preset.antialias,
            powerPreference: 'high-performance',
            alpha: false,
            stencil: false
        });
    } catch (err) {
        if (typeof onFatalWebGLError === 'function') {
            onFatalWebGLError(err);
        }
        throw err;
    }

    const rectInit = containerEl.getBoundingClientRect();
    const initW = Math.max(16, Math.floor(rectInit.width || window.innerWidth));
    const initH = Math.max(16, Math.floor(rectInit.height || window.innerHeight));
    const dpr = Math.min(window.devicePixelRatio || 1, preset.maxDpr);

    renderer.setPixelRatio(dpr);
    renderer.setSize(initW, initH, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    const canvas = renderer.domElement;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    containerEl.innerHTML = '';
    containerEl.appendChild(canvas);

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(env.fogColor, 0.0038);
    scene.background = new THREE.Color(env.skyBottom);

    const camera = new THREE.PerspectiveCamera(58, initW / initH, 0.25, 460);
    camera.position.set(0, 2.5, -5.5);

    // État dynamique simulation
    const state = {
        speedKmh: 0,
        cadence: 0,
        targetRatio: 0.75,
        power: 0,
        isRunning: false,
        zoneColor: '#1FAEE0',
        targetWatts: 0,
        remainingSeconds: 999,
        nextRatio: 0.75,
        nextZoneColor: '#1FAEE0',
        upcomingSteps: []
    };

    let smoothSpeedKmh = 0;
    let smoothGrade = 0;
    let smoothCadence = 0;
    let worldDistance = 0;
    let crankAngle = 0;
    let wheelAngle = 0;
    let disposed = false;
    let isPageHidden = document.hidden;
    let animId = null;
    let lastTime = performance.now();

    // Lumières
    const hemiLight = new THREE.HemisphereLight(env.ambientColor, env.groundLow, env.ambientIntensity);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(env.dirColor, env.dirIntensity);
    dirLight.position.set(45, 80, 60);
    scene.add(dirLight);

    // --- 1. SKYDOME + SOLEIL ---
    const skyGeo = new THREE.SphereGeometry(360, 20, 12);
    const skyPos = skyGeo.attributes.position;
    const skyColors = new Float32Array(skyPos.count * 3);
    skyGeo.setAttribute('color', new THREE.BufferAttribute(skyColors, 3));
    const skyMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.BackSide,
        fog: false,
        depthWrite: false
    });
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    scene.add(skyMesh);

    const sunGeo = new THREE.CircleGeometry(18, 20);
    const sunMat = new THREE.MeshBasicMaterial({ color: env.sunColor, fog: false, depthWrite: false });
    const sunMesh = new THREE.Mesh(sunGeo, sunMat);
    sunMesh.position.set(55, 68, 270);
    sunMesh.lookAt(0, 0, 0);
    scene.add(sunMesh);

    function updateSkyColors(currentEnv) {
        const topC = new THREE.Color(currentEnv.skyTop);
        const botC = new THREE.Color(currentEnv.skyBottom);
        const tmp = new THREE.Color();
        for (let i = 0; i < skyPos.count; i++) {
            const y = skyPos.getY(i);
            const t = clamp((y + 20) / 260, 0, 1);
            tmp.copy(botC).lerp(topC, Math.pow(t, 0.72));
            skyColors[i * 3] = tmp.r;
            skyColors[i * 3 + 1] = tmp.g;
            skyColors[i * 3 + 2] = tmp.b;
        }
        skyGeo.attributes.color.needsUpdate = true;
        sunMat.color.setHex(currentEnv.sunColor);
        sunMesh.position.y = opts.environment === 'sunset' ? 32 : 75;
        sunMesh.lookAt(camera.position);
    }
    updateSkyColors(env);

    // --- 2. MONTAGNES D'HORIZON LOINTAINES ---
    const mountainGroup = new THREE.Group();
    const mountainMeshes = [];
    const mountainMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
    const mountainRingCount = 26;
    for (let i = 0; i < mountainRingCount; i++) {
        const angle = (i / mountainRingCount) * Math.PI * 2;
        const dist = 245 + hash01(i, 1) * 38;
        const h = 42 + hash01(i, 2) * 58;
        const r = 30 + hash01(i, 3) * 26;
        const coneGeo = new THREE.ConeGeometry(r, h, 5);
        const cPos = coneGeo.attributes.position;
        const cols = new Float32Array(cPos.count * 3);
        coneGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        const m = new THREE.Mesh(coneGeo, mountainMat);
        m.position.set(Math.cos(angle) * dist, h * 0.36 - 12, Math.sin(angle) * dist);
        m.rotation.y = hash01(i, 4) * Math.PI;
        mountainGroup.add(m);
        mountainMeshes.push(m);
    }
    scene.add(mountainGroup);

    function updateMountainColors(currentEnv) {
        const baseC = new THREE.Color(currentEnv.mountainColor);
        const peakC = new THREE.Color(currentEnv.mountainPeak);
        const tmp = new THREE.Color();
        for (const m of mountainMeshes) {
            const pos = m.geometry.attributes.position;
            const col = m.geometry.attributes.color;
            for (let i = 0; i < pos.count; i++) {
                const y = pos.getY(i);
                const t = y > 4 ? 1 : (y > -6 ? 0.35 : 0);
                tmp.copy(baseC).lerp(peakC, t);
                col.setXYZ(i, tmp.r, tmp.g, tmp.b);
            }
            col.needsUpdate = true;
        }
    }
    updateMountainColors(env);

    // --- 3. ROUTE DYNAMIQUE (ASPHALTE + BORDURES DE ZONE) ---
    // 4 colonnes par tranche : [-SHOULDER, -ROAD, +ROAD, +SHOULDER]
    const roadVertCount = SLICE_COUNT * 4;
    const roadPositions = new Float32Array(roadVertCount * 3);
    const roadColors = new Float32Array(roadVertCount * 3);
    const roadIndices = [];
    for (let i = 0; i < N; i++) {
        const row = i * 4;
        const next = (i + 1) * 4;
        for (let c = 0; c < 3; c++) {
            const a = row + c;
            const b = row + c + 1;
            const d = next + c;
            const e = next + c + 1;
            roadIndices.push(a, d, b, b, d, e);
        }
    }
    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.BufferAttribute(roadPositions, 3));
    roadGeo.setAttribute('color', new THREE.BufferAttribute(roadColors, 3));
    roadGeo.setIndex(roadIndices);
    const roadMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.frustumCulled = false;
    scene.add(roadMesh);

    // --- 4. TERRAIN LATÉRAL GAUCHE & DROIT ---
    function createTerrainSide() {
        const colsPerRow = TERRAIN_OFFSETS.length;
        const vertCount = SLICE_COUNT * colsPerRow;
        const pos = new Float32Array(vertCount * 3);
        const col = new Float32Array(vertCount * 3);
        const idx = [];
        for (let i = 0; i < N; i++) {
            const r0 = i * colsPerRow;
            const r1 = (i + 1) * colsPerRow;
            for (let c = 0; c < colsPerRow - 1; c++) {
                const a = r0 + c;
                const b = r0 + c + 1;
                const d = r1 + c;
                const e = r1 + c + 1;
                idx.push(a, d, b, b, d, e);
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setIndex(idx);
        const mat = new THREE.MeshLambertMaterial({
            vertexColors: true,
            flatShading: true,
            side: THREE.DoubleSide
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.frustumCulled = false;
        scene.add(mesh);
        return { mesh, geo, pos, col, colsPerRow };
    }
    const leftTerrain = createTerrainSide();
    const rightTerrain = createTerrainSide();

    // --- 5. DÉCORS INSTANCIÉS (INSTANCED MESH) ---
    // 5a. Pointillés centraux sur la route
    const dashGeo = new THREE.BoxGeometry(0.18, 0.025, 2.3);
    const dashMat = new THREE.MeshBasicMaterial({ color: env.dashColor });
    const dashInst = new THREE.InstancedMesh(dashGeo, dashMat, preset.dashCount);
    dashInst.frustumCulled = false;
    scene.add(dashInst);

    // 5b. Bornes kilométriques de bord de route
    const postGeo = new THREE.BoxGeometry(0.16, 0.78, 0.16);
    const postMat = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
    const postInst = new THREE.InstancedMesh(postGeo, postMat, preset.postCount);
    postInst.frustumCulled = false;
    scene.add(postInst);

    // 5c. Arbres / Sapins / Cactus (2 InstancedMesh : troncs + feuillage)
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.25, 1.8, 5);
    trunkGeo.translate(0, 0.9, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: env.trunkColor, flatShading: true });
    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, preset.treeCount);
    trunkInst.frustumCulled = false;
    scene.add(trunkInst);

    const foliageGeo = new THREE.ConeGeometry(1.55, 4.4, 6);
    foliageGeo.translate(0, 3.6, 0);
    const foliageMat = new THREE.MeshLambertMaterial({ color: env.foliageColor, flatShading: true });
    const foliageInst = new THREE.InstancedMesh(foliageGeo, foliageMat, preset.treeCount);
    foliageInst.frustumCulled = false;
    scene.add(foliageInst);

    // 5d. Rochers low-poly
    const rockGeo = new THREE.DodecahedronGeometry(1.1, 0);
    const rockMat = new THREE.MeshLambertMaterial({ color: env.rockColor, flatShading: true });
    const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, preset.rockCount);
    rockInst.frustumCulled = false;
    scene.add(rockInst);

    // 5e. Nuages low-poly
    const cloudGeo = new THREE.DodecahedronGeometry(1.0, 0);
    const cloudMat = new THREE.MeshLambertMaterial({
        color: env.cloudColor,
        flatShading: true,
        transparent: true,
        opacity: 0.9
    });
    const cloudInst = new THREE.InstancedMesh(cloudGeo, cloudMat, preset.cloudCount);
    cloudInst.frustumCulled = false;
    scene.add(cloudInst);

    const cloudData = [];
    for (let i = 0; i < preset.cloudCount; i++) {
        cloudData.push({
            x: (hash01(i, 10) - 0.5) * 260,
            y: 36 + hash01(i, 11) * 28,
            z: -10 + hash01(i, 12) * 240,
            sx: 6 + hash01(i, 13) * 11,
            sy: 2.2 + hash01(i, 14) * 2.4,
            sz: 4 + hash01(i, 15) * 7,
            speed: 0.8 + hash01(i, 16) * 1.4
        });
    }

    // --- 6. PORTIQUE 3D DE FIN DE PALIER (ARCHE ZONE SUIVANTE) ---
    const gateGroup = new THREE.Group();
    const pillarGeo = new THREE.BoxGeometry(0.38, 4.9, 0.38);
    const pillarMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
    leftPillar.position.set(-4.35, 2.45, 0);
    const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
    rightPillar.position.set(4.35, 2.45, 0);

    const beamGeo = new THREE.BoxGeometry(9.3, 0.55, 0.48);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0x1FAEE0 });
    const gateBeam = new THREE.Mesh(beamGeo, beamMat);
    gateBeam.position.set(0, 4.85, 0);

    const curtainGeo = new THREE.PlaneGeometry(8.3, 4.5);
    const curtainMat = new THREE.MeshBasicMaterial({
        color: 0x1FAEE0,
        transparent: true,
        opacity: 0.24,
        side: THREE.DoubleSide,
        depthWrite: false
    });
    const gateCurtain = new THREE.Mesh(curtainGeo, curtainMat);
    gateCurtain.position.set(0, 2.35, 0);

    gateGroup.add(leftPillar, rightPillar, gateBeam, gateCurtain);
    gateGroup.visible = false;
    scene.add(gateGroup);

    // --- 7. CYCLISTE + VÉLO 3D LOW-POLY ANIMÉ ---
    const cyclistRoot = new THREE.Group();
    const bikeLeanGroup = new THREE.Group();
    cyclistRoot.add(bikeLeanGroup);

    // Ombre blob (zéro coût shader)
    const shadowGeo = new THREE.CircleGeometry(0.75, 16);
    shadowGeo.rotateX(-Math.PI / 2);
    shadowGeo.scale(0.55, 1, 1.45);
    const shadowMat = new THREE.MeshBasicMaterial({
        color: 0x000000,
        transparent: true,
        opacity: 0.34,
        depthWrite: false
    });
    const blobShadow = new THREE.Mesh(shadowGeo, shadowMat);
    blobShadow.position.set(0, 0.03, 0);
    cyclistRoot.add(blobShadow);

    const tireMat = new THREE.MeshLambertMaterial({ color: 0x111827 });
    const rimMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
    const frameMat = new THREE.MeshLambertMaterial({ color: 0xf97316 });
    const skinMat = new THREE.MeshLambertMaterial({ color: 0xf1c29b });
    const shortsMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const jerseyMat = new THREE.MeshLambertMaterial({ color: 0x1FAEE0 });
    const helmetMat = new THREE.MeshLambertMaterial({ color: 0xf8fafc });

    function makeWheel() {
        const g = new THREE.Group();
        const tire = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.032, 6, 18), tireMat);
        tire.rotation.y = Math.PI / 2;
        const rim = new THREE.Mesh(new THREE.TorusGeometry(0.305, 0.016, 5, 18), rimMat);
        rim.rotation.y = Math.PI / 2;
        const spokeGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.6, 4);
        const s1 = new THREE.Mesh(spokeGeo, rimMat);
        const s2 = new THREE.Mesh(spokeGeo, rimMat);
        s2.rotation.x = Math.PI / 2;
        g.add(tire, rim, s1, s2);
        return g;
    }

    const rearWheel = makeWheel();
    rearWheel.position.set(0, 0.34, -0.52);
    const frontWheel = makeWheel();
    frontWheel.position.set(0, 0.34, 0.56);
    bikeLeanGroup.add(rearWheel, frontWheel);

    function addTube(parent, p1, p2, radius, mat) {
        const v1 = new THREE.Vector3(...p1);
        const v2 = new THREE.Vector3(...p2);
        const dist = v1.distanceTo(v2);
        const geo = new THREE.CylinderGeometry(radius, radius, dist, 6);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.copy(v1).add(v2).multiplyScalar(0.5);
        mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v2.clone().sub(v1).normalize());
        parent.add(mesh);
        return mesh;
    }

    // Cadre vélo (plan YZ)
    addTube(bikeLeanGroup, [0, 0.34, -0.52], [0, 0.30, -0.04], 0.022, frameMat); // bases
    addTube(bikeLeanGroup, [0, 0.34, -0.52], [0, 0.80, -0.18], 0.018, frameMat); // haubans
    addTube(bikeLeanGroup, [0, 0.30, -0.04], [0, 0.94, -0.22], 0.024, frameMat); // tube selle
    addTube(bikeLeanGroup, [0, 0.30, -0.04], [0, 0.82, 0.38], 0.026, frameMat);  // tube diagonal
    addTube(bikeLeanGroup, [0, 0.80, -0.18], [0, 0.86, 0.37], 0.022, frameMat);  // tube horizontal
    addTube(bikeLeanGroup, [0, 0.34, 0.56], [0, 0.92, 0.36], 0.022, frameMat);   // fourche
    // Cintre
    addTube(bikeLeanGroup, [0, 0.92, 0.36], [0, 0.96, 0.45], 0.018, tireMat);
    addTube(bikeLeanGroup, [-0.21, 0.95, 0.46], [0.21, 0.95, 0.46], 0.016, tireMat);
    // Selle
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.05, 0.25), tireMat);
    saddle.position.set(0, 0.97, -0.23);
    bikeLeanGroup.add(saddle);

    // Pédalier
    const crankCenter = new THREE.Vector3(0, 0.30, -0.04);
    const crankGroup = new THREE.Group();
    crankGroup.position.copy(crankCenter);
    bikeLeanGroup.add(crankGroup);

    const crankRadius = 0.175;
    const crankArmGeo = new THREE.BoxGeometry(0.025, crankRadius, 0.03);
    const leftArm = new THREE.Mesh(crankArmGeo, rimMat);
    leftArm.position.set(-0.08, crankRadius * 0.5, 0);
    const rightArm = new THREE.Mesh(crankArmGeo, rimMat);
    rightArm.position.set(0.08, -crankRadius * 0.5, 0);
    crankGroup.add(leftArm, rightArm);

    // Corps du cycliste
    const riderGroup = new THREE.Group();
    bikeLeanGroup.add(riderGroup);

    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.16, 0.22), shortsMat);
    pelvis.position.set(0, 1.07, -0.22);
    riderGroup.add(pelvis);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.48, 0.20), jerseyMat);
    torso.position.set(0, 1.29, -0.02);
    torso.rotation.x = 0.92;
    riderGroup.add(torso);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.105, 10, 8), skinMat);
    head.position.set(0, 1.50, 0.24);
    riderGroup.add(head);

    const helmet = new THREE.Mesh(new THREE.ConeGeometry(0.125, 0.24, 8), helmetMat);
    helmet.rotation.x = -Math.PI * 0.62;
    helmet.position.set(0, 1.54, 0.20);
    riderGroup.add(helmet);

    // Bras vers le cintre
    addTube(riderGroup, [-0.17, 1.38, 0.14], [-0.20, 0.97, 0.45], 0.042, skinMat);
    addTube(riderGroup, [0.17, 1.38, 0.14], [0.20, 0.97, 0.45], 0.042, skinMat);

    // Jambes articulées (cuisse + mollet)
    function makeLimbSegment(len, rTop, rBot, mat) {
        const geo = new THREE.CylinderGeometry(rTop, rBot, len, 7);
        geo.translate(0, -len / 2, 0);
        return new THREE.Mesh(geo, mat);
    }
    const THIGH_LEN = 0.43;
    const SHIN_LEN = 0.43;
    const leftThigh = makeLimbSegment(THIGH_LEN, 0.068, 0.052, shortsMat);
    const leftShin = makeLimbSegment(SHIN_LEN, 0.048, 0.035, skinMat);
    const rightThigh = makeLimbSegment(THIGH_LEN, 0.068, 0.052, shortsMat);
    const rightShin = makeLimbSegment(SHIN_LEN, 0.048, 0.035, skinMat);
    const shoeGeo = new THREE.BoxGeometry(0.085, 0.06, 0.20);
    const leftShoe = new THREE.Mesh(shoeGeo, helmetMat);
    const rightShoe = new THREE.Mesh(shoeGeo, helmetMat);
    riderGroup.add(leftThigh, leftShin, rightThigh, rightShin, leftShoe, rightShoe);

    scene.add(cyclistRoot);

    function positionLimb(hipX, hipY, hipZ, footX, footY, footZ, thigh, shin, shoe) {
        const dy = footY - hipY;
        const dz = footZ - hipZ;
        const dist = clamp(Math.hypot(dy, dz), 0.12, THIGH_LEN + SHIN_LEN - 0.01);
        const angleToFoot = Math.atan2(dz, -dy);
        const cosAlpha = clamp((THIGH_LEN * THIGH_LEN + dist * dist - SHIN_LEN * SHIN_LEN) / (2 * THIGH_LEN * dist), -1, 1);
        const alpha = Math.acos(cosAlpha);
        // Genou pointe vers l'avant (+Z)
        const thighAngle = angleToFoot + alpha;
        const kneeY = hipY - Math.cos(thighAngle) * THIGH_LEN;
        const kneeZ = hipZ + Math.sin(thighAngle) * THIGH_LEN;

        thigh.position.set(hipX, hipY, hipZ);
        thigh.rotation.x = -thighAngle;

        const shinAngle = Math.atan2(footZ - kneeZ, -(footY - kneeY));
        shin.position.set(hipX, kneeY, kneeZ);
        shin.rotation.x = -shinAngle;

        shoe.position.set(footX, footY + 0.02, footZ + 0.04);
    }

    // --- TABLEAUX PRÉ-ALLOUÉS POUR LE PROFIL DE ROUTE ---
    const sliceD = new Float32Array(SLICE_COUNT);
    const sliceX = new Float32Array(SLICE_COUNT);
    const sliceY = new Float32Array(SLICE_COUNT);
    const sliceRawGrade = new Float32Array(SLICE_COUNT);
    const sliceSmoothGrade = new Float32Array(SLICE_COUNT);
    const sliceZoneR = new Float32Array(SLICE_COUNT);
    const sliceZoneG = new Float32Array(SLICE_COUNT);
    const sliceZoneB = new Float32Array(SLICE_COUNT);

    // Trouve l'indice de tranche le plus proche de d = 0
    let zeroIdx = 0;
    let bestAbsD = Infinity;
    for (let i = 0; i < SLICE_COUNT; i++) {
        const d = Z_BACK + (Z_FRONT - Z_BACK) * (i / N);
        sliceD[i] = d;
        if (Math.abs(d) < bestAbsD) {
            bestAbsD = Math.abs(d);
            zeroIdx = i;
        }
    }

    const tmpZoneColor = new THREE.Color();
    const tmpRoadColor = new THREE.Color();
    const tmpBorderColor = new THREE.Color();
    const tmpGroundLow = new THREE.Color();
    const tmpGroundMid = new THREE.Color();
    const tmpGroundHigh = new THREE.Color();
    const tmpTerrainColor = new THREE.Color();
    const dummyObj = new THREE.Object3D();
    dummyObj.rotation.order = 'YXZ';

    function sampleWorkoutAtDistance(d, refSpeedMs) {
        if (d <= 0 || !state.upcomingSteps || state.upcomingSteps.length === 0) {
            tmpZoneColor.set(state.zoneColor || '#1FAEE0');
            return {
                grade: ratioToGrade(state.targetRatio),
                r: tmpZoneColor.r,
                g: tmpZoneColor.g,
                b: tmpZoneColor.b
            };
        }

        let tAhead = d / Math.max(refSpeedMs, 6.5);
        for (let k = 0; k < state.upcomingSteps.length; k++) {
            const st = state.upcomingSteps[k];
            const dur = Math.max(st.durationSec || 1, 1);
            if (tAhead <= dur || k === state.upcomingSteps.length - 1) {
                const p = clamp(tAhead / dur, 0, 1);
                const sR = st.startRatio ?? state.targetRatio;
                const eR = st.endRatio ?? sR;
                const ratio = sR + (eR - sR) * p;
                tmpZoneColor.set(st.colorHex || state.zoneColor || '#1FAEE0');
                return {
                    grade: ratioToGrade(ratio),
                    r: tmpZoneColor.r,
                    g: tmpZoneColor.g,
                    b: tmpZoneColor.b
                };
            }
            tAhead -= dur;
        }

        tmpZoneColor.set(state.zoneColor || '#1FAEE0');
        return {
            grade: ratioToGrade(state.targetRatio),
            r: tmpZoneColor.r,
            g: tmpZoneColor.g,
            b: tmpZoneColor.b
        };
    }

    function terrainHeightOffset(worldS, absLat, side) {
        if (absLat < 0.05) return 0;
        const currentEnv = ENVIRONMENTS[opts.environment] || ENVIRONMENTS.alpine;
        const ridge1 = Math.sin(worldS * 0.022 + side * 1.4) * 0.5 + 0.5;
        const ridge2 = Math.cos(worldS * 0.047 - side * 2.1 + absLat * 0.05) * 0.5 + 0.5;

        if (currentEnv.isDesert) {
            // Mesas et dunes douces
            if (absLat < 5) return -0.15;
            const mesaBase = Math.max(0, (absLat - 12) * 0.24);
            const plateau = Math.min(18, Math.floor((ridge1 * 2.5 + 0.4) * mesaBase * 0.35) * 2.6);
            return -0.2 + plateau + ridge2 * 1.1;
        }

        // Vallée alpine : léger fossé puis coteaux et montagnes latérales
        if (absLat < 4.5) return -0.18;
        const slopeRise = Math.pow(Math.max(0, absLat - 4.5) * 0.045, 1.35) * 6.5;
        const undulation = (ridge1 * 0.65 + ridge2 * 0.35) * Math.min(26, absLat * 0.28);
        return -0.25 + slopeRise + undulation;
    }

    function sampleRoadTransformAt(d) {
        // Interpolation linéaire sur sliceD/sliceX/sliceY
        const t = clamp((d - Z_BACK) / (Z_FRONT - Z_BACK), 0, 1) * N;
        const idx = Math.min(N - 1, Math.floor(t));
        const frac = t - idx;
        const x = sliceX[idx] + (sliceX[idx + 1] - sliceX[idx]) * frac;
        const y = sliceY[idx] + (sliceY[idx + 1] - sliceY[idx]) * frac;
        const dx = sliceX[idx + 1] - sliceX[idx];
        const dy = sliceY[idx + 1] - sliceY[idx];
        const dz = sliceD[idx + 1] - sliceD[idx];
        return { x, y, dx, dy, dz };
    }

    function updateRoadAndTerrainGeometry(refSpeedMs) {
        const currentEnv = ENVIRONMENTS[opts.environment] || ENVIRONMENTS.alpine;
        const curve0 = rawCurveX(worldDistance);
        const slope0 = rawCurveSlope(worldDistance);

        // 1. Calcul X, pente brute et couleur de zone pour chaque tranche
        for (let i = 0; i < SLICE_COUNT; i++) {
            const d = sliceD[i];
            const worldS = worldDistance + d;
            sliceX[i] = (rawCurveX(worldS) - curve0) - d * slope0;

            const sample = sampleWorkoutAtDistance(d, refSpeedMs);
            sliceRawGrade[i] = sample.grade;
            sliceZoneR[i] = sample.r;
            sliceZoneG[i] = sample.g;
            sliceZoneB[i] = sample.b;
        }

        // 2. Lissage de la pente (moyenne glissante fenêtre 5)
        for (let i = 0; i < SLICE_COUNT; i++) {
            let sum = 0;
            let cnt = 0;
            for (let k = -2; k <= 2; k++) {
                const idx = clamp(i + k, 0, N);
                sum += sliceRawGrade[idx];
                cnt++;
            }
            sliceSmoothGrade[i] = sum / cnt;
        }

        // 3. Intégration de la hauteur Y autour de zeroIdx (d = 0 => y = 0)
        sliceY[zeroIdx] = -sliceD[zeroIdx] * sliceSmoothGrade[zeroIdx];
        for (let i = zeroIdx + 1; i < SLICE_COUNT; i++) {
            const ds = sliceD[i] - sliceD[i - 1];
            const gAvg = 0.5 * (sliceSmoothGrade[i] + sliceSmoothGrade[i - 1]);
            sliceY[i] = sliceY[i - 1] + ds * gAvg;
        }
        for (let i = zeroIdx - 1; i >= 0; i--) {
            const ds = sliceD[i + 1] - sliceD[i];
            const gAvg = 0.5 * (sliceSmoothGrade[i] + sliceSmoothGrade[i + 1]);
            sliceY[i] = sliceY[i + 1] - ds * gAvg;
        }

        // 4. Mise à jour du mesh de route (4 colonnes : -SHOULDER, -ROAD, +ROAD, +SHOULDER)
        tmpRoadColor.setHex(currentEnv.roadColor);
        for (let i = 0; i < SLICE_COUNT; i++) {
            const d = sliceD[i];
            const cx = sliceX[i];
            const cy = sliceY[i];
            const prevIdx = Math.max(0, i - 1);
            const nextIdx = Math.min(N, i + 1);
            const tx = sliceX[nextIdx] - sliceX[prevIdx];
            const tz = sliceD[nextIdx] - sliceD[prevIdx];
            const len = Math.hypot(tx, tz) || 1;
            // Normale latérale dans le plan XZ : (tz/len, 0, -tx/len)
            const nx = tz / len;
            const nz = -tx / len;

            tmpBorderColor.setRGB(sliceZoneR[i], sliceZoneG[i], sliceZoneB[i]);

            const offsets = [-SHOULDER_HALF_W, -ROAD_HALF_W, ROAD_HALF_W, SHOULDER_HALF_W];
            for (let c = 0; c < 4; c++) {
                const vIdx = (i * 4 + c) * 3;
                const off = offsets[c];
                roadPositions[vIdx] = cx + nx * off;
                roadPositions[vIdx + 1] = cy;
                roadPositions[vIdx + 2] = d + nz * off;

                if (c === 0 || c === 3) {
                    roadColors[vIdx] = tmpBorderColor.r;
                    roadColors[vIdx + 1] = tmpBorderColor.g;
                    roadColors[vIdx + 2] = tmpBorderColor.b;
                } else {
                    roadColors[vIdx] = tmpRoadColor.r;
                    roadColors[vIdx + 1] = tmpRoadColor.g;
                    roadColors[vIdx + 2] = tmpRoadColor.b;
                }
            }
        }
        roadGeo.attributes.position.needsUpdate = true;
        roadGeo.attributes.color.needsUpdate = true;
        roadGeo.computeVertexNormals();

        // 5. Mise à jour du terrain gauche & droit
        tmpGroundLow.setHex(currentEnv.groundLow);
        tmpGroundMid.setHex(currentEnv.groundMid);
        tmpGroundHigh.setHex(currentEnv.groundHigh);

        const colsPerRow = TERRAIN_OFFSETS.length;
        for (let i = 0; i < SLICE_COUNT; i++) {
            const d = sliceD[i];
            const worldS = worldDistance + d;
            const cx = sliceX[i];
            const cy = sliceY[i];
            const prevIdx = Math.max(0, i - 1);
            const nextIdx = Math.min(N, i + 1);
            const tx = sliceX[nextIdx] - sliceX[prevIdx];
            const tz = sliceD[nextIdx] - sliceD[prevIdx];
            const len = Math.hypot(tx, tz) || 1;
            const nx = tz / len;
            const nz = -tx / len;

            for (let c = 0; c < colsPerRow; c++) {
                const lat = TERRAIN_OFFSETS[c];
                const totalLat = SHOULDER_HALF_W + lat;

                // Gauche (side = -1)
                const hL = terrainHeightOffset(worldS, lat, -1);
                const vL = (i * colsPerRow + c) * 3;
                // Inversion ordre colonnes pour gauche afin de garder face vers le haut
                const cL = colsPerRow - 1 - c;
                const vLIdx = (i * colsPerRow + cL) * 3;
                leftTerrain.pos[vLIdx] = cx - nx * totalLat;
                leftTerrain.pos[vLIdx + 1] = cy + hL;
                leftTerrain.pos[vLIdx + 2] = d - nz * totalLat;

                if (hL > 18) {
                    tmpTerrainColor.copy(tmpGroundMid).lerp(tmpGroundHigh, clamp((hL - 18) / 14, 0, 1));
                } else {
                    tmpTerrainColor.copy(tmpGroundLow).lerp(tmpGroundMid, clamp((hL - 3) / 14, 0, 1));
                }
                leftTerrain.col[vLIdx] = tmpTerrainColor.r;
                leftTerrain.col[vLIdx + 1] = tmpTerrainColor.g;
                leftTerrain.col[vLIdx + 2] = tmpTerrainColor.b;

                // Droite (side = +1)
                const hR = terrainHeightOffset(worldS, lat, 1);
                rightTerrain.pos[vL] = cx + nx * totalLat;
                rightTerrain.pos[vL + 1] = cy + hR;
                rightTerrain.pos[vL + 2] = d + nz * totalLat;

                if (hR > 18) {
                    tmpTerrainColor.copy(tmpGroundMid).lerp(tmpGroundHigh, clamp((hR - 18) / 14, 0, 1));
                } else {
                    tmpTerrainColor.copy(tmpGroundLow).lerp(tmpGroundMid, clamp((hR - 3) / 14, 0, 1));
                }
                rightTerrain.col[vL] = tmpTerrainColor.r;
                rightTerrain.col[vL + 1] = tmpTerrainColor.g;
                rightTerrain.col[vL + 2] = tmpTerrainColor.b;
            }
        }
        leftTerrain.geo.attributes.position.needsUpdate = true;
        leftTerrain.geo.attributes.color.needsUpdate = true;
        leftTerrain.geo.computeVertexNormals();
        rightTerrain.geo.attributes.position.needsUpdate = true;
        rightTerrain.geo.attributes.color.needsUpdate = true;
        rightTerrain.geo.computeVertexNormals();
    }

    function updateInstancedScenery(dt) {
        const currentEnv = ENVIRONMENTS[opts.environment] || ENVIRONMENTS.alpine;

        // 1. Pointillés centraux tous les 6 mètres
        const dashSpacing = 6;
        const firstDashSlot = Math.floor((worldDistance + Z_BACK) / dashSpacing);
        for (let i = 0; i < preset.dashCount; i++) {
            const slot = firstDashSlot + i;
            const d = slot * dashSpacing - worldDistance;
            if (d < Z_BACK || d > Z_FRONT) {
                dummyObj.scale.set(0, 0, 0);
            } else {
                const tr = sampleRoadTransformAt(d);
                dummyObj.position.set(tr.x, tr.y + 0.03, d);
                dummyObj.rotation.set(-Math.atan2(tr.dy, tr.dz), Math.atan2(tr.dx, tr.dz), 0);
                dummyObj.scale.set(1, 1, 1);
            }
            dummyObj.updateMatrix();
            dashInst.setMatrixAt(i, dummyObj.matrix);
        }
        dashInst.instanceMatrix.needsUpdate = true;

        // 2. Bornes de bord de route (alternance gauche / droite)
        const postSpacing = 14;
        const firstPostSlot = Math.floor((worldDistance + Z_BACK) / postSpacing);
        for (let i = 0; i < preset.postCount; i++) {
            const slot = firstPostSlot + i;
            const d = slot * postSpacing - worldDistance;
            if (d < Z_BACK || d > Z_FRONT) {
                dummyObj.scale.set(0, 0, 0);
            } else {
                const tr = sampleRoadTransformAt(d);
                const side = (slot % 2 === 0) ? 1 : -1;
                const len = Math.hypot(tr.dx, tr.dz) || 1;
                const nx = tr.dz / len;
                const nz = -tr.dx / len;
                dummyObj.position.set(tr.x + nx * side * 4.25, tr.y + 0.36, d + nz * side * 4.25);
                dummyObj.rotation.set(0, Math.atan2(tr.dx, tr.dz), 0);
                dummyObj.scale.set(1, 1, 1);
            }
            dummyObj.updateMatrix();
            postInst.setMatrixAt(i, dummyObj.matrix);
        }
        postInst.instanceMatrix.needsUpdate = true;

        // 3. Arbres / Cactus
        const treeSpacing = (Z_FRONT - Z_BACK) / preset.treeCount;
        const firstTreeSlot = Math.floor((worldDistance + Z_BACK) / treeSpacing);
        for (let i = 0; i < preset.treeCount; i++) {
            const slot = firstTreeSlot + i;
            const jitterS = (hash01(slot, 20) - 0.5) * treeSpacing * 0.75;
            const d = slot * treeSpacing + jitterS - worldDistance;
            if (d < Z_BACK || d > Z_FRONT) {
                dummyObj.scale.set(0, 0, 0);
                dummyObj.updateMatrix();
                trunkInst.setMatrixAt(i, dummyObj.matrix);
                foliageInst.setMatrixAt(i, dummyObj.matrix);
                continue;
            }
            const side = hash01(slot, 21) > 0.5 ? 1 : -1;
            const lat = 4.2 + hash01(slot, 22) * 52;
            const totalLat = SHOULDER_HALF_W + lat;
            const tr = sampleRoadTransformAt(d);
            const len = Math.hypot(tr.dx, tr.dz) || 1;
            const nx = tr.dz / len;
            const nz = -tr.dx / len;
            const hOff = terrainHeightOffset(worldDistance + d, lat, side);
            const scale = currentEnv.isDesert
                ? 0.55 + hash01(slot, 23) * 0.65
                : 0.75 + hash01(slot, 23) * 1.15;

            dummyObj.position.set(tr.x + nx * side * totalLat, tr.y + hOff - 0.1, d + nz * side * totalLat);
            dummyObj.rotation.set(0, hash01(slot, 24) * Math.PI * 2, 0);
            if (currentEnv.isDesert) {
                // Cactus fin sans grand cône
                dummyObj.scale.set(scale * 0.9, scale * 1.15, scale * 0.9);
                dummyObj.updateMatrix();
                trunkInst.setMatrixAt(i, dummyObj.matrix);
                dummyObj.scale.set(scale * 0.25, scale * 0.45, scale * 0.25);
                dummyObj.updateMatrix();
                foliageInst.setMatrixAt(i, dummyObj.matrix);
            } else {
                dummyObj.scale.set(scale, scale, scale);
                dummyObj.updateMatrix();
                trunkInst.setMatrixAt(i, dummyObj.matrix);
                foliageInst.setMatrixAt(i, dummyObj.matrix);
            }
        }
        trunkInst.instanceMatrix.needsUpdate = true;
        foliageInst.instanceMatrix.needsUpdate = true;

        // 4. Rochers low-poly
        const rockSpacing = (Z_FRONT - Z_BACK) / preset.rockCount;
        const firstRockSlot = Math.floor((worldDistance + Z_BACK) / rockSpacing);
        for (let i = 0; i < preset.rockCount; i++) {
            const slot = firstRockSlot + i;
            const d = slot * rockSpacing + (hash01(slot, 30) - 0.5) * rockSpacing * 0.7 - worldDistance;
            if (d < Z_BACK || d > Z_FRONT) {
                dummyObj.scale.set(0, 0, 0);
            } else {
                const side = hash01(slot, 31) > 0.5 ? 1 : -1;
                const lat = 2.6 + hash01(slot, 32) * 38;
                const totalLat = SHOULDER_HALF_W + lat;
                const tr = sampleRoadTransformAt(d);
                const len = Math.hypot(tr.dx, tr.dz) || 1;
                const nx = tr.dz / len;
                const nz = -tr.dx / len;
                const hOff = terrainHeightOffset(worldDistance + d, lat, side);
                const sx = 0.7 + hash01(slot, 33) * 1.9;
                const sy = 0.5 + hash01(slot, 34) * 1.4;
                const sz = 0.7 + hash01(slot, 35) * 1.8;
                dummyObj.position.set(tr.x + nx * side * totalLat, tr.y + hOff + sy * 0.25, d + nz * side * totalLat);
                dummyObj.rotation.set(hash01(slot, 36), hash01(slot, 37) * Math.PI, 0);
                dummyObj.scale.set(sx, sy, sz);
            }
            dummyObj.updateMatrix();
            rockInst.setMatrixAt(i, dummyObj.matrix);
        }
        rockInst.instanceMatrix.needsUpdate = true;

        // 5. Nuages
        for (let i = 0; i < preset.cloudCount; i++) {
            const c = cloudData[i];
            c.x += c.speed * dt;
            if (c.x > 140) c.x = -140;
            dummyObj.position.set(c.x, c.y + camera.position.y * 0.35, c.z);
            dummyObj.rotation.set(0, i * 0.4, 0);
            dummyObj.scale.set(c.sx, c.sy, c.sz);
            dummyObj.updateMatrix();
            cloudInst.setMatrixAt(i, dummyObj.matrix);
        }
        cloudInst.instanceMatrix.needsUpdate = true;
    }

    function updateGate(refSpeedMs, now) {
        const rem = state.remainingSeconds;
        const dGate = rem * Math.max(refSpeedMs, 6.5);
        if (rem > 0 && dGate > 0.4 && dGate < Z_FRONT - 12 && state.upcomingSteps.length > 1) {
            gateGroup.visible = true;
            const tr = sampleRoadTransformAt(dGate);
            gateGroup.position.set(tr.x, tr.y, dGate);
            gateGroup.rotation.set(0, Math.atan2(tr.dx, tr.dz), 0);

            const nextCol = state.nextZoneColor || '#37BF7C';
            beamMat.color.set(nextCol);
            curtainMat.color.set(nextCol);

            if (rem <= 5 && state.isRunning) {
                curtainMat.opacity = 0.22 + 0.22 * (0.5 + 0.5 * Math.sin(now * 0.014));
            } else {
                curtainMat.opacity = 0.24;
            }
        } else {
            gateGroup.visible = false;
        }
    }

    function updateCyclistAndCamera(dt) {
        const localGrade = sliceSmoothGrade[zeroIdx];
        smoothGrade += (localGrade - smoothGrade) * Math.min(dt * 4.5, 1);

        const targetCad = state.isRunning
            ? (state.cadence > 0 ? state.cadence : (smoothSpeedKmh > 2 ? 78 : 0))
            : 0;
        smoothCadence += (targetCad - smoothCadence) * Math.min(dt * 5.0, 1);

        // Rotation roues & pédalier
        const ds = (smoothSpeedKmh / 3.6) * dt;
        wheelAngle += ds / 0.34;
        rearWheel.rotation.x = wheelAngle;
        frontWheel.rotation.x = wheelAngle;

        if (smoothCadence > 1) {
            crankAngle += (smoothCadence / 60) * Math.PI * 2 * dt;
        }
        crankGroup.rotation.x = crankAngle;

        // Orientation du vélo selon la pente locale
        const riderRoad = sampleRoadTransformAt(0);
        cyclistRoot.position.set(riderRoad.x, riderRoad.y, 0);
        cyclistRoot.rotation.x = -Math.atan(smoothGrade);

        // Maillot aux couleurs de la zone d'effort
        jerseyMat.color.set(state.zoneColor || '#1FAEE0');

        // Cycliste assis (pas de mouvement en danseuse)
        bikeLeanGroup.rotation.z = 0;

        // Cinématique 2-segments des jambes
        const hipY = 1.04;
        const hipZ = -0.22;
        // Pédale gauche (+angle) et droite (+angle + PI)
        const lFootY = crankCenter.y + Math.cos(crankAngle) * crankRadius;
        const lFootZ = crankCenter.z + Math.sin(crankAngle) * crankRadius;
        const rFootY = crankCenter.y + Math.cos(crankAngle + Math.PI) * crankRadius;
        const rFootZ = crankCenter.z + Math.sin(crankAngle + Math.PI) * crankRadius;

        positionLimb(-0.11, hipY, hipZ, -0.11, lFootY, lFootZ, leftThigh, leftShin, leftShoe);
        positionLimb(0.11, hipY, hipZ, 0.11, rFootY, rFootZ, rightThigh, rightShin, rightShoe);

        // Caméra : en montée, on garde une inclinaison caméra modérée pour envoyer le point de fuite très haut dans l'écran
        const climbT = clamp(smoothGrade / 0.90, 0, 1);
        const roadAngle = Math.atan(smoothGrade);
        const basePitch = -0.035;
        const lookAhead = sampleRoadTransformAt(24);

        if (opts.cameraMode === 'firstperson') {
            cyclistRoot.visible = false;
            const fpY = riderRoad.y + 1.38;
            camera.position.set(riderRoad.x, fpY, 0.25);
            const fpOffset = clamp(roadAngle * 0.78, -0.20, 0.41);
            const fpPitch = smoothGrade >= 0
                ? Math.max(basePitch, roadAngle - fpOffset)
                : basePitch + roadAngle * 0.72;
            const fpLookY = fpY + Math.tan(fpPitch) * (24 - 0.25);
            camera.lookAt(lookAhead.x, fpLookY, 24);
        } else {
            cyclistRoot.visible = true;
            const camZ = -6.0 - climbT * 0.6;
            const camRoad = sampleRoadTransformAt(camZ);
            const camY = smoothGrade >= 0
                ? riderRoad.y + 2.25 - climbT * 1.45
                : Math.max(riderRoad.y + 2.25, camRoad.y + 1.85);
            camera.position.set(camRoad.x * 0.35, camY, camZ);

            const vanishingOffset = clamp(roadAngle * 0.85, -0.22, 0.43);
            const camPitch = smoothGrade >= 0
                ? Math.max(basePitch, roadAngle - vanishingOffset)
                : basePitch + roadAngle * 0.72;
            const chaseLookY = camY + Math.tan(camPitch) * (24 - camZ);
            camera.lookAt(lookAhead.x * 0.65, chaseLookY, 24);
        }

        // Garde le skydome et les montagnes d'horizon centrés, en abaissant fortement l'horizon en montée
        skyMesh.position.copy(camera.position);
        mountainGroup.position.set(camera.position.x, -10 - climbT * 28, camera.position.z * 0.2);
        mountainGroup.rotation.y = -rawCurveX(worldDistance) * 0.0022;
        sunMesh.position.set(55 + camera.position.x, opts.environment === 'sunset' ? 32 : 76, 270);
        sunMesh.lookAt(camera.position);
    }

    function renderLoop(now) {
        if (disposed) return;
        animId = requestAnimationFrame(renderLoop);
        if (isPageHidden) return;

        const dt = Math.min((now - lastTime) / 1000, 0.1);
        lastTime = now;

        let targetSpd = state.speedKmh || 0;
        if (targetSpd <= 0 && state.cadence > 0) targetSpd = state.cadence * 0.35;
        if (targetSpd <= 0 && state.isRunning) targetSpd = 14;
        if (!state.isRunning) targetSpd = 0;

        smoothSpeedKmh += (targetSpd - smoothSpeedKmh) * Math.min(dt * 3.0, 1);
        const speedMs = smoothSpeedKmh / 3.6;
        if (state.isRunning) {
            worldDistance += speedMs * dt;
        }

        const refSpeedMs = Math.max(speedMs, 7.2);
        updateRoadAndTerrainGeometry(refSpeedMs);
        updateInstancedScenery(dt);
        updateGate(refSpeedMs, now);
        updateCyclistAndCamera(dt);

        renderer.render(scene, camera);
    }

    // --- ÉVÉNEMENTS ---
    const handleResize = () => {
        if (disposed || !containerEl) return;
        const r = containerEl.getBoundingClientRect();
        const w = Math.max(16, Math.floor(r.width));
        const h = Math.max(16, Math.floor(r.height));
        const currentDpr = Math.min(window.devicePixelRatio || 1, preset.maxDpr);
        renderer.setPixelRatio(currentDpr);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
    };

    const resizeObserver = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => handleResize())
        : null;
    if (resizeObserver) resizeObserver.observe(containerEl);
    window.addEventListener('resize', handleResize);

    const handleVisibility = () => {
        isPageHidden = document.hidden;
        if (!isPageHidden) {
            lastTime = performance.now();
        }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const handleContextLost = (e) => {
        e.preventDefault();
        if (!disposed && typeof onFatalWebGLError === 'function') {
            onFatalWebGLError(new Error('WebGL context lost'));
        }
    };
    canvas.addEventListener('webglcontextlost', handleContextLost, false);

    // Lancement boucle
    lastTime = performance.now();
    animId = requestAnimationFrame(renderLoop);

    return {
        update(newState) {
            if (!newState || disposed) return;
            state.speedKmh = newState.speedKmh ?? 0;
            state.cadence = newState.cadence ?? 0;
            state.targetRatio = newState.targetRatio ?? 0.75;
            state.power = newState.power ?? 0;
            state.isRunning = !!newState.isRunning;
            state.zoneColor = newState.zoneColor || '#1FAEE0';
            state.targetWatts = newState.targetWatts ?? 0;
            state.remainingSeconds = newState.remainingSeconds ?? 999;
            state.nextRatio = newState.nextRatio ?? state.targetRatio;
            state.nextZoneColor = newState.nextZoneColor || state.zoneColor;
            if (Array.isArray(newState.upcomingSteps)) {
                state.upcomingSteps = newState.upcomingSteps;
            }
        },

        applyOptions(newOptions) {
            if (!newOptions || disposed) return;
            const nextEnvKey = (newOptions.environment || newOptions.Environment || opts.environment).toLowerCase();
            const nextCam = (newOptions.cameraMode || newOptions.CameraMode || opts.cameraMode).toLowerCase();
            opts.cameraMode = nextCam;

            if (nextEnvKey !== opts.environment && ENVIRONMENTS[nextEnvKey]) {
                opts.environment = nextEnvKey;
                const nextEnv = ENVIRONMENTS[nextEnvKey];
                scene.fog.color.setHex(nextEnv.fogColor);
                scene.background.setHex(nextEnv.skyBottom);
                hemiLight.color.setHex(nextEnv.ambientColor);
                hemiLight.groundColor.setHex(nextEnv.groundLow);
                hemiLight.intensity = nextEnv.ambientIntensity;
                dirLight.color.setHex(nextEnv.dirColor);
                dirLight.intensity = nextEnv.dirIntensity;
                dashMat.color.setHex(nextEnv.dashColor);
                trunkMat.color.setHex(nextEnv.trunkColor);
                foliageMat.color.setHex(nextEnv.foliageColor);
                rockMat.color.setHex(nextEnv.rockColor);
                cloudMat.color.setHex(nextEnv.cloudColor);
                updateSkyColors(nextEnv);
                updateMountainColors(nextEnv);
            }
        },

        dispose() {
            if (disposed) return;
            disposed = true;
            if (animId) {
                cancelAnimationFrame(animId);
                animId = null;
            }
            if (resizeObserver) resizeObserver.disconnect();
            window.removeEventListener('resize', handleResize);
            document.removeEventListener('visibilitychange', handleVisibility);
            canvas.removeEventListener('webglcontextlost', handleContextLost);

            scene.traverse((obj) => {
                if (obj.geometry) obj.geometry.dispose();
                if (obj.material) {
                    if (Array.isArray(obj.material)) {
                        obj.material.forEach(m => m.dispose());
                    } else {
                        obj.material.dispose();
                    }
                }
            });
            renderer.dispose();
            if (canvas.parentElement === containerEl) {
                containerEl.removeChild(canvas);
            }
        }
    };
}
