import { renderVehiclePose, resetVehiclePose, VehicleSnapshotBuffer, smoothingAlpha } from './vehicle-motion.js';
import { dressOfficer } from './christmas.js';
import { GAME_STATE, isGameplayInputSuspended, applyPoliceStateSnapshot, isLocalPlayerChased, resetPoliceState, getVehicleBanRemainingSec, formatBanCountdown, getLocalChaseType } from './state.js';
import { PhysicsEngine, WorldVehiclePhysics, stepWorldVehiclePhysics, getVehicleCollisionCircles, getMinVehicleCircleGap, applyVehicleImpulse, POLICE_CAR_SPECS, SEA_SURFACE_Y, getWaterDepthAt, getTargetSwimY, MIN_SWIM_X, SHORE_X } from './physics.js';
import { TextureFactory } from './textures.js';
import { SoundManager, computePoliceSirenAcoustics } from './audio.js';
import { World } from './world.js';
import { completePOI, triggerPlayerSpeech, showToast, closeNpcDialogue, dismissInteractionPrompt, showLocalLabels, hideLocalLabels, LOCAL_LABEL_EXIT_VEHICLE_DURATION_MS, updatePolicePursuitBanner } from './ui.js';
import { ModelLoader, ModelBuilders } from './models.js';
import { WALK_SPEED, SPRINT_SPEED, MAX_BUNNYHOP_SPEED, JUMP_SPEED, GRAVITY, AIR_MAX_WISHSPEED, AIR_ACCELERATE, GROUND_FRICTION_FACTOR, computeWishDirection, applyAirAcceleration, applyCasualAirAcceleration, clampHorizontalSpeed } from './bunnyhop.js';
import { clearJumpAndBrakeInput, sampleDpadWalkTurn, sampleDpadDriveSteer, resetDpadTurnSmoothing } from './input.js';

export const Player = {
    group: null,
    head: null,
    leftArm: null,
    rightArm: null,
    leftLeg: null,
    rightLeg: null,
    position: null,
    velocity: null,
    rotationY: Math.PI,
    isGrounded: true,
    isSwimming: false,
    swimBlend: 0,
    swimCycle: 0,
    walkCycle: 0,
    emoteTimer: 0,

    init(scene, spawnPos = null) {
        const sx = (spawnPos && spawnPos.x !== undefined) ? spawnPos.x : 0;
        const sy = (spawnPos && spawnPos.y !== undefined) ? spawnPos.y : 0;
        const sz = (spawnPos && spawnPos.z !== undefined) ? spawnPos.z : 22;
        this.position = new THREE.Vector3(sx, sy, sz);
        this.velocity = new THREE.Vector3(0, 0, 0);
        this.rotationY = (spawnPos && spawnPos.yaw !== undefined) ? spawnPos.yaw : Math.PI;
        this.isSwimming = false;
        this.swimBlend = 0;
        this.swimCycle = 0;

        const username = GAME_STATE.username || 'Игрок';
        this.group = ModelLoader.instantiate('models/player.glb', () => ModelBuilders.player(username, '#38bdf8'));
        this.group.position.copy(this.position);
        this.group.rotation.order = 'YXZ';
        this.group.rotation.y = this.rotationY;

        const torso = this.group.getObjectByName ? this.group.getObjectByName('torso') : null;
        if (torso && torso.material) {
            const shirtTex = TextureFactory.createPlayerShirtTexture(username, '#38bdf8');
            if (torso.material.map && torso.material.map.flipY === false) {
                shirtTex.flipY = false;
            }
            torso.material = torso.material.clone();
            torso.material.map = shirtTex;
            torso.material.needsUpdate = true;
        }

        this.head = (this.group.getObjectByName && this.group.getObjectByName('head')) || new THREE.Group();
        this.leftArm = (this.group.getObjectByName && this.group.getObjectByName('leftArm')) || new THREE.Group();
        this.rightArm = (this.group.getObjectByName && this.group.getObjectByName('rightArm')) || new THREE.Group();
        this.leftLeg = (this.group.getObjectByName && this.group.getObjectByName('leftLeg')) || new THREE.Group();
        this.rightLeg = (this.group.getObjectByName && this.group.getObjectByName('rightLeg')) || new THREE.Group();

        scene.add(this.group);
    },

    update(dt, remotePlayersMap) {
        if (GAME_STATE.inVehicle) {
            resetDpadTurnSmoothing('walk');
            this.isSwimming = false;
            this.swimBlend = 0;
            this.group.rotation.x = 0;
            this.head.rotation.x = 0;
            this.position.copy(GAME_STATE.inVehicle.group.position);
            this.group.visible = false;
            return;
        }
        this.group.visible = true;

        const fineSeq = GAME_STATE.policeFineSequence;
        if (fineSeq && fineSeq.active) {
            this.velocity.x = 0;
            this.velocity.z = 0;
            let anchor = null;
            if (fineSeq.officerId && GAME_STATE.policeCops instanceof Map) {
                anchor = GAME_STATE.policeCops.get(fineSeq.officerId) || null;
            }
            if (!anchor && fineSeq.policeCarId && GAME_STATE.policeCars instanceof Map) {
                anchor = GAME_STATE.policeCars.get(fineSeq.policeCarId) || null;
            }
            const anchorPos = anchor ? (anchor.renderPosition || anchor.group?.position || anchor) : null;
            if (anchorPos && Number.isFinite(Number(anchorPos.x)) && Number.isFinite(Number(anchorPos.z))) {
                const dx = Number(anchorPos.x) - this.position.x;
                const dz = Number(anchorPos.z) - this.position.z;
                if (Math.hypot(dx, dz) > 0.1) {
                    const targetYaw = Math.atan2(dx, dz);
                    let diff = targetYaw - this.rotationY;
                    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
                    this.rotationY += diff * Math.min(1, dt * 10);
                }
            }
        }

        const inputSuspended = isGameplayInputSuspended();
        let moveForward = 0;
        let moveRight = 0;
        let dpadTurnDelta = 0;
        let isTurningInPlace = false;
        if (inputSuspended) {
            resetDpadTurnSmoothing('walk');
        } else {
            if (GAME_STATE.keys.w) moveForward += 1;
            if (GAME_STATE.keys.s) moveForward -= 1;
            if (GAME_STATE.keys.d) moveRight += 1;
            if (GAME_STATE.keys.a) moveRight -= 1;

            if (Math.abs(GAME_STATE.joystickVector.x) > 0.05 || Math.abs(GAME_STATE.joystickVector.y) > 0.05) {
                moveRight += GAME_STATE.joystickVector.x;
                moveForward -= GAME_STATE.joystickVector.y;
            }

            const dpadWalk = sampleDpadWalkTurn(dt);
            if (dpadWalk.dir !== 0) {
                const isManualCameraActive = Boolean(
                    GAME_STATE.isDraggingCamera ||
                    (GAME_STATE.lastMouseMoveTime > 0 && (performance.now() - GAME_STATE.lastMouseMoveTime) <= 1000)
                );
                if (!isManualCameraActive) {
                    dpadTurnDelta = dpadWalk.dir * dpadWalk.turnRate * dt;
                    GAME_STATE.cameraYaw = Math.atan2(
                        Math.sin(GAME_STATE.cameraYaw + dpadTurnDelta),
                        Math.cos(GAME_STATE.cameraYaw + dpadTurnDelta)
                    );
                    moveRight = 0;
                } else {
                    moveRight = -dpadWalk.dir * dpadWalk.strafeScale;
                }
            }
        }

        const wish = computeWishDirection(moveForward, moveRight, GAME_STATE.cameraYaw);
        const isMoving = Math.hypot(moveForward, moveRight) > 0.05;
        const isSprinting = Boolean(GAME_STATE.keys.shift || GAME_STATE.joystickSprint);
        const speed = isSprinting ? SPRINT_SPEED : WALK_SPEED;
        const currentlyInWater = this.isSwimming || this.isInWater();

        if (GAME_STATE.keys.space && this.isGrounded && !currentlyInWater && !inputSuspended) {
            // Holding jump hops again on every landing, before ground movement can reset speed.
            this._applyJumpImpulse();
            SoundManager.playActionSound('jump');
        }

        const airborne = !this.isGrounded && !currentlyInWater;

        if (!inputSuspended && dpadTurnDelta !== 0 && moveForward >= 0) {
            this.rotationY += dpadTurnDelta;
            if (moveForward === 0 && !airborne) {
                isTurningInPlace = true;
                this.emoteTimer = 0;
                let diff = (GAME_STATE.cameraYaw + Math.PI) - this.rotationY;
                diff = Math.atan2(Math.sin(diff), Math.cos(diff));
                this.rotationY += diff * Math.min(1, dt * 12);
            }
        }

        if (inputSuspended) {
            if (GAME_STATE.activePoliceEncounter && GAME_STATE.activePoliceEncounter.stage !== 'resolved') {
                this.velocity.x = 0;
                this.velocity.z = 0;
            } else {
                const damp = Math.pow(GROUND_FRICTION_FACTOR, dt * 60);
                this.velocity.x *= damp;
                this.velocity.z *= damp;
            }
        } else if (airborne) {
            if (isMoving) {
                this.emoteTimer = 0;
                if (GAME_STATE.keys.space) {
                    // Casual bunny hop: Space held + any direction self-accelerates
                    // and slowly steers toward the input, capped at MAX_BUNNYHOP_SPEED.
                    applyCasualAirAcceleration(this.velocity, wish, dt, wish.magnitude, undefined, undefined, MAX_BUNNYHOP_SPEED, speed);
                } else {
                    applyAirAcceleration(this.velocity, wish, AIR_MAX_WISHSPEED * wish.magnitude, AIR_ACCELERATE, dt, MAX_BUNNYHOP_SPEED);
                }

                const targetAngle = Math.atan2(wish.x, wish.z);
                let diff = targetAngle - this.rotationY;
                diff = Math.atan2(Math.sin(diff), Math.cos(diff));
                this.rotationY += diff * Math.min(1, dt * 12);
            }
            clampHorizontalSpeed(this.velocity, MAX_BUNNYHOP_SPEED);
            // No air friction: horizontal momentum stays with the player through the jump.
        } else if (isMoving) {
            this.emoteTimer = 0;
            this.velocity.x = wish.x * wish.magnitude * speed;
            this.velocity.z = wish.z * wish.magnitude * speed;

            const targetAngle = Math.atan2(wish.x, wish.z);
            let diff = targetAngle - this.rotationY;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            this.rotationY += diff * Math.min(1, dt * 12);
        } else {
            const damp = Math.pow(GROUND_FRICTION_FACTOR, dt * 60);
            this.velocity.x *= damp;
            this.velocity.z *= damp;
        }
        this.rotationY = Math.atan2(Math.sin(this.rotationY), Math.cos(this.rotationY));

        if (!this.isGrounded) {
            this.velocity.y -= GRAVITY * dt;
        }

        const pBounds = (World.worldMap && World.worldMap.bounds && World.worldMap.bounds.player)
            ? World.worldMap.bounds.player
            : { minX: MIN_SWIM_X, maxX: 294, minZ: -170, maxZ: 170 };
        const minXBound = pBounds.minX ?? MIN_SWIM_X;
        const startX = this.position.x;
        const startZ = this.position.z;
        const totalDx = this.velocity.x * dt;
        const totalDz = this.velocity.z * dt;
        const moveDist = Math.hypot(totalDx, totalDz);
        const steps = Math.max(1, Math.min(8, Math.ceil(moveDist / 0.35)));
        let stepDx = totalDx / steps;
        let stepDz = totalDz / steps;
        const candidatePos = new THREE.Vector3(startX, this.position.y, startZ);
        const pushedNpcs = new Map();

        for (let step = 0; step < steps; step++) {
            const rawX = candidatePos.x + stepDx;
            const rawZ = candidatePos.z + stepDz;
            candidatePos.x = Math.max(minXBound, Math.min(pBounds.maxX, rawX));
            candidatePos.z = Math.max(pBounds.minZ, Math.min(pBounds.maxZ, rawZ));
            if ((rawX < minXBound && this.velocity.x < 0) || (rawX > pBounds.maxX && this.velocity.x > 0)) {
                this.velocity.x = 0;
                stepDx = 0;
            }
            if ((rawZ < pBounds.minZ && this.velocity.z < 0) || (rawZ > pBounds.maxZ && this.velocity.z > 0)) {
                this.velocity.z = 0;
                stepDz = 0;
            }

            const preColX = candidatePos.x;
            const preColZ = candidatePos.z;
            PhysicsEngine.resolveWorldCollision(candidatePos, 0.52, this.position.y);

            if (this.position.y < 1.25) {
                for (const v of World.vehicles) {
                    const dx = candidatePos.x - v.group.position.x;
                    const dz = candidatePos.z - v.group.position.z;
                    const dist = Math.hypot(dx, dz);
                    const minDist = 2.05;
                    if (dist < minDist && dist > 0.001) {
                        candidatePos.x = v.group.position.x + (dx / dist) * minDist;
                        candidatePos.z = v.group.position.z + (dz / dist) * minDist;
                    }
                }
                if (GAME_STATE.policeCars instanceof Map) {
                    for (const pc of GAME_STATE.policeCars.values()) {
                        const pPos = (pc.group && pc.group.position) || pc;
                        const dx = candidatePos.x - pPos.x;
                        const dz = candidatePos.z - pPos.z;
                        const dist = Math.hypot(dx, dz);
                        const minDist = 2.05;
                        if (dist < minDist && dist > 0.001) {
                            candidatePos.x = pPos.x + (dx / dist) * minDist;
                            candidatePos.z = pPos.z + (dz / dist) * minDist;
                        }
                    }
                }
            }

            if (remotePlayersMap) {
                for (const rp of remotePlayersMap.values()) {
                    if (rp.mode === 'pedestrian' && rp.group.visible) {
                        const dx = candidatePos.x - rp.group.position.x;
                        const dz = candidatePos.z - rp.group.position.z;
                        const dist = Math.hypot(dx, dz);
                        const minDist = 0.85;
                        if (dist < minDist && dist > 0.001 && Math.abs(this.position.y - rp.group.position.y) < 1.6) {
                            candidatePos.x = rp.group.position.x + (dx / dist) * minDist;
                            candidatePos.z = rp.group.position.z + (dz / dist) * minDist;
                        }
                    }
                }
            }

            for (const npc of World.npcs) {
                const dx = candidatePos.x - npc.group.position.x;
                const dz = candidatePos.z - npc.group.position.z;
                const dist = Math.hypot(dx, dz);
                const minDist = 0.88;
                if (dist < minDist && dist > 0.001 && this.position.y < 1.8) {
                    const nx = dx / dist;
                    const nz = dz / dist;
                    candidatePos.x = npc.group.position.x + nx * minDist;
                    candidatePos.z = npc.group.position.z + nz * minDist;
                    pushedNpcs.set(npc, { nx, nz });
                }
            }

            if (GAME_STATE.policeCops instanceof Map) {
                for (const cop of GAME_STATE.policeCops.values()) {
                    const cPos = (cop.group && cop.group.position) || cop.renderPosition || cop;
                    const dx = candidatePos.x - cPos.x;
                    const dz = candidatePos.z - cPos.z;
                    const dist = Math.hypot(dx, dz);
                    const minDist = 0.88;
                    if (dist < minDist && dist > 0.001 && this.position.y < 1.8) {
                        candidatePos.x = cPos.x + (dx / dist) * minDist;
                        candidatePos.z = cPos.z + (dz / dist) * minDist;
                    }
                }
            }

            candidatePos.x = Math.max(minXBound, Math.min(pBounds.maxX, candidatePos.x));
            candidatePos.z = Math.max(pBounds.minZ, Math.min(pBounds.maxZ, candidatePos.z));

            const pushX = candidatePos.x - preColX;
            const pushZ = candidatePos.z - preColZ;
            const pushLen = Math.hypot(pushX, pushZ);
            if (pushLen > 1e-6) {
                const nx = pushX / pushLen;
                const nz = pushZ / pushLen;
                const vn = this.velocity.x * nx + this.velocity.z * nz;
                if (vn < 0) {
                    this.velocity.x -= vn * nx;
                    this.velocity.z -= vn * nz;
                    stepDx = (this.velocity.x * dt) / steps;
                    stepDz = (this.velocity.z * dt) / steps;
                }
            }
        }

        this.position.x = candidatePos.x;
        this.position.z = candidatePos.z;
        for (const [npc, dir] of pushedNpcs) {
            npc.group.position.x -= dir.nx * 0.08;
            npc.group.position.z -= dir.nz * 0.08;
        }
        clampHorizontalSpeed(this.velocity, MAX_BUNNYHOP_SPEED);

        const supportY = PhysicsEngine.getSupportHeightAt(this.position.x, this.position.z, this.position.y, 0.42, World.vehicles, GAME_STATE.inVehicle);
        const waterDepth = getWaterDepthAt(this.position.x, this.position.z);
        const onPier = supportY > SEA_SURFACE_Y + 0.5 && this.position.y >= supportY - 0.15;
        const inWater = !onPier && this.position.y <= SEA_SURFACE_Y + 0.35 && waterDepth > 0;
        const targetSwimBlend = !inWater || waterDepth <= 1.1 ? 0
            : waterDepth >= 1.6 ? 1 : (waterDepth - 1.1) / 0.5;
        this.swimBlend += (targetSwimBlend - this.swimBlend) * Math.min(1, dt * 5.0);
        if (Math.abs(targetSwimBlend - this.swimBlend) < 0.002) this.swimBlend = targetSwimBlend;
        this.isSwimming = this.swimBlend > 0.45;

        let postStepInWater = inWater;
        if (inWater) {
            const idealSwimY = Math.min(getTargetSwimY(this.position.x, this.position.z), SEA_SURFACE_Y - 1.4);
            const desiredY = supportY + (idealSwimY - supportY) * this.swimBlend;
            this.position.y += (desiredY - this.position.y) * Math.min(1, dt * 5.0);
            this.velocity.y = 0;
            this.isGrounded = !this.isSwimming;
        } else {
            const hSpeed = Math.hypot(this.velocity.x, this.velocity.z);
            const maxStepDown = Math.max(0.38, hSpeed * dt * 1.5 + 0.15);
            if (this.isGrounded && this.position.y > supportY + maxStepDown && !this.isSwimming) {
                this.isGrounded = false;
                this.velocity.y = 0;
            }
            this.position.y += this.velocity.y * dt;
            if (this.position.y <= supportY) {
                this.position.y = supportY;
                this.velocity.y = 0;
                this.isGrounded = true;
            } else if (this.isGrounded && (this.position.y - supportY) <= maxStepDown && this.velocity.y <= 0) {
                this.position.y = supportY;
                this.velocity.y = 0;
                this.isGrounded = true;
            } else {
                this.isGrounded = false;
            }
            const landedInWater = this.isInWater();
            if (landedInWater) {
                postStepInWater = true;
            } else if (this.isGrounded && GAME_STATE.keys.space && !this.isSwimming && !inputSuspended) {
                // Re-jump immediately on landing to avoid a 1-frame grounded animation/network glitch.
                this._applyJumpImpulse();
                SoundManager.playActionSound('jump');
            }
        }

        const pronePitch = 1.35 * this.swimBlend;
        const torsoY = 1.15;
        const pitchCos = Math.cos(pronePitch);
        const pitchSin = Math.sin(pronePitch);
        const forwardX = Math.sin(this.rotationY);
        const forwardZ = Math.cos(this.rotationY);
        this.group.position.set(this.position.x - forwardX * (torsoY * pitchSin), this.position.y + torsoY * (1 - pitchCos), this.position.z - forwardZ * (torsoY * pitchSin));
        this.group.rotation.y = this.rotationY;
        this.group.rotation.x = pronePitch;
        this.head.rotation.x = -0.42 * this.swimBlend;

        const inAir = !this.isGrounded && !postStepInWater && this.swimBlend < 0.05;
        if (this.isSwimming) this.emoteTimer = 0;
        if (this.emoteTimer > 0 && !this.isSwimming) {
            this.emoteTimer -= dt;
            const t = performance.now() * 0.012;
            this.leftArm.rotation.x = Math.PI * 0.75 + Math.sin(t) * 0.5;
            this.rightArm.rotation.x = Math.PI * 0.75 + Math.cos(t) * 0.5;
            this.leftLeg.rotation.x = Math.sin(t) * 0.35;
            this.rightLeg.rotation.x = -Math.sin(t) * 0.35;
            this.head.rotation.y = Math.sin(t * 0.5) * 0.3;
        } else if (inAir) {
            this.leftArm.rotation.x = -0.6;
            this.rightArm.rotation.x = -0.6;
            this.leftLeg.rotation.x = 0.4;
            this.rightLeg.rotation.x = -0.3;
            this.leftArm.rotation.z = this.rightArm.rotation.z = 0;
            this.leftLeg.rotation.z = this.rightLeg.rotation.z = 0;
            this.head.rotation.y = 0;
        } else {
            let baseLegX = 0;
            let baseArmX = 0;
            if (isMoving) {
                this.walkCycle += dt * (isSprinting ? 15 : 9.5);
                const swing = Math.sin(this.walkCycle) * (isSprinting ? 0.85 : 0.55);
                baseLegX = swing;
                baseArmX = -swing * 0.8;
            } else if (isTurningInPlace) {
                this.walkCycle += dt * 5.5;
                const swing = Math.sin(this.walkCycle) * 0.25;
                baseLegX = swing;
                baseArmX = -swing * 0.6;
            } else {
                baseArmX = Math.sin(performance.now() * 0.003) * 0.04;
                baseLegX = 0;
            }
            this.head.rotation.y = 0;

            if (this.swimBlend > 0) {
                this.swimCycle += dt * (isMoving ? (isSprinting ? 5.5 : 4.0) : 2.2);
                const sweep = Math.sin(this.swimCycle);
                const kick = Math.sin(this.swimCycle + Math.PI / 2);
                const blend = this.swimBlend;
                const swimArmX = -0.55 + sweep * 0.4;
                const swimLegX = 0.2 + kick * 0.3;
                this.leftArm.rotation.x = baseArmX * (1 - blend) + swimArmX * blend;
                this.rightArm.rotation.x = (-baseArmX) * (1 - blend) + swimArmX * blend;
                this.leftLeg.rotation.x = baseLegX * (1 - blend) + swimLegX * blend;
                this.rightLeg.rotation.x = (-baseLegX) * (1 - blend) + swimLegX * blend;
                this.leftArm.rotation.z = (0.35 + sweep * 0.35) * blend;
                this.rightArm.rotation.z = -this.leftArm.rotation.z;
                this.leftLeg.rotation.z = (0.2 + kick * 0.2) * blend;
                this.rightLeg.rotation.z = -this.leftLeg.rotation.z;
            } else {
                this.leftArm.rotation.x = baseArmX;
                this.rightArm.rotation.x = -baseArmX;
                this.leftLeg.rotation.x = baseLegX;
                this.rightLeg.rotation.x = -baseLegX;
                this.leftArm.rotation.z = this.rightArm.rotation.z = 0;
                this.leftLeg.rotation.z = this.rightLeg.rotation.z = 0;
            }
        }
    },

    isInWater(x = this.position?.x, y = this.position?.y, z = this.position?.z) {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
        const waterDepth = getWaterDepthAt(x, z);
        if (waterDepth <= 0) return false;
        const supportY = PhysicsEngine.getSupportHeightAt(x, z, y, 0.42, World.vehicles, GAME_STATE.inVehicle);
        const onPier = supportY > SEA_SURFACE_Y + 0.5 && y >= supportY - 0.15;
        return !onPier && y <= SEA_SURFACE_Y + 0.35;
    },

    _applyJumpImpulse() {
        this.velocity.y = JUMP_SPEED;
        this.isGrounded = false;
    },

    jump() {
        if (GAME_STATE.inVehicle || this.isSwimming || this.isInWater() || isGameplayInputSuspended()) return;
        if (this.isGrounded) {
            this._applyJumpImpulse();
            SoundManager.playActionSound('jump');
            if (Dunya.petType !== 'cat') {
                Dunya.hopAndBark('Прыг! 🐾🤍');
            }
        }
    },

    emote() {
        if (GAME_STATE.inVehicle || isGameplayInputSuspended()) return;
        this.emoteTimer = 3.2;
        triggerPlayerSpeech(`Владивосток, салют от @${GAME_STATE.username || 'Игрок'}! 🔥🌊`);
        SoundManager.playActionSound('cash');
        Dunya.hopAndBark(Dunya.petType === 'cat' ? 'Мяу-мяу! Мы на Набке! 🐾' : 'Тяф-тяф! Мы на Набке! 🐾🎀');
    }
};

