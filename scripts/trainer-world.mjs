// Bundled by check-trainer.mjs: the real network, guide and bike solver, without a scene.
export { physicsWorld } from './physics-world.mjs';
export { BikePhysics } from '../src/vehicle/BikePhysics.ts';
export { RideGuide } from '../src/vehicle/RideGuide.ts';
export { rideNetwork, rideExits, findRideSpot } from '../src/world/rideNetwork.ts';
export { isPointInLake } from '../src/world/mapData.ts';
export * as protocol from '../src/trainer/protocol.ts';
export { encodeFit } from '../src/trainer/fit.ts';
