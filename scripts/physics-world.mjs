import './terrain-data-node.mjs';
import { BIKE_CONTACTS, BikePhysics } from '../src/vehicle/BikePhysics.ts';
import { CAR_CONTACTS, CarPhysics } from '../src/vehicle/CarPhysics.ts';
import { CAR_FEELS } from '../src/vehicle/carTyres.ts';
import { rideSample, rollingStart } from '../src/debug/ride.ts';
import { AsphaltProbe, deepestContact } from '../src/vehicle/groundHold.ts';
import { STATE_PARAMS, surfaceGrip } from '../src/world/WeatherSystem.ts';
import { ROAD_SURFACE_LIFT, getWheelSurfaceY, registerJunctionArea, registerStreamedRoads } from '../src/world/mapData.ts';
import { coreRoadNetwork, basinRoadNetwork, junctionPolygons } from '../src/world/roadNetwork.ts';
import { registerRaisedStrips } from '../src/world/RoadBuilder.ts';
import { pavementsForCheck } from '../src/world/StreetFurniture.ts';

// The validator builds the real hard surfaces without loading textures or constructing a scene.
for (const [kind, net, lift] of [
  ['core', coreRoadNetwork(), ROAD_SURFACE_LIFT.secondary],
  ['basin', basinRoadNetwork(), ROAD_SURFACE_LIFT.main + 0.04],
]) {
  for (const node of net.layout.nodes) {
    for (const poly of junctionPolygons(node)) registerJunctionArea(kind, poly);
  }
  registerRaisedStrips(pavementsForCheck(kind, lift).strips, kind);
  if (kind === 'basin') {
    const roads = [];
    for (const { points, width } of net.roads) {
      for (let i = 1; i < points.length; i++) {
        const [x1, z1] = points[i - 1], [x2, z2] = points[i];
        roads.push({ x1, z1, x2, z2, width });
      }
    }
    registerStreamedRoads(kind, roads);
  }
}

export function physicsWorld() {
  let mover, contacts;
  const asphalt = new AsphaltProbe();
  return {
    apply({ vehicle, pos: [x, z, heading], weather, time }) {
      mover = vehicle === 'car' ? new CarPhysics(CAR_FEELS[Number(process.env.DRIVE || 1) - 1]) : new BikePhysics();
      if (vehicle !== 'car') mover.setBikeType(vehicle === 'mtb' ? 'mtb' : 'road');
      contacts = vehicle === 'car' ? CAR_CONTACTS : BIKE_CONTACTS[vehicle === 'mtb' ? 'mtb' : 'road'];
      const { rain, snow, fog } = STATE_PARAMS[weather];
      mover.surfaceGrip = surfaceGrip(rain, snow);
      mover.reset(x, z, heading * Math.PI / 180);
      const dark = Math.sin((time - 6) * Math.PI / 12) < 0.15 || Math.max(rain, snow) > 0.25 || fog > 0.5;
      return { vehicle, dark, weather: { state: weather, grip: mover.surfaceGrip } };
    },
    brakeHold() {}, // No background frames between synchronous steps.
    rollingStart(speed) { rollingStart(mover.state, speed); },
    ride() {
      const s = mover.state;
      const sunk = s.inWater ? 0 : deepestContact(contacts, s.position, s.groundNormal, s.heading,
        (x, z) => getWheelSurfaceY(x, z, asphalt.lift(x, z) > 0, s.position.y));
      return { ...rideSample(s, mover.airborne ?? false), sunk };
    },
    drive(control, hz) {
      for (let step = 0; step < 1800; step++) {
        const input = control(step);
        if (!input) return;
        mover.update(1 / hz, input, [], []);
      }
      throw new Error('Drive exceeded 1800 steps');
    },
  };
}