export const Dunya = {
    group: null,
    scene: null,
    headGroup: null,
    tailPivot: null,
    tailTip: null,
    bodyGroup: null,
    legs: [],
    position: null,
    velocity: null,
    rotationY: Math.PI,
    isGrounded: true,
    walkCycle: 0,
    spinTimer: 0,
    petType: 'dog',
    idleTimer: 0,
    lieDownProgress: 0,

    init(scene, startX = null, startZ = null, startYaw = null, petType = null) {
        this.scene = scene;
        this.petType = petType || (typeof GAME_STATE !== 'undefined' && GAME_STATE.petType) || 'dog';
        this.idleTimer = 0;
        this.lieDownProgress = 0;
        const dx = startX !== null ? startX : 1.6;
        const dz = startZ !== null ? startZ : 22.8;
        this.position = new THREE.Vector3(dx, 0, dz);
        this.velocity = new THREE.Vector3(0, 0, 0);
        this.rotationY = startYaw !== null ? startYaw : Math.PI;

        this._spawnModel();
        this.updateNametagUI();
    },

    setPetType(type) {
        if (type !== 'cat' && type !== 'dog') return;
        if (this.petType === type && this.group) return;
        this.petType = type;
        this.idleTimer = 0;
        this.lieDownProgress = 0;
        if (typeof GAME_STATE !== 'undefined') {
            GAME_STATE.petType = type;
        }
        if (this.scene) {
            this._spawnModel();
            this.updateNametagUI();
            showLocalLabels();
        }
    },

    _spawnModel() {
        if (!this.scene) return;
        if (this.group) {
            this.scene.remove(this.group);
            if (typeof this.group.traverse === 'function') {
                this.group.traverse(obj => {
                    if (obj.geometry) obj.geometry.dispose();
                    if (obj.material) {
                        if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
                        else obj.material.dispose();
                    }
                });
            }
        }

        const isCat = this.petType === 'cat';
        const modelUrl = isCat ? 'models/berik.glb' : 'models/dunya.glb';
        const fallbackFn = isCat ? () => ModelBuilders.berik() : () => ModelBuilders.dunya();

        if (modelUrl && typeof ModelLoader !== 'undefined' && ModelLoader.cache && !ModelLoader.cache.has(modelUrl) && typeof ModelLoader.load === 'function') {
            ModelLoader.load(modelUrl).then(loaded => {
                if (loaded && this.petType === (isCat ? 'cat' : 'dog') && this.scene) {
                    this._spawnModel();
                }
            });
        }

        this.group = ModelLoader.instantiate(modelUrl, fallbackFn);
        if (this.position) this.group.position.copy(this.position);
        this.group.rotation.y = this.rotationY;

        this.bodyGroup = (this.group.getObjectByName && this.group.getObjectByName('body')) || null;
        this.headGroup = (this.group.getObjectByName && this.group.getObjectByName('headGroup')) || new THREE.Group();
        this.tailPivot = (this.group.getObjectByName && (
            this.group.getObjectByName('tailPivot') ||
            this.group.getObjectByName('tailGroup') ||
            this.group.getObjectByName('tail_base')
        )) || new THREE.Group();
        this.tailTip = (this.group.getObjectByName && (
            this.group.getObjectByName('tail_tip') ||
            this.group.getObjectByName('tail_plume')
        )) || null;
        this.legs = [0, 1, 2, 3].map(idx => (
            (this.group.getObjectByName && (
                this.group.getObjectByName(`leg_${idx}`) ||
                this.group.getObjectByName(['leg_FL', 'leg_FR', 'leg_BL', 'leg_BR'][idx])
            )) || new THREE.Group()
        ));

        this.scene.add(this.group);
    },

    updateNametagUI() {
        if (typeof document === 'undefined') return;
        const nameEl = document.getElementById('pet-nametag-name');
        const iconEl = document.getElementById('pet-nametag-icon');
        const pillEl = document.getElementById('pet-nametag-pill');
        const bubbleEl = document.getElementById('dunya-speech-bubble');

        const isCat = this.petType === 'cat';
        if (nameEl) nameEl.textContent = isCat ? 'Берик' : 'Дуня';
        if (iconEl) iconEl.textContent = isCat ? '🐱' : '🐾';
        if (pillEl) {
            if (isCat) {
                pillEl.className = 'bg-slate-950/80 border border-sky-400/60 px-2 py-0.5 rounded-full shadow-md flex items-center gap-1';
                if (nameEl) nameEl.className = 'font-bold text-[11px] text-sky-200 tracking-tight';
            } else {
                pillEl.className = 'bg-slate-950/80 border border-pink-400/60 px-2 py-0.5 rounded-full shadow-md flex items-center gap-1';
                if (nameEl) nameEl.className = 'font-bold text-[11px] text-pink-200 tracking-tight';
            }
        }
        if (bubbleEl) {
            if (isCat) {
                bubbleEl.className = 'hidden mt-0.5 bg-sky-50 text-slate-900 font-bold text-[11px] px-2 py-0.5 rounded-lg shadow-md whitespace-nowrap';
            } else {
                bubbleEl.className = 'hidden mt-0.5 bg-pink-50 text-slate-900 font-bold text-[11px] px-2 py-0.5 rounded-lg shadow-md whitespace-nowrap';
            }
        }
    },

    hopAndBark(text = null) {
        const isCat = this.petType === 'cat';
        const soundType = isCat ? 'meow' : 'bark';
        const defaultText = isCat ? 'Мяу-мяу! 🐾' : 'Тяф-тяф! 🐾🤍';
        SoundManager.playActionSound(soundType);

        // Dog jumps up eagerly and spins around; cat remains calm and does not jump or spin
        if (!isCat) {
            if (this.velocity && this.isGrounded && !GAME_STATE.inVehicle) {
                this.velocity.y = 6.8;
                this.isGrounded = false;
            }
            this.spinTimer = 1.1;
        } else {
            this.spinTimer = 0;
        }

        if (typeof document !== 'undefined') {
            const bubble = document.getElementById('dunya-speech-bubble');
            if (bubble) {
                bubble.textContent = text || defaultText;
                bubble.classList.remove('hidden');
                clearTimeout(bubble._timer);
                bubble._timer = setTimeout(() => bubble.classList.add('hidden'), 3200);
            }
        }
    },

    update(dt, time) {
        if (!this.group) return;

        const isCat = this.petType === 'cat';

        if (GAME_STATE.inVehicle) {
            const car = GAME_STATE.inVehicle.group;
            const passengerOffset = new THREE.Vector3(0.58, isCat ? 0.95 : 1.05, 0.15).applyAxisAngle(new THREE.Vector3(0, 1, 0), car.rotation.y);
            this.position.copy(car.position).add(passengerOffset);
            this.rotationY = car.rotation.y;
            this.group.position.copy(this.position);
            this.group.rotation.y = this.rotationY;

            if (isCat) {
                this.headGroup.rotation.y = Math.sin(time * 1.5) * 0.18;
                this.headGroup.rotation.x = 0;
                this.legs[0].rotation.x = -1.25;
                this.legs[1].rotation.x = -1.25;
                this.legs[2].rotation.x = 1.25;
                this.legs[3].rotation.x = 1.25;
                this.legs[0].rotation.z = 0.1;
                this.legs[1].rotation.z = -0.1;
                this.legs[2].rotation.z = -0.15;
                this.legs[3].rotation.z = 0.15;
                if (this.tailPivot) {
                    this.tailPivot.rotation.x = -0.2;
                    this.tailPivot.rotation.z = Math.sin(time * 1.5) * 0.20;
                }
            } else {
                this.headGroup.rotation.y = Math.sin(time * 3.5) * 0.25;
                this.legs.forEach(l => { l.rotation.x = 0; l.rotation.z = 0; });
                if (this.tailPivot) {
                    this.tailPivot.rotation.x = 0;
                    this.tailPivot.rotation.z = Math.sin(time * 16) * 0.45;
                }
            }
            return;
        }

        const followAngle = Player.rotationY - 0.65;
        const orbitShift = isCat ? 0 : Math.sin(time * 1.4) * 0.35;
        const waitOnShore = Player.isSwimming || Player.position.x < SHORE_X;
        const targetX = waitOnShore
            ? Math.max(SHORE_X + 1, Player.position.x)
            : Player.position.x + Math.sin(followAngle + orbitShift) * 1.65;
        const targetZ = Player.position.z + Math.cos(followAngle + orbitShift) * 1.65;

        const dx = targetX - this.position.x;
        const dz = targetZ - this.position.z;
        const distToTarget = Math.hypot(dx, dz);
        const distToPlayer = Math.hypot(Player.position.x - this.position.x, Player.position.z - this.position.z);

        if (distToPlayer > 26) {
            this.position.set(waitOnShore ? SHORE_X + 1 : Player.position.x + 1.4, waitOnShore ? 0 : Player.position.y + 0.2, Player.position.z + 1.2);
            this.velocity.set(0, 0, 0);
            this.idleTimer = 0;
            this.lieDownProgress = 0;
        }

        // Cat resting tolerance: when lying down, cat stays resting unless player walks away
        const trotThreshold = isCat
            ? (this.lieDownProgress > 0.5 ? 2.2 : 0.55)
            : 0.35;

        let isTrotting = false;
        if (distToTarget > trotThreshold) {
            isTrotting = true;
            this.idleTimer = 0;
            if (isCat) {
                // Cat rises up from lying down before running
                this.lieDownProgress = Math.max(0, this.lieDownProgress - dt * 3.5);
            } else {
                this.lieDownProgress = 0;
            }

            // Gated acceleration while standing up from loaf
            const getUpFactor = isCat ? (1 - this.lieDownProgress * 0.65) : 1;
            const moveSpeed = (distToTarget > 3.2 ? 15.5 : (distToTarget > 1.4 ? 10.2 : 6.2)) * getUpFactor;
            const dirX = dx / distToTarget;
            const dirZ = dz / distToTarget;

            this.velocity.x = dirX * moveSpeed;
            this.velocity.z = dirZ * moveSpeed;

            const desiredYaw = Math.atan2(dirX, dirZ);
            let yawDiff = desiredYaw - this.rotationY;
            yawDiff = Math.atan2(Math.sin(yawDiff), Math.cos(yawDiff));
            this.rotationY += yawDiff * Math.min(1, dt * 14);
        } else {
            this.velocity.x *= 0.75;
            this.velocity.z *= 0.75;
            this.idleTimer += dt;

            if (isCat) {
                // Cat lies down when idle after a brief pause
                if (this.idleTimer > 0.5) {
                    this.lieDownProgress = Math.min(1, this.lieDownProgress + dt * 2.2);
                }
            } else {
                this.lieDownProgress = 0;
            }

            const toPlayerX = Player.position.x - this.position.x;
            const toPlayerZ = Player.position.z - this.position.z;
            const lookYaw = Math.atan2(toPlayerX, toPlayerZ);
            let diff = lookYaw - this.rotationY;
            diff = Math.atan2(Math.sin(diff), Math.cos(diff));
            const turnRate = (isCat && this.lieDownProgress > 0.5) ? 2.5 : 5;
            this.rotationY += diff * Math.min(1, dt * turnRate);
        }

        // Tail animation: Cat does not wag tail rapidly, but slowly waves it
        if (this.tailPivot) {
            if (isCat) {
                if (this.lieDownProgress > 0.4) {
                    // Resting in loaf pose: tail lays along floor and lazily sways
                    this.tailPivot.rotation.x = -0.22 * this.lieDownProgress;
                    this.tailPivot.rotation.z = Math.sin(time * 1.5) * 0.22;
                } else if (isTrotting) {
                    // Trotting: graceful fluid wave
                    this.tailPivot.rotation.x = 0.12;
                    this.tailPivot.rotation.z = Math.sin(time * 2.2) * 0.30;
                } else {
                    // Standing: relaxed slow wave
                    this.tailPivot.rotation.x = 0;
                    this.tailPivot.rotation.z = Math.sin(time * 1.8) * 0.25;
                }
                if (this.tailTip) {
                    this.tailTip.rotation.z = Math.sin(time * 1.8 - 0.7) * 0.22;
                }
            } else {
                // Dog: rapid energetic tail wag
                this.tailPivot.rotation.x = 0;
                this.tailPivot.rotation.z = Math.sin(time * 16) * 0.45;
                if (this.tailTip) {
                    this.tailTip.rotation.z = 0;
                }
            }
        }

        // Dog jumps excitedly whenever player jumps; cat does NOT jump around eagerly
        if (!isCat && this.isGrounded && Player.position.y > this.position.y + 0.35 && distToPlayer < 5.5) {
            this.velocity.y = 8.4;
            this.isGrounded = false;
        }

        // Cat only hops if navigating up onto an elevated platform/bench to reach player
        if (isCat && this.isGrounded && distToTarget > 0.5 && Player.position.y > this.position.y + 0.55) {
            this.velocity.y = 6.2;
            this.isGrounded = false;
            this.lieDownProgress = 0;
        }

        if (!this.isGrounded) {
            this.velocity.y -= 24 * dt;
        }

        const nextPos = new THREE.Vector3(
            this.position.x + this.velocity.x * dt,
            this.position.y,
            this.position.z + this.velocity.z * dt
        );

        PhysicsEngine.resolveWorldCollision(nextPos, 0.28, this.position.y);
        if (GAME_STATE.policeCars instanceof Map) {
            for (const pc of GAME_STATE.policeCars.values()) {
                const pPos = (pc.group && pc.group.position) || pc;
                const pdx = nextPos.x - pPos.x;
                const pdz = nextPos.z - pPos.z;
                const pdist = Math.hypot(pdx, pdz);
                const minDist = 1.95;
                if (pdist < minDist && pdist > 0.001 && this.position.y < 1.8) {
                    nextPos.x = pPos.x + (pdx / pdist) * minDist;
                    nextPos.z = pPos.z + (pdz / pdist) * minDist;
                }
            }
        }
        if (GAME_STATE.policeCops instanceof Map) {
            for (const cop of GAME_STATE.policeCops.values()) {
                const cPos = (cop.group && cop.group.position) || cop.renderPosition || cop;
                const cdx = nextPos.x - cPos.x;
                const cdz = nextPos.z - cPos.z;
                const cdist = Math.hypot(cdx, cdz);
                const minDist = 0.72;
                if (cdist < minDist && cdist > 0.001 && this.position.y < 1.8) {
                    nextPos.x = cPos.x + (cdx / cdist) * minDist;
                    nextPos.z = cPos.z + (cdz / cdist) * minDist;
                }
            }
        }
        this.position.x = waitOnShore ? Math.max(SHORE_X + 1, nextPos.x) : nextPos.x;
        this.position.z = nextPos.z;

        const supportY = PhysicsEngine.getSupportHeightAt(this.position.x, this.position.z, this.position.y, 0.28, World.vehicles, GAME_STATE.inVehicle);
        this.position.y += this.velocity.y * dt;
        if (this.position.y <= supportY) {
            this.position.y = supportY;
            this.velocity.y = 0;
            this.isGrounded = true;
        } else {
            this.isGrounded = false;
        }

        if (this.spinTimer > 0) {
            this.spinTimer -= dt;
            this.rotationY += dt * 11.5;
        }

        if (isTrotting && this.lieDownProgress < 0.2) {
            const walkSpeed = isCat ? 16 : 22;
            this.walkCycle += dt * walkSpeed;
            const swing = Math.sin(this.walkCycle) * (isCat ? 0.5 : 0.65);
            this.legs[0].rotation.x = swing;
            this.legs[1].rotation.x = -swing;
            this.legs[2].rotation.x = -swing;
            this.legs[3].rotation.x = swing;
            this.legs[0].rotation.z = 0;
            this.legs[1].rotation.z = 0;
            this.legs[2].rotation.z = 0;
            this.legs[3].rotation.z = 0;
            this.headGroup.position.y = 0.58 + Math.abs(Math.sin(this.walkCycle)) * 0.035;
            this.headGroup.rotation.x = 0;
        } else {
            if (isCat && this.lieDownProgress > 0) {
                const p = this.lieDownProgress;
                // Front paws folded forward / tucked in cat loaf pose
                this.legs[0].rotation.x = -1.35 * p;
                this.legs[1].rotation.x = -1.35 * p;
                this.legs[0].rotation.z = 0.12 * p;
                this.legs[1].rotation.z = -0.12 * p;
                // Hind legs tucked forward under flanks
                this.legs[2].rotation.x = 1.35 * p;
                this.legs[3].rotation.x = 1.35 * p;
                this.legs[2].rotation.z = -0.15 * p;
                this.legs[3].rotation.z = 0.15 * p;

                // Gentle relaxed breathing in loaf pose
                const breathe = Math.sin(time * 2.0) * 0.008 * p;
                this.headGroup.position.y = 0.58 - 0.02 * p + breathe;
                this.headGroup.rotation.x = 0.06 * p;
            } else {
                this.legs.forEach(l => {
                    l.rotation.x *= 0.8;
                    l.rotation.z *= 0.8;
                });
                this.headGroup.position.y = 0.58 + Math.sin(time * 4) * 0.012;
                this.headGroup.rotation.x = 0;
            }
        }

        this.group.position.copy(this.position);
        if (isCat && this.lieDownProgress > 0) {
            // Lower body down to floor in cat loaf pose
            this.group.position.y -= 0.15 * this.lieDownProgress;
        }
        this.group.rotation.y = this.rotationY;
    }
};

