/**
 * Bunny hop movement helpers.
 *
 * Air movement uses Quake/Source-style air acceleration: while airborne, a held
 * direction adds at most accel * wishSpeed * dt along the wish direction, and
 * only while the current velocity projected onto that direction is below
 * wishSpeed. Nothing caps speed upward, so strafing while turning so the wish
 * direction stays just ahead of the velocity keeps adding speed every tick.
 */

export const WALK_SPEED = 8.2;
export const SPRINT_SPEED = 14.5;
export const JUMP_SPEED = 9.8;
export const GRAVITY = 26;
export const AIR_MAX_WISHSPEED = WALK_SPEED;
export const AIR_ACCELERATE = 1.0;
export const GROUND_FRICTION_FACTOR = 0.8;
// Casual bunny hop: while Space is held in the air, any held direction
// automatically boosts speed forward and turns the velocity toward the input.
export const CASUAL_AIR_BOOST_ACCEL = 3.5; // m/s^2 added along current velocity
export const CASUAL_AIR_STEER_RATE = 3.0; // rad/s max turn of velocity toward wish direction

/**
 * Converts camera-relative move input into a unit wish direction plus an input
 * magnitude in [0, 1] (so an analog stick or diagonal input keeps its scale).
 */
export function computeWishDirection(moveForward, moveRight, cameraYaw) {
    const forward = Number.isFinite(moveForward) ? moveForward : 0;
    const right = Number.isFinite(moveRight) ? moveRight : 0;
    const yaw = Number.isFinite(cameraYaw) ? cameraYaw : 0;
    const length = Math.hypot(forward, right);
    if (length <= 1e-6) return { x: 0, z: 0, magnitude: 0 };

    const camForwardX = -Math.sin(yaw);
    const camForwardZ = -Math.cos(yaw);
    const camRightX = Math.cos(yaw);
    const camRightZ = -Math.sin(yaw);
    const dirX = camForwardX * forward + camRightX * right;
    const dirZ = camForwardZ * forward + camRightZ * right;
    return {
        x: dirX / length,
        z: dirZ / length,
        magnitude: Math.min(1, length)
    };
}

/**
 * Adds one tick of airborne acceleration to velocity in place.
 * Returns velocity for convenience.
 */
export function applyAirAcceleration(velocity, wishDir, wishSpeedLimit, accel, dt) {
    if (!velocity || !wishDir) return velocity;
    if (!Number.isFinite(wishSpeedLimit) || wishSpeedLimit <= 0) return velocity;
    if (!Number.isFinite(accel) || !Number.isFinite(dt) || accel <= 0 || dt <= 0) return velocity;

    const dirLen = Math.hypot(wishDir.x, wishDir.z);
    if (dirLen <= 1e-6) return velocity;
    const unitX = wishDir.x / dirLen;
    const unitZ = wishDir.z / dirLen;

    const currentSpeed = velocity.x * unitX + velocity.z * unitZ;
    const addSpeed = wishSpeedLimit - currentSpeed;
    if (addSpeed <= 0) return velocity;

    let accelSpeed = accel * wishSpeedLimit * dt;
    if (accelSpeed > addSpeed) accelSpeed = addSpeed;
    velocity.x += accelSpeed * unitX;
    velocity.z += accelSpeed * unitZ;
    return velocity;
}

/**
 * Casual bunny hop air movement: holding a direction while jump is held boosts
 * horizontal speed forward every tick and turns the velocity toward the held
 * direction. Speed has no ceiling; growth is linear in air time.
 */
export function applyCasualAirAcceleration(velocity, wishDir, dt, strength = 1, boostAccel = CASUAL_AIR_BOOST_ACCEL, steerRate = CASUAL_AIR_STEER_RATE) {
    if (!velocity || !wishDir) return velocity;
    if (!Number.isFinite(dt) || dt <= 0) return velocity;
    const dirLen = Math.hypot(wishDir.x, wishDir.z);
    if (dirLen <= 1e-6) return velocity;
    const s = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 1;
    if (s <= 0) return velocity;
    const unitX = wishDir.x / dirLen;
    const unitZ = wishDir.z / dirLen;
    const boost = (Number.isFinite(boostAccel) ? boostAccel : CASUAL_AIR_BOOST_ACCEL) * s * dt;
    const maxTurn = (Number.isFinite(steerRate) ? steerRate : CASUAL_AIR_STEER_RATE) * s * dt;

    let speed = Math.hypot(velocity.x, velocity.z);
    if (speed <= 1e-4) {
        velocity.x = unitX * boost;
        velocity.z = unitZ * boost;
        return velocity;
    }

    const currentAngle = Math.atan2(velocity.x, velocity.z);
    const targetAngle = Math.atan2(unitX, unitZ);
    let delta = targetAngle - currentAngle;
    delta = Math.atan2(Math.sin(delta), Math.cos(delta));
    const turn = Math.max(-maxTurn, Math.min(maxTurn, delta));
    const newAngle = currentAngle + turn;
    speed += boost;
    velocity.x = Math.sin(newAngle) * speed;
    velocity.z = Math.cos(newAngle) * speed;
    return velocity;
}