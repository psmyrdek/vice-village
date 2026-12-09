#!/usr/bin/env python3
"""Prepare Ricy's CC-BY-4.0 Mustang GT redistribution for NPC traffic.

Usage: python3 scripts/prepare-mustang.py source.glb public/models/traffic/ford-mustang.glb
Requires Pillow for offline texture conversion; no runtime package changes.
"""
import copy
import io
import json
from pathlib import Path
import struct
import sys
from PIL import Image

source = Path(sys.argv[1]).read_bytes()
assert source[:4] == b'glTF'
json_size = struct.unpack_from('<I', source, 12)[0]
data = json.loads(source[20:20 + json_size])
bin_start = 20 + json_size
bin_size = struct.unpack_from('<I', source, bin_start)[0]
binary = source[bin_start + 8:bin_start + 8 + bin_size]
assert len(data['buffers']) == 1 and not data.get('animations') and not data.get('skins')

# NPC cabins cannot be entered. Keep door shells, exterior trim, grille and engine parts.
interior_prefixes = (
    'intdash_', 'vents_', 'GaugeDashBoard_', 'gaugesilv_', 'gauges_',
    'msngsteeringwheel_', 'steeringcolumn_', 'inttop_', 'shifter_', 'fseats_',
    'rseats_', 'dashmid_', 'indicators_', 'Object001_', 'rpmgauge_', 'speedgauge_',
    'othergauges_', 'handbrake_', 'Box003_', 'pedals_', 'subvisors_', 'Plane001_',
)
for node in data['nodes']:
    if 'mesh' in node and data['meshes'][node['mesh']]['name'].startswith(interior_prefixes):
        del node['mesh']

# The exporter shares Glass_Clear between windows and light lenses. Split only lenses so
# production privacy-glass normalization never makes the headlights/taillights black.
lens_materials = {}
for mesh in data['meshes']:
    name = mesh.get('name', '').lower()
    if not any(part in name for part in ('headlight', 'tailight', 'front bumper', 'rearbumper')):
        continue
    for primitive in mesh['primitives']:
        material_index = primitive.get('material')
        if material_index is None:
            continue
        material = data['materials'][material_index]
        if 'glass' not in material.get('name', '').lower():
            continue
        if material_index not in lens_materials:
            lens = copy.deepcopy(material)
            lens['name'] = 'light_lens_' + material['name']
            lens_materials[material_index] = len(data['materials'])
            data['materials'].append(lens)
        primitive['material'] = lens_materials[material_index]
# Named right-door pane has an anonymous material in the original export.
for material in data['materials']:
    if material.get('name') == 'Material_300':
        material['name'] = 'window_right'

def retain(key, used):
    remap = {old: new for new, old in enumerate(sorted(used))}
    data[key] = [data[key][old] for old in sorted(used)]
    return remap

mesh_map = retain('meshes', {n['mesh'] for n in data['nodes'] if 'mesh' in n})
for node in data['nodes']:
    if 'mesh' in node:
        node['mesh'] = mesh_map[node['mesh']]
primitives = [p for m in data['meshes'] for p in m['primitives']]
material_map = retain('materials', {p['material'] for p in primitives if 'material' in p})
for primitive in primitives:
    if 'material' in primitive:
        primitive['material'] = material_map[primitive['material']]

def texture_slots(value):
    if isinstance(value, dict):
        for key, child in value.items():
            if key.endswith('Texture') and isinstance(child, dict) and 'index' in child:
                yield child
            else:
                yield from texture_slots(child)
    elif isinstance(value, list):
        for child in value:
            yield from texture_slots(child)
slots = list(texture_slots(data['materials']))
texture_map = retain('textures', {slot['index'] for slot in slots})
for slot in slots:
    slot['index'] = texture_map[slot['index']]
image_map = retain('images', {t['source'] for t in data['textures']})
for texture in data['textures']:
    texture['extensions'] = {'EXT_texture_webp': {'source': image_map[texture.pop('source')]}}

accessor_indices = set()
for primitive in primitives:
    accessor_indices.update(primitive['attributes'].values())
    if 'indices' in primitive:
        accessor_indices.add(primitive['indices'])
    assert not primitive.get('targets')
accessor_map = retain('accessors', accessor_indices)
for primitive in primitives:
    primitive['attributes'] = {key: accessor_map[value] for key, value in primitive['attributes'].items()}
    if 'indices' in primitive:
        primitive['indices'] = accessor_map[primitive['indices']]
view_indices = {a['bufferView'] for a in data['accessors'] if 'bufferView' in a}
for primitive in primitives:
    view_indices.add(primitive['extensions']['KHR_draco_mesh_compression']['bufferView'])
assert not any('sparse' in a for a in data['accessors'])
original_views = data['bufferViews']
new_views = []
new_binary = bytearray()
def append_view(payload, original=None):
    new_binary.extend(b'\0' * (-len(new_binary) % 4))
    view = dict(original or {})
    view.update(buffer=0, byteOffset=len(new_binary), byteLength=len(payload))
    new_views.append(view)
    new_binary.extend(payload)
    return len(new_views) - 1
view_map = {}
for old in sorted(view_indices):
    view = original_views[old]
    offset = view.get('byteOffset', 0)
    view_map[old] = append_view(binary[offset:offset + view['byteLength']], view)
for accessor in data['accessors']:
    if 'bufferView' in accessor:
        accessor['bufferView'] = view_map[accessor['bufferView']]
for primitive in primitives:
    extension = primitive['extensions']['KHR_draco_mesh_compression']
    extension['bufferView'] = view_map[extension['bufferView']]
for image in data['images']:
    view = original_views[image['bufferView']]
    offset = view.get('byteOffset', 0)
    with Image.open(io.BytesIO(binary[offset:offset + view['byteLength']])) as bitmap:
        bitmap.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
        output = io.BytesIO()
        bitmap.save(output, 'WEBP', quality=90, method=6)
    image['bufferView'] = append_view(output.getvalue())
    image['mimeType'] = 'image/webp'
data['bufferViews'] = new_views
data['buffers'] = [{'byteLength': len(new_binary)}]
for key in ('extensionsUsed', 'extensionsRequired'):
    data.setdefault(key, []).append('EXT_texture_webp')
data['asset']['extras']['modifications'] = 'NPC derivative: remove hidden cockpit components; split lamp/window glass; prune unused buffers/materials/textures; WebP textures at up to 1024px. Original geometry retained for all remaining parts.'
encoded = json.dumps(data, separators=(',', ':'), ensure_ascii=False).encode()
encoded += b' ' * (-len(encoded) % 4)
new_binary.extend(b'\0' * (-len(new_binary) % 4))
output = struct.pack('<4sII', b'glTF', 2, 28 + len(encoded) + len(new_binary))
output += struct.pack('<I4s', len(encoded), b'JSON') + encoded
output += struct.pack('<I4s', len(new_binary), b'BIN\0') + new_binary
Path(sys.argv[2]).write_bytes(output)
triangles = sum(data['accessors'][p['indices']]['count'] // 3 for p in primitives)
print(f'{len(source):,} -> {len(output):,} bytes; {len(data["meshes"])} mesh primitives, {triangles:,} triangles, {len(data["images"])} embedded WebP images')