export function createJDMCar(name, colorHex, x, z, rotY = 0, onToggleDrive = null, customId = null, modelUrl = null, y = 0.02) {
    const carId = customId || ('car_' + World.vehicles.length);
    const resolvedModelUrl = modelUrl || `models/${carId}.glb`;
    const group = ModelLoader.instantiate(resolvedModelUrl, () => ModelBuilders.car(colorHex, carId));
    const initY = (y !== undefined && Number.isFinite(Number(y))) ? Number(y) : 0.02;
    group.position.set(x, initY, z);
    group.rotation.y = rotY;

    const headBeam = new THREE.SpotLight(0xfef08a, 0, 36, Math.PI / 5, 0.45, 1.2);
    headBeam.visible = true;
    headBeam.name = 'headBeam';
    headBeam.position.set(0, 0.85, 2.4);
    headBeam.target.position.set(0, 0.2, 16);
    group.add(headBeam);
    group.add(headBeam.target);

    if (World.scene && typeof World.scene.add === 'function') {
        World.scene.add(group);
    }

    let mass = 1450;
    if (name.includes('Mark II')) mass = 1470;
    else if (name.includes('Skyline') || name.includes('R34')) mass = 1560;
    else if (name.includes('Forester')) mass = 1510;
    else if (name.includes('Chaser')) mass = 1480;
    else if (name.includes('RX-7') || name.includes('FD3S')) mass = 1280;

    const carObj = {
        id: carId,
        name,
        group,
        headBeam,
        x,
        y: initY,
        z,
        yaw: rotY,
        vx: 0,
        vz: 0,
        speed: 0,
        yawRate: 0,
        mass,
        yawInertia: mass * (2.3 * 2.3 + 4.8 * 4.8) / 12,
        width: 2.3,
        length: 4.8,
        axleOffset: 1.25,
        collisionRadius: 1.15,
        isAwake: false,
        isDrifting: false,
        isBraking: false,
        tractionLoss: 0,
        steering: 0,
        remoteDriver: null,
        netTarget: null,
        spawnX: x,
        spawnY: initY,
        spawnZ: z,
        spawnRotY: rotY,
        resetToSpawn() {
            this.x = this.spawnX;
            this.y = (this.spawnY !== undefined && Number.isFinite(this.spawnY)) ? this.spawnY : 0.02;
            this.z = this.spawnZ;
            this.yaw = this.spawnRotY || 0;
            this.vx = 0;
            this.vz = 0;
            this.speed = 0;
            this.yawRate = 0;
            this.isAwake = false;
            this.isDrifting = false;
            this.isBraking = false;
            this.tractionLoss = 0;
            this.steering = 0;
            this.remoteDriver = null;
            this.netTarget = null;
            this.snapshotBuffer = null;
            resetVehiclePose(this);
            if (this.group && this.group.position) {
                this.group.position.set(this.spawnX, this.y, this.spawnZ);
                this.group.rotation.y = this.spawnRotY || 0;
            }
            if (this.headBeam) {
                this.headBeam.intensity = 0;
            }
        }
    };

    World.vehicles.push(carObj);

    World.interactables.push({
        id: carObj.id,
        name: name,
        isCar: true,
        carRef: carObj,
        get prompt() {
            const banSec = getVehicleBanRemainingSec(GAME_STATE, carObj.id);
            if (banSec > 0) {
                return `🚫 Запрет на эксплуатацию ${name} (${formatBanCountdown(banSec)})`;
            }
            if (carObj.remoteDriver) {
                return `За рулём ${name} сейчас @${carObj.remoteDriver}`;
            }
            return `Сесть за правый руль ${name} (E)`;
        },
        get x() { return carObj.group.position.x; },
        get z() { return carObj.group.position.z; },
        radius: 4.5,
        onInteract: () => {
            const banSec = getVehicleBanRemainingSec(GAME_STATE, carObj.id);
            if (banSec > 0) {
                showToast(`🚫 На ${carObj.name} наложен запрет на эксплуатацию транспортного средства (${formatBanCountdown(banSec)})`, 'red', 3500);
                return;
            }
            if (carObj.remoteDriver && carObj.remoteDriver !== GAME_STATE.username) {
                showToast(`⚠️ За рулём ${carObj.name} уже сидит @${carObj.remoteDriver}!`, 'amber');
                return;
            }
            if (onToggleDrive) onToggleDrive(carObj);
        }
    });

    return carObj;
}

