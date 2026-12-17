import { simplifyPolyline } from './osm-common.mjs';

// The reservoir and OSM way 173441696 share an edge just north of the
// Beskidzka bridge. Replace it with both banks to Tresna before either
// endpoint gets lost to simplification. Keep the narrow inlets at full detail.
export function joinSola(lake, river, project) {
  if (!lake?.length || !river?.length || river[0] !== river.at(-1)) {
    throw new Error('Missing lake or closed Soła riverbank');
  }
  const banks = river.slice(0, -1);
  const i = lake.findIndex((id, k) => banks.includes(id) && banks.includes(lake[k + 1]));
  if (i < 0) throw new Error('Missing shared Soła edge at Beskidzka');
  const start = banks.indexOf(lake[i]);
  const shore = [...banks.slice(start), ...banks.slice(0, start)];
  if (shore[1] === lake[i + 1]) shore.push(...shore.splice(1).reverse());
  if (shore.at(-1) !== lake[i + 1]) throw new Error('Unexpected Soła riverbank topology');
  return [
    ...simplifyPolyline(lake.slice(0, i + 1).map(project), 12),
    ...shore.slice(1, -1).map(project),
    ...simplifyPolyline(lake.slice(i + 1).map(project), 12),
  ];
}