export function toggleVehicleDrive(carObj, onSendSnapshot = null, options = {}) {
    let sendSnapshotFn = onSendSnapshot;
    let opts = options || {};
    if (sendSnapshotFn && typeof sendSnapshotFn === 'object' && typeof sendSnapshotFn !== 'function') {
        opts = sendSnapshotFn;
        sendSnapshotFn = null;
    }
    const force = Boolean(opts && opts.force);
    const silent = Boolean(opts && opts.silent);
    const skipSnapshot = Boolean(opts && opts.skipSnapshot);
    if (!force && GAME_STATE.activePoliceEncounter && GAME_STATE.activePoliceEncounter.stage !== 'resolved') {
        showToast('⚠️ Сначала ответьте полицейскому!', 'amber', 1500);
        return false;
    }
    if (!force && GAME_STATE.policeFineSequence && GAME_STATE.policeFineSequence.active) {
        showToast('⚠️ Сначала завершите оформление с ДПС!', 'amber', 1500);
        return false;
    }

    const speedBox = (typeof document !== 'undefined') ? document.getElementById('speedometer-box') : null;
    const mobilePedals = (typeof document !== 'undefined') ? document.getElementById('mobile-car-pedals') : null;
    const jumpBtn = (typeof document !== 'undefined') ? document.getElementById('btn-action-jump') : null;
    const actionBtnLabel = (typeof document !== 'undefined') ? document.getElementById('action-btn-label') : null;
    if (!silent) SoundManager.playActionSound('car');

    dismissInteractionPrompt();

    if (GAME_STATE.inVehicle) {
        const leavingVehicle = GAME_STATE.inVehicle;
        leavingVehicle._lastExitTime = Date.now();
        leavingVehicle.speed = 0;
        leavingVehicle.vx = 0;
        leavingVehicle.vz = 0;
        leavingVehicle.yawRate = 0;
        leavingVehicle.isAwake = false;
        leavingVehicle.isDrifting = false;
        leavingVehicle.isBraking = false;
        leavingVehicle.tractionLoss = 0;
        resetVehiclePose(leavingVehicle);

        if (!skipSnapshot && sendSnapshotFn) sendSnapshotFn(true);

        const hasCustomExit = opts.exitPos && Number.isFinite(Number(opts.exitPos.x)) && Number.isFinite(Number(opts.exitPos.z));
        const exitX = hasCustomExit ? Number(opts.exitPos.x) : leavingVehicle.group.position.x - 2.6;
        const exitZ = hasCustomExit ? Number(opts.exitPos.z) : leavingVehicle.group.position.z;
        Player.position.set(exitX, 0, exitZ);
        if (Player.velocity && typeof Player.velocity.set === 'function') {
            Player.velocity.set(0, 0, 0);
        } else if (Player.velocity) {
            Player.velocity.x = 0;
            Player.velocity.y = 0;
            Player.velocity.z = 0;
        }
        if (hasCustomExit && Number.isFinite(Number(opts.exitPos.yaw))) {
            Player.rotationY = Number(opts.exitPos.yaw);
        }
        if (Player.group) {
            Player.group.visible = true;
            if (Player.group.position && typeof Player.group.position.copy === 'function') {
                Player.group.position.copy(Player.position);
            } else if (Player.group.position && typeof Player.group.position.set === 'function') {
                Player.group.position.set(exitX, 0, exitZ);
            }
            if (Player.group.rotation) {
                Player.group.rotation.y = Player.rotationY || 0;
            }
        }
        GAME_STATE.inVehicle = null;
        clearJumpAndBrakeInput();
        resetDpadTurnSmoothing();
        GAME_STATE.keys.w = GAME_STATE.keys.s = false;
        SoundManager.updateVehicleAudio(null, false, false, false, false);
        if (speedBox) {
            speedBox.classList.add('hidden');
            speedBox.classList?.remove('border-rose-500/80', 'bg-rose-950/80');
        }
        if (typeof document !== 'undefined') {
            const speedVal = document.getElementById('speed-value');
            if (speedVal && speedVal.classList) {
                speedVal.classList.remove('text-rose-400');
                speedVal.classList.add('text-white');
            }
        }
        if (mobilePedals) mobilePedals.classList.add('hidden');
        if (jumpBtn) jumpBtn.classList.remove('hidden');
        if (actionBtnLabel) actionBtnLabel.textContent = 'Действие (E)';
        if (!silent) {
            showToast(`🚶 @${GAME_STATE.username} вышел на променад Набки`, 'sky');
        }
        showLocalLabels(LOCAL_LABEL_EXIT_VEHICLE_DURATION_MS);
        if (!skipSnapshot && sendSnapshotFn) sendSnapshotFn(true);
    } else {
        const banSec = !force ? getVehicleBanRemainingSec(GAME_STATE, carObj.id) : 0;
        if (banSec > 0) {
            showToast(`🚫 На ${carObj.name} наложен запрет на эксплуатацию транспортного средства (${formatBanCountdown(banSec)})`, 'red', 3500);
            return false;
        }
        if (carObj.remoteDriver && carObj.remoteDriver !== GAME_STATE.username) {
            showToast(`⚠️ Машина занята игроком @${carObj.remoteDriver}`, 'amber');
            return false;
        }
        if (GAME_STATE.activeNpcChat && (!GAME_STATE.activePoliceEncounter || GAME_STATE.activePoliceEncounter.stage === 'resolved')) {
            closeNpcDialogue();
        }
        GAME_STATE.inVehicle = carObj;
        clearJumpAndBrakeInput();
        resetDpadTurnSmoothing();
        if (carObj.headBeam) carObj.headBeam.intensity = GAME_STATE.headlightsOn ? 1.8 : 0;
        hideLocalLabels();
        carObj.snapshotBuffer = null;
        carObj.remoteDriver = null;
        carObj.tractionLoss = 0;
        resetVehiclePose(carObj);
        if (speedBox) speedBox.classList.remove('hidden');
        if (mobilePedals) mobilePedals.classList.remove('hidden');
        if (jumpBtn) jumpBtn.classList.add('hidden');
        if (actionBtnLabel) actionBtnLabel.textContent = 'Выйти (E)';
        completePOI('jdm_drive', `🏎️ @${GAME_STATE.username} за рулём праворульного ${carObj.name}!`, 1200);
        triggerPlayerSpeech('Турер Ви на Набке! 🏎️💨');
        if (sendSnapshotFn) sendSnapshotFn(true);
    }
    return true;
}

export function updateWorldVehicles(dt, worldMap = null) {
    const now = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
    if (GAME_STATE.policeCars instanceof Map) {
        for (const car of GAME_STATE.policeCars.values()) {
            const pose = car.snapshotBuffer?.sample(now, 20);
            if (pose) {
                Object.assign(car, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw,
                    vx: pose.vx, vz: pose.vz, yaw_rate: pose.yawRate, yawRate: pose.yawRate, speed: pose.speed });
                car.group?.position?.set(car.x, car.y, car.z);
                if (car.group?.rotation) car.group.rotation.y = car.yaw;
            }
        }
    }
    if (!Array.isArray(World.vehicles) || World.vehicles.length === 0) return;

    for (const car of World.vehicles) {
        const pending = car._pendingServerPoliceImpulse;
        if (!pending) continue;
        if (Date.now() > pending.expiresAt) {
            car._pendingServerPoliceImpulse = null;
            continue;
        }
        const pcar = GAME_STATE.policeCars?.get(pending.msg.police_car_id);
        if (pcar && getMinVehicleCircleGap(car, pcar) <= 0.35) {
            applyVehicleImpulse(car, pending.msg);
            car._pendingServerPoliceImpulse = null;
        }
    }

    let input = null;
    let isBoostActive = false;
    let throttle = 0;
    let turn = 0;
    let isHandbrakeActive = false;

    if (GAME_STATE.inVehicle) {
        if (!isGameplayInputSuspended()) {
            if (GAME_STATE.keys.w || GAME_STATE.joystickVector.y < -0.2) throttle += 1;
            if (GAME_STATE.keys.s || GAME_STATE.joystickVector.y > 0.2) throttle -= 1;

            const dpadSteer = sampleDpadDriveSteer(dt);
            if (dpadSteer !== 0) {
                turn = dpadSteer;
            } else {
                if (GAME_STATE.keys.a || GAME_STATE.joystickVector.x < -0.2) turn += 1;
                if (GAME_STATE.keys.d || GAME_STATE.joystickVector.x > 0.2) turn -= 1;
            }

            isBoostActive = Boolean(GAME_STATE.keys.shift || GAME_STATE.joystickSprint);
            isHandbrakeActive = Boolean(GAME_STATE.keys.space || GAME_STATE.keys.handbrake);
        } else {
            resetDpadTurnSmoothing('drive');
        }

        input = {
            throttle,
            steer: turn,
            handbrake: isHandbrakeActive,
            boost: isBoostActive
        };
    } else {
        resetDpadTurnSmoothing('drive');
    }

    const bounds = (worldMap && worldMap.bounds && worldMap.bounds.vehicle) ? worldMap.bounds.vehicle : { minX: -13, maxX: 44, minZ: -150, maxZ: 150 };

    // Sample network-controlled bodies before collision queries, never deriving
    // their velocities from smoothed mesh positions.
    for (const car of World.vehicles) {
        if (!car.remoteDriver || !car.snapshotBuffer) continue;
        const pose = car.snapshotBuffer.sample(performance.now());
        if (pose) Object.assign(car, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw,
            vx: pose.vx, vz: pose.vz, yawRate: pose.yawRate, speed: pose.speed });
    }

    // Advance fixed-step world physics for all vehicles, resolving car-to-car and obstacle collisions iteratively
    const allVehicles = (GAME_STATE.policeCars instanceof Map && GAME_STATE.policeCars.size > 0)
        ? [...World.vehicles, ...GAME_STATE.policeCars.values()]
        : World.vehicles;
    const events = stepWorldVehiclePhysics(allVehicles, dt, PhysicsEngine, bounds, GAME_STATE.inVehicle, input);

    // Trigger crash audio & particle effects for high-energy collisions
    for (const ev of events) {
        const intensity = Math.min(35, Math.abs(ev.impulse) / 750);
        if (intensity > 2.0) {
            SoundManager.playCrashSound(intensity);
            World.spawnDriftSmoke(ev.contactX, ev.contactZ);
        }
    }

    // Sync visuals and auxiliary behaviors
    for (const car of World.vehicles) {
        if (GAME_STATE.inVehicle === car) {
            if (car.isDrifting || car.isBraking) {
                const rearX = car.x - Math.sin(car.yaw) * 2.1;
                const rearZ = car.z - Math.cos(car.yaw) * 2.1;
                World.spawnDriftSmoke(rearX, rearZ);
            }
            SoundManager.updateVehicleAudio(car, throttle !== 0, car.isBraking, car.isDrifting, isBoostActive);

            // Push NPCs away from car collision hull
            const circles = getVehicleCollisionCircles(car);
            if (Array.isArray(World.npcs)) {
                for (const npc of World.npcs) {
                    const npcX = npc.group ? npc.group.position.x : (npc.position ? npc.position.x : 0);
                    const npcZ = npc.group ? npc.group.position.z : (npc.position ? npc.position.z : 0);
                    for (const c of circles) {
                        const dx = npcX - c.x;
                        const dz = npcZ - c.z;
                        const dist = Math.hypot(dx, dz);
                        const minDist = c.radius + 0.55;
                        if (dist < minDist && dist > 0.0001) {
                            const push = minDist - dist;
                            const nx = dx / dist;
                            const nz = dz / dist;
                            if (npc.group && npc.group.position) {
                                npc.group.position.x += nx * push;
                                npc.group.position.z += nz * push;
                            }
                            if (npc.position) {
                                npc.position.x += nx * push;
                                npc.position.z += nz * push;
                            }
                        }
                    }
                }
            }

            if (car.group && car.group.position) {
                const pose = renderVehiclePose(car, WorldVehiclePhysics.alpha);
                car.group.position.x = pose.x;
                car.group.position.z = pose.z;
                car.group.rotation.y = pose.yaw;
            }
        } else if (car.remoteDriver && car.netTarget) {
            car.group.position.set(car.x, car.y, car.z);
            car.group.rotation.y = car.yaw;

            if (car.headBeam) {
                car.headBeam.intensity = car.netTarget.lights ? 1.8 : 0;
            }
            if (car.netTarget.drift && Math.abs(car.speed) > 3) {
                const rearX = car.group.position.x - Math.sin(car.group.rotation.y) * 2.1;
                const rearZ = car.group.position.z - Math.cos(car.group.rotation.y) * 2.1;
                World.spawnDriftSmoke(rearX, rearZ);
            }
        } else {
            // Unoccupied car: sync visuals
            if (car.group && car.group.position) {
                const pose = renderVehiclePose(car, WorldVehiclePhysics.alpha);
                car.group.position.x = pose.x;
                car.group.position.z = pose.z;
                car.group.rotation.y = pose.yaw;
            }
        }
    }
}

export const NPC_CONFIG = {
    minX: -12.5,   // Avoid seaside balustrade & beach steps
    maxX: 12.0,    // Avoid eastern roadway (curb at 14.5, road starts at 15.0)
    minZ: -130.0,  // Promenade north boundary
    maxZ: 130.0,   // Promenade south boundary
    minDistanceBetweenNPCs: 1.35, // Distance to keep between NPCs
    collisionRadius: 0.55,
    minDistanceToPlayer: 1.05,
    minDistanceToVehicle: 2.4
};

export function initPromenadeNPCs(dialoguePool = [], npcConfig = {}) {
    const colors = npcConfig.colors || [0xe11d48, 0x2563eb, 0x059669, 0xd97706, 0x7c3aed, 0x0891b2, 0x0d9488];
    const count = npcConfig.count || 14;
    const npcLabelsContainer = typeof document !== 'undefined' ? document.getElementById('npc-labels-container') : null;

    for (let i = 0; i < count; i++) {
        const persona = dialoguePool[i % dialoguePool.length];
        if (!persona) continue;
        const npcColor = colors[i % colors.length];
        const g = (typeof THREE !== 'undefined')
            ? ModelLoader.instantiate('models/npc.glb', () => ModelBuilders.npc(npcColor))
            : { position: { x: 0, y: 0, z: 0 }, rotation: { y: 0 }, add() {} };
        const startZ = -110 + i * 16;
        const laneX = -7.5 + (i % 3) * 4.5;
        g.position.x = laneX;
        g.position.y = 0;
        g.position.z = startZ;

        const initialHeading = i % 2 === 0 ? 0 : Math.PI;
        g.rotation.y = initialHeading;

        if (typeof THREE !== 'undefined') {
            const bodyNode = g.getObjectByName ? g.getObjectByName('body') : null;
            if (bodyNode && bodyNode.material) {
                bodyNode.material = bodyNode.material.clone();
                bodyNode.material.color.setHex(npcColor);
            }
            if (World && World.scene) World.scene.add(g);
        }

        let labelEl = null;
        if (typeof document !== 'undefined') {
            labelEl = document.createElement('div');
            labelEl.className = 'absolute top-0 left-0 -translate-x-1/2 -translate-y-full bg-slate-950/85 border border-sky-400/50 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow flex items-center gap-1 whitespace-nowrap transition-opacity duration-150';

            const emojiSpan = document.createElement('span');
            emojiSpan.textContent = persona.emoji;
            const nameSpan = document.createElement('span');
            nameSpan.textContent = persona.name;
            const keySpan = document.createElement('span');
            keySpan.className = 'text-amber-300 font-mono-code';
            keySpan.textContent = '[E]';
            labelEl.append(emojiSpan, nameSpan, keySpan);

            if (npcLabelsContainer) npcLabelsContainer.appendChild(labelEl);
        }

        const npcObj = {
            id: 'npc_' + i,
            group: g,
            heading: initialHeading,
            dir: i % 2 === 0 ? 1 : -1,
            speed: 1.4 + (i % 3) * 0.35,
            state: (i % 4 === 0) ? 'idle' : 'walking',
            stateTimer: 2.0 + (i % 5) * 1.2,
            stuckTimer: 0,
            lastX: laneX,
            lastZ: startZ,
            collisionRadius: NPC_CONFIG.collisionRadius,
            walkCycle: (i * 1.3),
            persona,
            labelEl,
            chatStage: 'opening',
            chatHistory: [
                { role: 'model', text: persona.opening }
            ]
        };

        if (World && Array.isArray(World.npcs)) {
            World.npcs.push(npcObj);
        }
    }
}

/**
 * Resolves mutual collision and personal space keeping between NPCs.
 * Prevents NPCs from walking through each other and pushes overlapping NPCs apart.
 */
export function resolveNpcToNpcCollisions(npcs = [], activeChatNpc = null, minDist = NPC_CONFIG.minDistanceBetweenNPCs) {
    if (!Array.isArray(npcs) || npcs.length < 2) return;
    const minDistSq = minDist * minDist;

    for (let i = 0; i < npcs.length; i++) {
        const npcA = npcs[i];
        const posA = npcA.group ? npcA.group.position : (npcA.position || null);
        if (!posA) continue;

        for (let j = i + 1; j < npcs.length; j++) {
            const npcB = npcs[j];
            const posB = npcB.group ? npcB.group.position : (npcB.position || null);
            if (!posB) continue;

            const dx = posB.x - posA.x;
            const dz = posB.z - posA.z;
            const distSq = dx * dx + dz * dz;

            if (distSq < minDistSq) {
                const dist = Math.sqrt(distSq);
                const overlap = minDist - dist;
                const nx = dist > 0.0001 ? dx / dist : (i % 2 === 0 ? 1 : -1);
                const nz = dist > 0.0001 ? dz / dist : 0;

                const isChatA = activeChatNpc === npcA;
                const isChatB = activeChatNpc === npcB;

                if (isChatA && !isChatB) {
                    posB.x += nx * overlap;
                    posB.z += nz * overlap;
                } else if (!isChatA && isChatB) {
                    posA.x -= nx * overlap;
                    posA.z -= nz * overlap;
                } else {
                    posA.x -= nx * overlap * 0.5;
                    posA.z -= nz * overlap * 0.5;
                    posB.x += nx * overlap * 0.5;
                    posB.z += nz * overlap * 0.5;
                }

                // If both are walking, deflect headings away to steer around each other
                if (npcA.state === 'walking' && npcB.state === 'walking') {
                    const vAx = Math.sin(npcA.heading || 0);
                    const vAz = Math.cos(npcA.heading || 0);
                    const vBx = Math.sin(npcB.heading || 0);
                    const vBz = Math.cos(npcB.heading || 0);

                    const relVx = vBx - vAx;
                    const relVz = vBz - vAz;
                    const closingSpeed = -(relVx * nx + relVz * nz);

                    if (closingSpeed > 0) {
                        const cross = vAx * nz - vAz * nx;
                        const steerSign = cross >= 0 ? 1 : -1;
                        npcA.heading = ((npcA.heading || 0) + steerSign * 0.4 + Math.PI * 2) % (Math.PI * 2);
                        npcB.heading = ((npcB.heading || 0) - steerSign * 0.4 + Math.PI * 2) % (Math.PI * 2);
                    }
                }
            }
        }
    }
}

/**
 * Chooses a new heading for an NPC biased along the promenade corridor.
 */
export function pickNpcHeading(npc, randomFn = Math.random) {
    const pos = npc.group ? npc.group.position : (npc.position || { x: 0, z: 0 });
    const z = pos.z !== undefined ? pos.z : 0;
    const x = pos.x !== undefined ? pos.x : 0;

    // Default flow: 0 is south (+Z), PI is north (-Z)
    let baseDir = randomFn() < 0.5 ? 0 : Math.PI;
    if (z > 95) baseDir = Math.PI; // near south edge, go north
    else if (z < -95) baseDir = 0; // near north edge, go south

    // Add wander angle (-55° to +55°)
    let heading = baseDir + (randomFn() - 0.5) * 1.9;

    // Steer away from edges
    if (x > 8) {
        heading -= randomFn() * 0.8;
    } else if (x < -8) {
        heading += randomFn() * 0.8;
    }

    return (heading + Math.PI * 2) % (Math.PI * 2);
}

/**
 * Updates all promenade NPCs:
 * - Distance keeping and collision detection between NPCs
 * - Random walking, stopping (idle state), direction changes
 * - Wall/obstacle avoidance so NPCs do not get stuck
 * - Enforcing bounds to stay on the paved promenade (avoid road and sea)
 */
export function updatePromenadeNPCs({
    npcs = [],
    dt = 0.016,
    playerPos = null,
    inVehicle = false,
    vehicles = [],
    activeChatNpc = null,
    bounds = NPC_CONFIG,
    randomFn = Math.random
} = {}) {
    if (!Array.isArray(npcs) || npcs.length === 0) return;

    for (let i = 0; i < npcs.length; i++) {
        const npc = npcs[i];
        const pos = npc.group ? npc.group.position : (npc.position || null);
        if (!pos) continue;

        // If player is currently talking to this NPC: halt, face player, skip autonomous walk
        if (activeChatNpc === npc && playerPos) {
            const dx = playerPos.x - pos.x;
            const dz = playerPos.z - pos.z;
            const faceYaw = Math.atan2(dx, dz);
            if (npc.group && npc.group.rotation) {
                npc.group.rotation.y = faceYaw;
            } else if (npc.rotationY !== undefined) {
                npc.rotationY = faceYaw;
            }
            npc.heading = faceYaw;
            npc.state = 'idle';
            npc.stateTimer = 5.0;
            if (npc.group && npc.group.position) npc.group.position.y = 0;
            continue;
        }

        // Initialize state fields if not set
        if (!npc.state) npc.state = (i % 4 === 0) ? 'idle' : 'walking';
        if (npc.heading === undefined) npc.heading = (i % 2 === 0 ? 0 : Math.PI);
        if (npc.stateTimer === undefined) npc.stateTimer = 2.0 + randomFn() * 4.0;
        if (npc.speed === undefined) npc.speed = 1.4 + (i % 3) * 0.35;
        if (npc.collisionRadius === undefined) npc.collisionRadius = bounds.collisionRadius || 0.55;
        if (npc.lastX === undefined) { npc.lastX = pos.x; npc.lastZ = pos.z; }

        // State machine timer
        npc.stateTimer -= dt;
        if (npc.stateTimer <= 0) {
            if (npc.state === 'walking') {
                // 40% chance to pause/idle for 2.0 - 5.0s, or pick a new heading and keep walking
                if (randomFn() < 0.4) {
                    npc.state = 'idle';
                    npc.stateTimer = 2.0 + randomFn() * 3.5;
                } else {
                    npc.heading = pickNpcHeading(npc, randomFn);
                    npc.stateTimer = 4.0 + randomFn() * 6.0;
                }
            } else {
                // In idle: resume walking
                npc.state = 'walking';
                npc.heading = pickNpcHeading(npc, randomFn);
                npc.stateTimer = 4.0 + randomFn() * 7.0;
            }
        }

        // Movement step if walking
        const prevX = pos.x;
        const prevZ = pos.z;

        if (npc.state === 'walking') {
            const vx = Math.sin(npc.heading) * npc.speed;
            const vz = Math.cos(npc.heading) * npc.speed;
            pos.x += vx * dt;
            pos.z += vz * dt;

            npc.walkCycle = (npc.walkCycle || 0) + dt * 6.5;
            if (npc.group && npc.group.position) {
                npc.group.position.y = Math.abs(Math.sin(npc.walkCycle)) * 0.05;
            }
        } else {
            if (npc.group && npc.group.position) npc.group.position.y = 0;
        }

        // 1. Static world collider collision (buildings, stalls, statues, fountain rim)
        const hitWall = PhysicsEngine.resolveWorldCollision(pos, npc.collisionRadius, 0);
        if (hitWall) {
            // Hit an obstacle: immediately change direction away from the wall
            npc.heading = ((npc.heading || 0) + Math.PI * 0.65 + randomFn() * Math.PI * 0.7) % (Math.PI * 2);
            npc.state = 'walking';
            npc.stateTimer = 2.5 + randomFn() * 3.5;
            npc.stuckTimer = 0;
        }

        // Detect if stuck (attempting to walk but not moving)
        const movedDist = Math.hypot(pos.x - prevX, pos.z - prevZ);
        if (npc.state === 'walking' && movedDist < npc.speed * dt * 0.2) {
            npc.stuckTimer = (npc.stuckTimer || 0) + dt;
            if (npc.stuckTimer > 0.4) {
                npc.heading = pickNpcHeading(npc, randomFn);
                npc.stuckTimer = 0;
                npc.stateTimer = 3.0 + randomFn() * 3.0;
            }
        } else {
            npc.stuckTimer = 0;
        }
        npc.lastX = pos.x;
        npc.lastZ = pos.z;

        // 2. Keep on Paved Area (Avoid road on East and sea/beach on West)
        if (pos.x < bounds.minX) {
            pos.x = bounds.minX;
            // Heading towards East (+X)
            npc.heading = (Math.PI * 0.5 + (randomFn() - 0.5) * 1.0 + Math.PI * 2) % (Math.PI * 2);
            npc.stateTimer = 3.0 + randomFn() * 3.0;
        } else if (pos.x > bounds.maxX) {
            pos.x = bounds.maxX;
            // Heading towards West (-X)
            npc.heading = (-Math.PI * 0.5 + (randomFn() - 0.5) * 1.0 + Math.PI * 2) % (Math.PI * 2);
            npc.stateTimer = 3.0 + randomFn() * 3.0;
        }

        if (pos.z < bounds.minZ) {
            pos.z = bounds.minZ;
            // Heading towards South (+Z)
            npc.heading = (0 + (randomFn() - 0.5) * 1.0 + Math.PI * 2) % (Math.PI * 2);
            npc.stateTimer = 3.0 + randomFn() * 3.0;
        } else if (pos.z > bounds.maxZ) {
            pos.z = bounds.maxZ;
            // Heading towards North (-Z)
            npc.heading = (Math.PI + (randomFn() - 0.5) * 1.0 + Math.PI * 2) % (Math.PI * 2);
            npc.stateTimer = 3.0 + randomFn() * 3.0;
        }

        // 3. Central Fountain ring avoidance (radius ~9.8m, center at 0, 0)
        const distFountain = Math.hypot(pos.x, pos.z);
        if (distFountain < 10.8) {
            const pushDir = pos.x >= 0 ? 1 : -1;
            pos.x += pushDir * npc.speed * dt * 1.2;
            if (distFountain < 10.2) {
                npc.heading = ((npc.heading || 0) + Math.PI * 0.5) % (Math.PI * 2);
            }
        }

        // 4. Avoid Player
        if (playerPos && !inVehicle) {
            const dxP = pos.x - playerPos.x;
            const dzP = pos.z - playerPos.z;
            const distP = Math.hypot(dxP, dzP);
            if (distP < bounds.minDistanceToPlayer && distP > 0.0001) {
                pos.x = playerPos.x + (dxP / distP) * bounds.minDistanceToPlayer;
                pos.z = playerPos.z + (dzP / distP) * bounds.minDistanceToPlayer;
            }
        }

        // 5. Avoid Vehicles
        if (Array.isArray(vehicles)) {
            for (const v of vehicles) {
                const vPos = v.group ? v.group.position : (v.position || v);
                if (!vPos) continue;
                const dxV = pos.x - vPos.x;
                const dzV = pos.z - vPos.z;
                const distV = Math.hypot(dxV, dzV);
                if (distV < bounds.minDistanceToVehicle && distV > 0.0001) {
                    pos.x = vPos.x + (dxV / distV) * bounds.minDistanceToVehicle;
                    pos.z = vPos.z + (dzV / distV) * bounds.minDistanceToVehicle;
                    if (npc.state === 'walking') {
                        npc.heading = ((npc.heading || 0) + Math.PI * 0.6) % (Math.PI * 2);
                    }
                }
            }
        }

        // Visual rotation alignment
        if (npc.group && npc.group.rotation) {
            if (npc.state === 'walking') {
                let rotDiff = npc.heading - npc.group.rotation.y;
                rotDiff = Math.atan2(Math.sin(rotDiff), Math.cos(rotDiff));
                npc.group.rotation.y += rotDiff * Math.min(1, dt * 8);
            }
        } else if (npc.rotationY !== undefined && npc.state === 'walking') {
            let rotDiff = npc.heading - npc.rotationY;
            rotDiff = Math.atan2(Math.sin(rotDiff), Math.cos(rotDiff));
            npc.rotationY += rotDiff * Math.min(1, dt * 8);
        }
    }

    // 6. Mutual NPC-to-NPC collision detection and personal distance keeping
    resolveNpcToNpcCollisions(npcs, activeChatNpc, bounds.minDistanceBetweenNPCs);

    // Final boundary clamp after NPC-to-NPC separation
    for (let i = 0; i < npcs.length; i++) {
        const pos = npcs[i].group ? npcs[i].group.position : (npcs[i].position || null);
        if (pos) {
            pos.x = Math.max(bounds.minX, Math.min(bounds.maxX, pos.x));
            pos.z = Math.max(bounds.minZ, Math.min(bounds.maxZ, pos.z));
        }
    }
}


export function selectValidSpawnPoint({
    spawnPoints = [],
    remotePlayers = null,
    npcs = [],
    vehicles = [],
    randomFn = Math.random
} = {}) {
    if (!Array.isArray(spawnPoints) || spawnPoints.length === 0) {
        return { x: 0, y: 0, z: 22, yaw: Math.PI };
    }

    const isPointOccupied = (x, z, minDistance = 2.5) => {
        if (remotePlayers) {
            const players = remotePlayers.values ? Array.from(remotePlayers.values()) : (Array.isArray(remotePlayers) ? remotePlayers : []);
            for (const rp of players) {
                const rpPos = (rp.group && rp.group.position) || rp.target || null;
                if (rpPos && Math.hypot(x - rpPos.x, z - rpPos.z) < minDistance) {
                    return true;
                }
            }
        }
        if (Array.isArray(npcs)) {
            for (const npc of npcs) {
                const nPos = npc.group ? npc.group.position : npc.position;
                if (nPos && Math.hypot(x - nPos.x, z - nPos.z) < minDistance) {
                    return true;
                }
            }
        }
        if (Array.isArray(vehicles)) {
            for (const v of vehicles) {
                const vPos = v.group ? v.group.position : v;
                if (vPos && Math.hypot(x - vPos.x, z - vPos.z) < minDistance) {
                    return true;
                }
            }
        }
        return false;
    };

    // Pick a random starting index
    const startIndex = Math.floor(randomFn() * spawnPoints.length);
    const order = [];
    for (let i = 0; i < spawnPoints.length; i++) {
        order.push(spawnPoints[(startIndex + i) % spawnPoints.length]);
    }

    // Check primary spawn candidates
    for (const sp of order) {
        if (!isPointOccupied(sp.x, sp.z, 2.5)) {
            return { x: sp.x, y: sp.y || 0, z: sp.z, yaw: sp.yaw !== undefined ? sp.yaw : Math.PI };
        }
    }

    // If all exact points are occupied, search nearby around the first preferred point
    const base = order[0];
    const testOffsets = [
        [2.5, 0], [-2.5, 0], [0, 2.5], [0, -2.5],
        [2.2, 2.2], [-2.2, 2.2], [2.2, -2.2], [-2.2, -2.2],
        [4.0, 0], [-4.0, 0], [0, 4.0], [0, -4.0]
    ];

    for (const [ox, oz] of testOffsets) {
        const candX = base.x + ox;
        const candZ = base.z + oz;
        if (!isPointOccupied(candX, candZ, 2.2)) {
            return { x: candX, y: base.y || 0, z: candZ, yaw: base.yaw !== undefined ? base.yaw : Math.PI };
        }
    }

    return { x: base.x, y: base.y || 0, z: base.z, yaw: base.yaw !== undefined ? base.yaw : Math.PI };
}

export function revalidatePlayerSpawn(worldMap = {}, remotePlayers = null, randomFn = Math.random) {
    if (GAME_STATE.inVehicle || !Player.position) return false;
    const spawnPoints = Array.isArray(worldMap.spawnPoints) ? worldMap.spawnPoints : (worldMap.playerSpawn ? [worldMap.playerSpawn] : []);
    if (!spawnPoints.length) return false;

    const x = Player.position.x;
    const z = Player.position.z;
    let isOccupied = false;

    if (remotePlayers) {
        const players = remotePlayers.values ? Array.from(remotePlayers.values()) : (Array.isArray(remotePlayers) ? remotePlayers : []);
        for (const rp of players) {
            const rpPos = (rp.group && rp.group.position) || rp.target || null;
            if (rpPos && Math.hypot(x - rpPos.x, z - rpPos.z) < 2.5) {
                isOccupied = true;
                break;
            }
        }
    }
    if (!isOccupied && Array.isArray(World.vehicles)) {
        for (const v of World.vehicles) {
            const vPos = v.group ? v.group.position : v;
            if (vPos && Math.hypot(x - vPos.x, z - vPos.z) < 2.5) {
                isOccupied = true;
                break;
            }
        }
    }
    if (!isOccupied && Array.isArray(World.npcs)) {
        for (const npc of World.npcs) {
            const nPos = npc.group ? npc.group.position : npc.position;
            if (nPos && Math.hypot(x - nPos.x, z - nPos.z) < 2.5) {
                isOccupied = true;
                break;
            }
        }
    }

    if (!isOccupied) return false;

    const chosen = selectValidSpawnPoint({
        spawnPoints,
        remotePlayers,
        npcs: World.npcs,
        vehicles: World.vehicles,
        randomFn
    });

    Player.position.set(chosen.x, chosen.y || 0, chosen.z);
    Player.rotationY = chosen.yaw !== undefined ? chosen.yaw : Math.PI;
    if (Player.group) {
        Player.group.position.copy(Player.position);
        Player.group.rotation.y = Player.rotationY;
    }
    if (Dunya && Dunya.position) {
        const dunyaOffsetX = 1.3 * Math.cos(Player.rotationY + Math.PI / 2);
        const dunyaOffsetZ = 1.3 * Math.sin(Player.rotationY + Math.PI / 2);
        Dunya.position.set(Player.position.x + dunyaOffsetX, 0, Player.position.z + dunyaOffsetZ);
        Dunya.rotationY = Player.rotationY;
        if (Dunya.group) {
            Dunya.group.position.copy(Dunya.position);
            Dunya.group.rotation.y = Dunya.rotationY;
        }
    }
    return true;
}

function disposePoliceEntity(entity) {
    if (!entity) return;
    if (entity.group) {
        if (World.scene && typeof World.scene.remove === 'function') {
            World.scene.remove(entity.group);
        }
        if (typeof entity.group.traverse === 'function') {
            entity.group.traverse(child => {
                if (child.geometry && typeof child.geometry.dispose === 'function') {
                    child.geometry.dispose();
                }
                if (child.material) {
                    if (Array.isArray(child.material)) {
                        child.material.forEach(mat => {
                            if (mat.map && typeof mat.map.dispose === 'function') mat.map.dispose();
                            if (typeof mat.dispose === 'function') mat.dispose();
                        });
                    } else {
                        if (child.material.map && typeof child.material.map.dispose === 'function') {
                            child.material.map.dispose();
                        }
                        if (typeof child.material.dispose === 'function') {
                            child.material.dispose();
                        }
                    }
                }
            });
        }
    }
    if (entity.labelEl && typeof entity.labelEl.remove === 'function') {
        entity.labelEl.remove();
    }
    entity.labelEl = null;
}

export function replicatePoliceState(msg) {
    const res = applyPoliceStateSnapshot(GAME_STATE, msg);
    if (!res.applied) return false;

    if (GAME_STATE.christmas && (GAME_STATE.activePoliceEncounter || GAME_STATE.policeFineSequence?.active)) {
        closeNpcDialogue({ force: true });
    }
    SoundManager.setWinterWind(GAME_STATE.christmas);
    for (const removedCop of res.removedCops) {
        disposePoliceEntity(removedCop);
    }
    for (const removedCar of res.removedCars) {
        disposePoliceEntity(removedCar);
    }

    const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
    const npcLabelsContainer = (typeof document !== 'undefined' && typeof document.getElementById === 'function')
        ? document.getElementById('npc-labels-container')
        : null;

    for (const cop of GAME_STATE.policeCops.values()) {
        if (!cop._initialized) {
            cop._initialized = true;
            cop.walkCycle = cop.walkCycle || 0;
            cop.renderPosition = { x: cop.x, y: cop.y, z: cop.z };
            if (typeof THREE !== 'undefined' && World.scene) {
                const g = ModelLoader.instantiate('models/police_officer.glb', () => ModelBuilders.police_officer());
                g.position.set(cop.x, cop.y, cop.z);
                if (g.rotation) {
                    g.rotation.order = 'YXZ';
                    g.rotation.y = cop.yaw;
                }
                cop.group = g;
                cop.head = g.getObjectByName?.('head') || new THREE.Group();
                cop.leftArm = g.getObjectByName?.('leftArm') || new THREE.Group();
                cop.rightArm = g.getObjectByName?.('rightArm') || new THREE.Group();
                cop.leftLeg = g.getObjectByName?.('leftLeg') || new THREE.Group();
                cop.rightLeg = g.getObjectByName?.('rightLeg') || new THREE.Group();
                World.scene.add(g);
            } else {
                cop.group = {
                    position: {
                        x: cop.x, y: cop.y, z: cop.z,
                        set(x, y, z) { this.x = x; this.y = y; this.z = z; }
                    },
                    rotation: { y: cop.yaw }
                };
                cop.head = { rotation: { x: 0, y: 0 } };
                cop.leftArm = { rotation: { x: 0 } };
                cop.rightArm = { rotation: { x: 0 } };
                cop.leftLeg = { rotation: { x: 0 } };
                cop.rightLeg = { rotation: { x: 0 } };
            }

            if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                const labelEl = document.createElement('div');
                labelEl.className = 'absolute top-0 left-0 -translate-x-1/2 -translate-y-full bg-slate-950/90 border border-blue-400/70 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow flex items-center gap-1 whitespace-nowrap transition-opacity duration-150';
                const iconSpan = document.createElement('span');
                iconSpan.textContent = '👮';
                const nameSpan = document.createElement('span');
                nameSpan.textContent = cop.name || 'Полиция';
                labelEl.append(iconSpan, nameSpan);
                if (npcLabelsContainer) npcLabelsContainer.appendChild(labelEl);
                cop.labelEl = labelEl;
            }
        }

        if (cop.festive !== GAME_STATE.christmas) {
            dressOfficer(cop.head, GAME_STATE.christmas);
            cop.festive = GAME_STATE.christmas;
        }
        cop.target = {
            x: cop.x,
            y: cop.y,
            z: cop.z,
            vx: cop.vx,
            vz: cop.vz,
            yaw: cop.yaw,
            state: cop.state,
            anim: cop.anim,
            target_user: cop.target_user,
            timestamp: now
        };
    }

    for (const car of GAME_STATE.policeCars.values()) {
        if (!car._initialized) {
            car._initialized = true;
            car.driveable = false;
            car.isPolice = true;
            car.isServerControlled = true;
            car.remoteDriver = null;
            car.mass = (Number.isFinite(car.mass) && car.mass > 10) ? car.mass : POLICE_CAR_SPECS.mass;
            car.length = POLICE_CAR_SPECS.length;
            car.width = POLICE_CAR_SPECS.width;
            car.axleOffset = POLICE_CAR_SPECS.axleOffset;
            car.collisionRadius = POLICE_CAR_SPECS.collisionRadius;
            car.yawInertia = car.mass * (car.width * car.width + car.length * car.length) / 12;
            car.yawRate = car.yaw_rate || 0;
            car.snapshotBuffer = new VehicleSnapshotBuffer();

            if (typeof THREE !== 'undefined' && World.scene) {
                const g = ModelLoader.instantiate('models/police_car.glb', () => ModelBuilders.police_car(car.id));
                g.position.set(car.x, car.y, car.z);
                if (g.rotation) g.rotation.y = car.yaw;
                car.group = g;
                car.lightbarRed = g.getObjectByName?.('lightbar_red') || null;
                car.lightbarBlue = g.getObjectByName?.('lightbar_blue') || null;
                World.scene.add(g);
            } else {
                car.group = {
                    position: {
                        x: car.x, y: car.y, z: car.z,
                        set(x, y, z) { this.x = x; this.y = y; this.z = z; }
                    },
                    rotation: { y: car.yaw }
                };
                car.lightbarRed = null;
                car.lightbarBlue = null;
            }

            if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                const labelEl = document.createElement('div');
                labelEl.className = 'absolute top-0 left-0 -translate-x-1/2 -translate-y-full bg-slate-950/90 border border-blue-400/70 text-blue-100 text-[10px] font-bold px-2 py-0.5 rounded-full shadow flex items-center gap-1 whitespace-nowrap transition-opacity duration-150';
                const textSpan = document.createElement('span');
                textSpan.textContent = car.state === 'chase' ? '🚓 ДПС • ПОГОНЯ!' : '🚓 ДПС';
                labelEl.appendChild(textSpan);
                if (npcLabelsContainer) npcLabelsContainer.appendChild(labelEl);
                car.labelEl = labelEl;
                car.labelTextEl = textSpan;
            }
        }

        if (car.snapshotBuffer) {
            car.snapshotBuffer.push({
                x: car.serverX ?? car.x,
                y: car.serverY ?? car.y,
                z: car.serverZ ?? car.z,
                vx: car.serverVx ?? car.vx,
                vz: car.serverVz ?? car.vz,
                yaw: car.serverYaw ?? car.yaw,
                yaw_rate: car.serverYawRate ?? car.yaw_rate ?? 0,
                speed: car.serverSpeed ?? car.speed ?? 0,
                sequence: msg.sequence,
                sample_time_ms: msg.sample_time_ms
            }, now);
        }
    }

    return true;
}

let nextGreeting = 0;
function greetNearby(entity, now, name) {
    if (!GAME_STATE.christmas || now < nextGreeting || !Player.position) return;
    const distance = Math.hypot(entity.x - Player.position.x, entity.z - Player.position.z);
    if (distance > (GAME_STATE.inVehicle ? 15 : 6)) return;
    nextGreeting = now + 30000;
    showToast(`🎅 ${name}: С праздниками! Счастливого пути!`, 'amber', 3500);
}

export function updatePoliceEntities(dt, elapsed = 0, remotePlayersMap = null) {
    const now = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();

    if (GAME_STATE.policeCops instanceof Map) {
        for (const cop of GAME_STATE.policeCops.values()) {
            const target = cop.target || cop;
            greetNearby(target, now, cop.name || 'Полицейский');
            const ageSec = Math.min(0.25, Math.max(0, (now - (target.timestamp || now)) / 1000));
            const predX = target.x + (target.vx || 0) * ageSec;
            const predZ = target.z + (target.vz || 0) * ageSec;

            if (!cop.renderPosition) {
                cop.renderPosition = { x: target.x, y: target.y, z: target.z };
            }
            const alpha = smoothingAlpha(14, dt);
            cop.renderPosition.x += (predX - cop.renderPosition.x) * alpha;
            cop.renderPosition.y += ((target.y || 0) - cop.renderPosition.y) * alpha;
            cop.renderPosition.z += (predZ - cop.renderPosition.z) * alpha;

            if (cop.group && cop.group.position) {
                cop.group.position.set(cop.renderPosition.x, cop.renderPosition.y, cop.renderPosition.z);
            }

            let desiredYaw = target.yaw || 0;
            if (target.state === 'dialogue' && target.target_user) {
                let targetPos = null;
                if (target.target_user === GAME_STATE.username && Player.position) {
                    targetPos = Player.position;
                } else if (remotePlayersMap && remotePlayersMap.get) {
                    targetPos = remotePlayersMap.get(target.target_user)?.group?.position || null;
                }
                if (targetPos) {
                    desiredYaw = Math.atan2(targetPos.x - cop.renderPosition.x, targetPos.z - cop.renderPosition.z);
                }
            }

            if (cop.group && cop.group.rotation) {
                let yawDiff = desiredYaw - (cop.group.rotation.y || 0);
                yawDiff = Math.atan2(Math.sin(yawDiff), Math.cos(yawDiff));
                cop.group.rotation.y = (cop.group.rotation.y || 0) + yawDiff * alpha;
            }

            const speed = Math.hypot(target.vx || 0, target.vz || 0);
            const isMoving = target.state === 'patrol' || target.state === 'approach' || target.state === 'chase' || speed > 0.25;
            if (isMoving) {
                const isRun = target.state === 'approach' || target.state === 'chase' || target.anim === 'run' || speed > 4.0;
                cop.walkCycle = (cop.walkCycle || 0) + dt * (isRun ? 14 : 9);
                const swing = Math.sin(cop.walkCycle) * (isRun ? 0.8 : 0.55);
                if (cop.leftLeg?.rotation) cop.leftLeg.rotation.x = swing;
                if (cop.rightLeg?.rotation) cop.rightLeg.rotation.x = -swing;
                if (cop.leftArm?.rotation) cop.leftArm.rotation.x = -swing * 0.8;
                if (cop.rightArm?.rotation) cop.rightArm.rotation.x = swing * 0.8;
            } else {
                const decay = Math.max(0, 1 - dt * 10);
                if (cop.leftLeg?.rotation) cop.leftLeg.rotation.x *= decay;
                if (cop.rightLeg?.rotation) cop.rightLeg.rotation.x *= decay;
                if (cop.leftArm?.rotation) cop.leftArm.rotation.x *= decay;
                if (cop.rightArm?.rotation) cop.rightArm.rotation.x *= decay;
            }
        }
    }

    let nearestSirenDist = Infinity;
    let nearestSirenAcoustics = null;
    const listenerCar = GAME_STATE.inVehicle;
    const listenerPos = listenerCar || Player.position;
    const listenerVel = listenerCar ? { vx: listenerCar.vx, vz: listenerCar.vz } :
        { vx: Player.velocity?.x || 0, vz: Player.velocity?.z || 0 };
    if (GAME_STATE.policeCars instanceof Map) {
        const redPhase = Math.floor(elapsed * 8) % 2 === 0;
        for (const car of GAME_STATE.policeCars.values()) {
            greetNearby(car.target || car, now, 'ДПС');
            if (car.snapshotBuffer) {
                const pose = car.snapshotBuffer.sample(now, 20);
                if (pose) {
                    car.x = pose.x;
                    car.y = pose.y;
                    car.z = pose.z;
                    car.yaw = pose.yaw;
                    car.vx = pose.vx;
                    car.vz = pose.vz;
                    car.yawRate = pose.yawRate;
                    car.yaw_rate = pose.yawRate;
                    car.speed = pose.speed;
                }
            }
            if (car.group && car.group.position) {
                car.group.position.set(car.x, car.y, car.z);
            }
            if (car.group && car.group.rotation) {
                car.group.rotation.y = car.yaw;
            }

            const emergencyActive = Boolean(car.siren || car.lights || car.state === 'chase' || car.state === 'fine_stop');
            if (car.lightbarRed && car.lightbarRed.material) {
                car.lightbarRed.material.emissiveIntensity = emergencyActive ? (redPhase ? 2.8 : 0.15) : 0.15;
            }
            if (car.lightbarBlue && car.lightbarBlue.material) {
                car.lightbarBlue.material.emissiveIntensity = emergencyActive ? (!redPhase ? 2.8 : 0.15) : 0.15;
            }

            if ((car.siren || car.state === 'chase') && listenerPos) {
                const acoustics = computePoliceSirenAcoustics({
                    sirenPos: car, sirenVel: car, listenerPos, listenerVel,
                    cameraYaw: GAME_STATE.cameraYaw || 0
                });
                if (acoustics.distance < nearestSirenDist) {
                    nearestSirenDist = acoustics.distance;
                    nearestSirenAcoustics = acoustics;
                }
            }
        }
    }

    const chaseInfo = getLocalChaseType(GAME_STATE);
    let bannerText = null;
    if (chaseInfo.carCount >= 2) {
        bannerText = 'ПОГОНЯ ДПС (2 ЭКИПАЖА) • СБРОСЬТЕ СКОРОСТЬ ИЛИ УХОДИТЕ';
    } else if (chaseInfo.byCar) {
        bannerText = 'ПОГОНЯ ДПС • ПРЕВЫШЕНИЕ СКОРОСТИ (> 40 КМ/Ч)';
    } else if (chaseInfo.onFoot) {
        bannerText = 'ПЕШАЯ ПОГОНЯ ПОЛИЦИИ • БЕГИТЕ ИЛИ СДАВАЙТЕСЬ';
    }
    updatePolicePursuitBanner(chaseInfo.chased, bannerText);
    if (nearestSirenAcoustics?.active) {
        SoundManager.playPoliceSiren?.(true, nearestSirenAcoustics.volume, nearestSirenAcoustics);
    } else {
        SoundManager.stopPoliceSiren?.();
    }
}

export function clearPoliceEntities() {
    if (GAME_STATE.policeCops instanceof Map) {
        for (const cop of GAME_STATE.policeCops.values()) {
            disposePoliceEntity(cop);
        }
    }
    if (GAME_STATE.policeCars instanceof Map) {
        for (const car of GAME_STATE.policeCars.values()) {
            disposePoliceEntity(car);
        }
    }
    resetPoliceState(GAME_STATE);
}

// ---------------------------------------------------------------------------
// Telegram Arena crowd renderer (Dynamo Stadium)
// ---------------------------------------------------------------------------

export const arenaRenderState = new Map();

const ARENA_SPEECH_DEFAULT_MS = 7000;
const ARENA_SPEECH_MISS_MS = 2000;
const ARENA_FX_DURATIONS_MS = { muzzle: 160, misfire: 600 };

function arenaNowMs() {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
}

function setArenaSpeechClass(speechBubble, prominent) {
    if (!speechBubble) return;
    speechBubble.className = prominent
        ? 'mt-1 bg-amber-400 text-slate-950 font-black uppercase text-xs px-2.5 py-1 rounded-lg shadow-md max-w-[240px] text-center break-words'
        : 'mt-1 bg-white text-slate-900 font-bold text-xs px-2.5 py-1 rounded-lg shadow-md max-w-[220px] text-center break-words';
}

function disposeArenaEntity(entity) {
    if (!entity) return;
    if (entity.activeFx && entity.group && typeof entity.group.remove === 'function') {
        entity.group.remove(entity.activeFx);
        disposeMeshResources(entity.activeFx);
        entity.activeFx = null;
    }
    if (entity.group && World.scene && typeof World.scene.remove === 'function') {
        World.scene.remove(entity.group);
    }
    disposeMeshResources(entity.group);
    if (entity.tagWrapper && typeof entity.tagWrapper.remove === 'function') {
        entity.tagWrapper.remove();
    }
    entity.tagWrapper = null;
    entity.speechBubble = null;
}

function disposeMeshResources(root) {
    if (!root || typeof root.traverse !== 'function') return;
    root.traverse(child => {
        if (child.geometry && typeof child.geometry.dispose === 'function') {
            child.geometry.dispose();
        }
        if (child.material) {
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            for (const mat of mats) {
                if (mat && mat.map && typeof mat.map.dispose === 'function') mat.map.dispose();
                if (mat && typeof mat.dispose === 'function') mat.dispose();
            }
        }
    });
}

function createArenaEntity(member) {
    const accentHex = member.accent_hex || '#38bdf8';
    const accentColorInt = parseInt(String(accentHex).replace('#', ''), 16) || 0x38bdf8;
    const displayName = member.display_name || member.id;

    let group = null;
    let riderRig = null;
    let head = null;
    let leftArm = null;
    let rightArm = null;
    let leftLeg = null;
    let rightLeg = null;
    let mustacheMesh = null;
    let revolverMesh = null;
    let horseMesh = null;
    let frontLeftLeg = null;
    let frontRightLeg = null;
    let backLeftLeg = null;
    let backRightLeg = null;

    if (typeof THREE !== 'undefined' && World.scene) {
        group = ModelLoader.instantiate('models/player.glb', () => ModelBuilders.player(displayName, accentHex));
        group.position.set(member.x || 0, member.y || 0, member.z || 0);
        group.rotation.order = 'YXZ';
        group.rotation.y = member.yaw || 0;

        const shirtTex = TextureFactory.createCustomShirtTexture(displayName, accentHex);
        const torso = group.getObjectByName ? group.getObjectByName('torso') : null;
        if (torso && torso.material) {
            if (torso.material.map && torso.material.map.flipY === false) {
                shirtTex.flipY = false;
            }
            torso.material = torso.material.clone();
            torso.material.map = shirtTex;
            torso.material.needsUpdate = true;
        }
        ['capCrown', 'capVisor', 'leftLeg_shoe', 'rightLeg_shoe'].forEach(nodeName => {
            const n = group.getObjectByName ? group.getObjectByName(nodeName) : null;
            if (n && n.material) {
                n.material = n.material.clone();
                n.material.color.setHex(accentColorInt);
            }
        });

        head = (group.getObjectByName && group.getObjectByName('head')) || new THREE.Group();
        leftArm = (group.getObjectByName && group.getObjectByName('leftArm')) || new THREE.Group();
        rightArm = (group.getObjectByName && group.getObjectByName('rightArm')) || new THREE.Group();
        leftLeg = (group.getObjectByName && group.getObjectByName('leftLeg')) || new THREE.Group();
        rightLeg = (group.getObjectByName && group.getObjectByName('rightLeg')) || new THREE.Group();

        riderRig = new THREE.Group();
        riderRig.name = 'arena_rider_rig';
        [head, leftArm, rightArm, leftLeg, rightLeg].forEach(part => {
            if (part && part.parent === group && typeof group.remove === 'function') {
                group.remove(part);
            }
            if (part && typeof riderRig.add === 'function') {
                riderRig.add(part);
            }
        });
        const torsoNode = group.getObjectByName ? group.getObjectByName('torso') : null;
        if (torsoNode && torsoNode.parent === group && typeof group.remove === 'function') {
            group.remove(torsoNode);
        }
        if (torsoNode && typeof riderRig.add === 'function') {
            riderRig.add(torsoNode);
        }
        group.add(riderRig);

        mustacheMesh = ModelBuilders.mustache();
        mustacheMesh.name = 'arena_mustache';
        mustacheMesh.position.set(0, -0.09, 0.29);
        mustacheMesh.visible = false;
        if (typeof head.add === 'function') head.add(mustacheMesh);

        revolverMesh = ModelBuilders.revolver();
        revolverMesh.name = 'arena_revolver';
        revolverMesh.position.set(0, -0.92, 0.06);
        revolverMesh.visible = false;
        if (typeof rightArm.add === 'function') rightArm.add(revolverMesh);

        horseMesh = ModelBuilders.horse();
        horseMesh.name = 'arena_horse';
        horseMesh.visible = false;
        group.add(horseMesh);

        frontLeftLeg = horseMesh.getObjectByName ? horseMesh.getObjectByName('frontLeftLeg') : null;
        frontRightLeg = horseMesh.getObjectByName ? horseMesh.getObjectByName('frontRightLeg') : null;
        backLeftLeg = horseMesh.getObjectByName ? horseMesh.getObjectByName('backLeftLeg') : null;
        backRightLeg = horseMesh.getObjectByName ? horseMesh.getObjectByName('backRightLeg') : null;

        World.scene.add(group);
    } else {
        // Headless stub
        const rot = () => ({ x: 0, y: 0, z: 0 });
        head = { rotation: rot() };
        leftArm = { rotation: rot() };
        rightArm = { rotation: rot() };
        leftLeg = { rotation: rot() };
        rightLeg = { rotation: rot() };
        mustacheMesh = { visible: false };
        revolverMesh = { visible: false };
        horseMesh = { visible: false };
        frontLeftLeg = { rotation: rot() };
        frontRightLeg = { rotation: rot() };
        backLeftLeg = { rotation: rot() };
        backRightLeg = { rotation: rot() };
        riderRig = {
            position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
            rotation: rot()
        };
        group = {
            visible: true,
            position: {
                x: member.x || 0, y: member.y || 0, z: member.z || 0,
                set(x, y, z) { this.x = x; this.y = y; this.z = z; }
            },
            rotation: rot()
        };
    }

    let tagWrapper = null;
    let speechBubble = null;
    let nameSpan = null;
    let badgeDot = null;

    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        const labelsContainer = document.getElementById('remote-players-labels-container');
        tagWrapper = document.createElement('div');
        tagWrapper.className = 'absolute top-0 left-0 -translate-x-1/2 -translate-y-full transition-opacity duration-150 flex flex-col items-center';

        const badge = document.createElement('div');
        badge.className = 'bg-slate-950/85 border border-cyan-400/60 px-2 py-0.5 rounded-full shadow-lg flex items-center gap-1.5 whitespace-nowrap';
        badgeDot = document.createElement('span');
        badgeDot.className = 'w-2 h-2 rounded-full bg-cyan-400';
        nameSpan = document.createElement('span');
        nameSpan.className = 'font-mono-code font-bold text-xs text-white tracking-tight';
        nameSpan.textContent = member.username ? '@' + member.username : displayName;
        badge.appendChild(badgeDot);
        badge.appendChild(nameSpan);

        speechBubble = document.createElement('div');
        setArenaSpeechClass(speechBubble, false);
        speechBubble.classList.add('hidden');

        tagWrapper.appendChild(badge);
        tagWrapper.appendChild(speechBubble);
        if (labelsContainer) labelsContainer.appendChild(tagWrapper);
    }

    return {
        id: member.id,
        group,
        riderRig,
        head,
        leftArm,
        rightArm,
        leftLeg,
        rightLeg,
        mustacheMesh,
        revolverMesh,
        horseMesh,
        frontLeftLeg,
        frontRightLeg,
        backLeftLeg,
        backRightLeg,
        tagWrapper,
        speechBubble,
        nameSpan,
        badgeDot,
        displayName,
        lastSpeechSeq: -1,
        lastSpeechText: '',
        speechUntil: 0,
        speechProminent: false,
        lastPose: '',
        renderPosition: { x: member.x || 0, y: member.y || 0, z: member.z || 0 },
        activeFx: null,
        activeFxUntil: 0,
        activeFxKind: ''
    };
}

export function triggerArenaFX(memberId, kind) {
    const entity = arenaRenderState.get(String(memberId));
    if (!entity) return;
    const duration = ARENA_FX_DURATIONS_MS[kind] || 200;
    const now = arenaNowMs();

    if (entity.activeFx && entity.group && typeof entity.group.remove === 'function') {
        entity.group.remove(entity.activeFx);
        disposeMeshResources(entity.activeFx);
        entity.activeFx = null;
    }

    if (typeof THREE === 'undefined' || !entity.group) {
        entity.activeFxKind = kind;
        entity.activeFxUntil = now + duration;
        return;
    }

    let mesh = null;
    if (kind === 'muzzle') {
        mesh = new THREE.Mesh(
            new THREE.SphereGeometry(0.20, 6, 5),
            new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.95 })
        );
        mesh.position.set(0, 1.95, 1.05);
        mesh.scale.set(1.2, 0.9, 1.8);
    } else {
        mesh = new THREE.Mesh(
            new THREE.SphereGeometry(0.16, 8, 6),
            new THREE.MeshBasicMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.65 })
        );
        mesh.position.set(0, 1.9, 0.92);
    }
    mesh.name = `arena_fx_${kind}`;
    if (typeof entity.group.add === 'function') {
        entity.group.add(mesh);
    }
    entity.activeFx = mesh;
    entity.activeFxUntil = now + duration;
    entity.activeFxKind = kind;
}

export function updateArenaEntities(dt = 0, elapsed = 0) {
    const members = GAME_STATE.arenaMembers;
    if (!(members instanceof Map)) return;
    const now = arenaNowMs();

    // Dispose entities whose members left.
    for (const id of Array.from(arenaRenderState.keys())) {
        if (!members.has(id)) {
            const ent = arenaRenderState.get(id);
            arenaRenderState.delete(id);
            disposeArenaEntity(ent);
        }
    }

    for (const member of members.values()) {
        if (!member || !member.id) continue;
        let entity = arenaRenderState.get(member.id);
        if (!entity) {
            entity = createArenaEntity(member);
            arenaRenderState.set(member.id, entity);
        }

        // Update label text safely via textContent.
        const labelText = member.username ? '@' + member.username : (member.display_name || member.id);
        if (entity.nameSpan && entity.nameSpan.textContent !== labelText) {
            entity.nameSpan.textContent = labelText;
        }

        const pose = member.pose || 'stand';
        const speech = String(member.speech || '');
        const speechSeq = Number(member.speech_seq) || 0;

        if (speechSeq !== entity.lastSpeechSeq) {
            entity.lastSpeechSeq = speechSeq;
            if (!speech) {
                entity.speechUntil = 0;
                if (entity.speechBubble) {
                    entity.speechBubble.classList.add('hidden');
                    entity.speechBubble.textContent = '';
                }
            } else if (entity.speechBubble) {
                entity.speechBubble.textContent = speech;
                const prominent = pose === 'ride';
                setArenaSpeechClass(entity.speechBubble, prominent);
                entity.speechBubble.classList.remove('hidden');
                entity.speechProminent = prominent;
                if (prominent) {
                    // Rider shout stays visible for the entire exit ride.
                    entity.speechUntil = Number.POSITIVE_INFINITY;
                } else if (speech.startsWith('Щёлк')) {
                    entity.speechUntil = now + ARENA_SPEECH_MISS_MS;
                } else {
                    entity.speechUntil = now + ARENA_SPEECH_DEFAULT_MS;
                }
            }
        } else if (entity.speechBubble && !entity.speechBubble.classList.contains('hidden') && pose !== 'ride' && now >= entity.speechUntil) {
            entity.speechBubble.classList.add('hidden');
        }

        // Smoothly interpolate render position; snap on teleports (> 4 units).
        const targetX = Number(member.x) || 0;
        const targetY = Number(member.y) || 0;
        const targetZ = Number(member.z) || 0;
        const dx = targetX - entity.renderPosition.x;
        const dy = targetY - entity.renderPosition.y;
        const dz = targetZ - entity.renderPosition.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 4.0) {
            entity.renderPosition.x = targetX;
            entity.renderPosition.y = targetY;
            entity.renderPosition.z = targetZ;
        } else {
            const alpha = Math.min(1, dt * 8);
            entity.renderPosition.x += dx * alpha;
            entity.renderPosition.y += dy * alpha;
            entity.renderPosition.z += dz * alpha;
        }
        if (entity.group && entity.group.position) {
            entity.group.position.set(entity.renderPosition.x, entity.renderPosition.y, entity.renderPosition.z);
        }
        if (entity.group && entity.group.rotation) {
            entity.group.rotation.y = Number(member.yaw) || 0;
        }

        // Pose animation.
        const rig = entity.riderRig;
        const rigY = rig && rig.position ? rig.position : null;
        const setLimb = (limb, x, z = 0) => {
            if (limb && limb.rotation) {
                limb.rotation.x = x;
                limb.rotation.z = z;
            }
        };
        if (entity.group && entity.group.rotation) {
            entity.group.rotation.z = 0;
        }
        if (rig && rig.rotation) {
            rig.rotation.z = 0;
        }

        entity.mustacheMesh && (entity.mustacheMesh.visible = Boolean(member.mustache));
        entity.revolverMesh && (entity.revolverMesh.visible = pose === 'duel');
        entity.horseMesh && (entity.horseMesh.visible = pose === 'ride');

        if (pose === 'sit') {
            if (rigY) rigY.y = -0.42;
            setLimb(entity.leftLeg, -1.45);
            setLimb(entity.rightLeg, -1.45);
            if (speech) {
                const typing = Math.sin(elapsed * 12) * 0.18;
                setLimb(entity.leftArm, -0.65 + typing);
                setLimb(entity.rightArm, -0.65 - typing);
            } else {
                setLimb(entity.leftArm, 0);
                setLimb(entity.rightArm, 0);
            }
        } else if (pose === 'stand') {
            if (rigY) rigY.y = 0;
            if (rig && rig.rotation) rig.rotation.z = Math.sin(elapsed * 1.6) * 0.025;
            setLimb(entity.leftLeg, 0);
            setLimb(entity.rightLeg, 0);
            setLimb(entity.leftArm, Math.sin(elapsed * 1.6) * 0.04);
            setLimb(entity.rightArm, -Math.sin(elapsed * 1.6) * 0.04);
        } else if (pose === 'duel') {
            if (rigY) rigY.y = 0;
            setLimb(entity.leftLeg, 0);
            setLimb(entity.rightLeg, 0);
            setLimb(entity.leftArm, 0);
            setLimb(entity.rightArm, -1.45);
        } else if (pose === 'ride') {
            const bob = Math.abs(Math.sin(elapsed * 16)) * 0.08;
            if (rigY) rigY.y = 1.05 + bob;
            setLimb(entity.leftLeg, -0.7, 0.45);
            setLimb(entity.rightLeg, -0.7, -0.45);
            setLimb(entity.leftArm, -0.75);
            setLimb(entity.rightArm, -0.75);
            const gallop = Math.sin(elapsed * 16) * 0.65;
            if (entity.frontLeftLeg?.rotation) entity.frontLeftLeg.rotation.x = gallop;
            if (entity.frontRightLeg?.rotation) entity.frontRightLeg.rotation.x = -gallop;
            if (entity.backLeftLeg?.rotation) entity.backLeftLeg.rotation.x = -gallop;
            if (entity.backRightLeg?.rotation) entity.backRightLeg.rotation.x = gallop;
        } else {
            if (rigY) rigY.y = 0;
            setLimb(entity.leftLeg, 0);
            setLimb(entity.rightLeg, 0);
            setLimb(entity.leftArm, 0);
            setLimb(entity.rightArm, 0);
        }
        entity.lastPose = pose;

        // Active FX lifetime (also handles headless stub expiry).
        if (entity.activeFxUntil > 0 && now >= entity.activeFxUntil) {
            if (entity.activeFx && entity.group && typeof entity.group.remove === 'function') {
                entity.group.remove(entity.activeFx);
                disposeMeshResources(entity.activeFx);
            }
            entity.activeFx = null;
            entity.activeFxUntil = 0;
            entity.activeFxKind = '';
        } else if (entity.activeFx && entity.activeFx.material) {
            const age = 1 - ((entity.activeFxUntil - now) / (ARENA_FX_DURATIONS_MS[entity.activeFxKind] || 200));
            if (entity.activeFxKind === 'misfire') {
                if (typeof entity.activeFx.scale?.setScalar === 'function') {
                    entity.activeFx.scale.setScalar(0.8 + Math.max(0, age) * 1.6);
                }
                entity.activeFx.material.opacity = Math.max(0, 0.65 * (1 - Math.max(0, age)));
            } else if (entity.activeFxKind === 'muzzle') {
                entity.activeFx.material.opacity = Math.max(0, 0.95 * (1 - Math.max(0, age) * 0.7));
            }
        }
    }
}

