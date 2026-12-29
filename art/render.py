"""Renders the app's artwork.

blender -b --factory-startup -P art/render.py -- <out dir> <moon|clouds|hills|saturn|planets|beads|drop|icon> [size] [frames, e.g. 0,8,15]
"""
import math
import sys

import bpy
import numpy as np
from mathutils import Vector

ARGS = sys.argv[sys.argv.index('--') + 1:]
OUT, WHAT = ARGS[0], ARGS[1]
SIZE = int(ARGS[2]) if len(ARGS) > 2 else 900
PHASES = 30
FRAMES = [int(f) for f in ARGS[3].split(',')] if len(ARGS) > 3 else range(PHASES)


def rgb(value):
    channels = [int(value[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels)


def reset(width, height, scale):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'METAL'
    prefs.get_devices()
    for device in prefs.devices:
        device.use = True
    scene.cycles.device = 'GPU'
    scene.cycles.samples = 160
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.view_settings.view_transform = 'Standard'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.resolution_x, scene.render.resolution_y = width, height
    scene.world = bpy.data.worlds.new('World')
    camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = scale
    camera.location = (0, -20, 0)
    camera.rotation_euler = (math.pi / 2, 0, 0)
    scene.collection.objects.link(camera)
    scene.camera = camera
    return scene


def ambient(scene, color, strength):
    background = next(n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND')
    background.inputs['Color'].default_value = (*rgb(color), 1)
    background.inputs['Strength'].default_value = strength


def sun(direction, color, energy, softness):
    light = bpy.data.lights.new('Sun', 'SUN')
    light.color, light.energy, light.angle = rgb(color), energy, math.radians(softness)
    obj = bpy.data.objects.new('Sun', light)
    obj.rotation_euler = Vector(direction).to_track_quat('Z', 'Y').to_euler()
    bpy.context.scene.collection.objects.link(obj)
    return obj


def clay(name, color, attribute=None, glow=None):
    material = bpy.data.materials.new(name)
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Base Color'].default_value = (*rgb(color), 1)
    shader.inputs['Roughness'].default_value = 0.95
    shader.inputs['Specular IOR Level'].default_value = 0.1
    if glow:
        # A flat tint under the shading, so shadows stay night blue instead of going grey.
        shader.inputs['Emission Color'].default_value = (*rgb(glow), 1)
        shader.inputs['Emission Strength'].default_value = 1
    if attribute:
        node = nodes.new('ShaderNodeVertexColor')
        node.layer_name = attribute
        links.new(node.outputs['Color'], shader.inputs['Base Color'])
    return material


def smooth(obj):
    obj.data.polygons.foreach_set('use_smooth', [True] * len(obj.data.polygons))


def add_moon():
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=8, radius=1)
    moon = bpy.context.object
    mesh = moon.data
    points = np.empty(len(mesh.vertices) * 3)
    mesh.vertices.foreach_get('co', points)
    points = points.reshape(-1, 3)
    points /= np.linalg.norm(points, axis=1, keepdims=True)

    # Hand-placed big craters (x, z, radius) on the visible face, then small ones that avoid them.
    craters = [(-.36, .30, .29), (.44, -.30, .22), (.24, .60, .17), (-.20, -.52, .15), (-.76, -.20, .12),
               (.70, .22, .11), (.10, .06, .085), (-.10, .80, .075), (.10, -.80, .08), (-.56, -.62, .07)]
    rng = np.random.default_rng(4)
    while len(craters) < 21:
        x, z = rng.uniform(-.9, .9, 2)
        r = rng.uniform(.026, .046)
        if x * x + z * z < .8 and all(math.hypot(x - a, z - b) > (r + c) * 1.35 for a, b, c in craters):
            craters.append((x, z, r))

    height = np.zeros(len(points))
    floor = np.zeros(len(points))
    for x, z, r in craters:
        centre = np.array([x, -math.sqrt(max(0, 1 - x * x - z * z)), z])
        t = np.arccos(np.clip(points @ centre, -1, 1)) / r
        inside = np.clip((1 - t) / .55, 0, 1)
        bowl = inside * inside * (3 - 2 * inside)
        rim = np.exp(-((t - 1.08) / .20) ** 2)
        height += r * (.085 * rim - .17 * bowl)
        floor = np.maximum(floor, bowl)
    mesh.vertices.foreach_set('co', (points * (1 + height)[:, None]).ravel())

    base, dark = np.array(rgb('#FFE9AE')), np.array(rgb('#EDC27C'))
    colors = np.ones((len(points), 4))
    colors[:, :3] = base + (dark - base) * floor[:, None]
    mesh.color_attributes.new('Tint', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', colors.ravel())
    mesh.materials.append(clay('Moon', '#F7E4B4', 'Tint', glow='#1E4272'))
    smooth(moon)
    return moon


def moon_direction(phase):
    """To the light, for a phase from 0 (new) through 0.5 (full), lit on the right when waxing."""
    angle = phase * math.tau
    return Vector((math.sin(angle), math.cos(angle), .30)).normalized()


# Each cloud is a few big volumes (x, y, z, radius); add_cloud() grows the billows on them.
CLOUDS = [
    [(-1.38, .0, .10, .30), (-.84, .1, .30, .46), (-.16, .0, .62, .62), (.52, .1, .40, .50), (1.06, .0, .20, .36), (1.50, .0, .06, .22)],
    [(-.96, .0, .10, .28), (-.48, .0, .32, .44), (.16, .0, .46, .52), (.72, .1, .20, .36), (1.10, .0, .06, .22)],
    [(-1.72, .0, .04, .20), (-1.26, .0, .18, .34), (-.70, .1, .34, .42), (-.08, .0, .24, .40), (.54, .0, .44, .50), (1.14, .1, .20, .36), (1.62, .0, .05, .22)],
    [(-.58, .0, .08, .25), (-.08, .0, .28, .40), (.44, .0, .12, .28)],
]


def add_cloud(volumes, material, seed):
    """Big volumes, each covered in billows, each of those in smaller ones, over a soft flat base."""
    rng = np.random.default_rng(seed)
    golden = math.pi * (3 - math.sqrt(5))

    def billows(balls, count, low, high, lift):
        grown = []
        for x, y, z, r in balls:
            spin = rng.uniform(0, math.tau)
            for i in range(count):
                up = 1 - (i + .5) / count * 1.25
                ring = math.sqrt(max(0, 1 - up * up))
                angle = i * golden + spin
                size = r * rng.uniform(low, high)
                out = r * lift
                spot = (x + out * ring * math.cos(angle), y + out * ring * math.sin(angle), z + out * up, size)
                if spot[1] < .55 and spot[2] > .02:
                    grown.append(spot)
        return grown

    first = billows(volumes, 10, .44, .62, .66)
    second = billows(first[::2], 5, .42, .55, .66)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=1)
    seed_ball = bpy.context.object
    ball = np.array([v.co[:] for v in seed_ball.data.vertices])
    faces = np.array([p.vertices[:] for p in seed_ball.data.polygons])
    bpy.data.objects.remove(seed_ball)
    balls = [*volumes, *first, *second]
    points = np.concatenate([ball * r + (x, y, z) for x, y, z, r in balls])
    triangles = np.concatenate([faces + i * len(ball) for i in range(len(balls))])
    mesh = bpy.data.meshes.new('Cloud')
    mesh.from_pydata(points.tolist(), [], triangles.tolist())
    cloud = bpy.data.objects.new('Cloud', mesh)
    bpy.context.scene.collection.objects.link(cloud)
    bpy.context.view_layer.objects.active = cloud
    cloud.select_set(True)
    remesh = cloud.modifiers.new('Remesh', 'REMESH')
    remesh.mode, remesh.voxel_size = 'VOXEL', .017
    relaxed = cloud.modifiers.new('Smooth', 'SMOOTH')
    relaxed.factor, relaxed.iterations = .5, 16
    for modifier in list(cloud.modifiers):
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    flat = np.empty(len(cloud.data.vertices) * 3)
    cloud.data.vertices.foreach_get('co', flat)
    flat = flat.reshape(-1, 3)
    below = flat[:, 2] < 0
    flat[below, 2] *= .30
    cloud.data.vertices.foreach_set('co', flat.ravel())
    cloud.data.update()
    cloud.data.materials.append(material)
    smooth(cloud)
    return cloud


def cloud_material(color, scatter):
    material = clay('Cloud', color)
    shader = next(n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Subsurface Weight'].default_value = .55
    shader.inputs['Subsurface Radius'].default_value = scatter
    shader.inputs['Subsurface Scale'].default_value = .16
    return material


def light_clouds(scene, storm=False):
    """Cool sky from above, with warm moonlight catching the edges from behind."""
    ambient(scene, '#7089B0' if storm else '#8FB4E8', .42 if storm else .50)
    sun((-.55, -.55, .85), '#DCE8FF' if storm else '#FFF6E4', 1.7 if storm else 2.5, 25)
    sun((.55, .75, .55), '#FFD98F', 4.2 if storm else 3.6, 12)


def render(scene, name):
    scene.render.filepath = f'{OUT}/{name}.png'
    bpy.ops.render.render(write_still=True)


def render_moon():
    scene = reset(SIZE, SIZE, 2.06)
    ambient(scene, '#4F7FC0', .20)
    add_moon()
    key = sun((0, -1, 0), '#FFF6E2', 3.5, 14)
    for frame in FRAMES:
        key.rotation_euler = moon_direction(frame / PHASES).to_track_quat('Z', 'Y').to_euler()
        render(scene, f'moon-{frame:02d}')


def render_clouds():
    for storm in (False, True):
        for i in FRAMES if len(ARGS) > 3 else range(len(CLOUDS)):
            scene = reset(SIZE, round(SIZE * .56), 4.3)
            scene.camera.location.z = .62
            light_clouds(scene, storm)
            add_cloud(CLOUDS[i], cloud_material('#B7BFCD', (.75, .85, 1)) if storm else cloud_material('#D5E3F8', (.7, .85, 1)), i + 3)
            render(scene, f'cloud-{i}{"-rain" if storm else ""}')


def ellipsoid(location, size, material):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=128, ring_count=64, location=location)
    obj = bpy.context.object
    obj.scale = size
    obj.data.materials.append(material)
    smooth(obj)
    return obj


def rod(start, end, radius, material, end_radius=None):
    start, end = Vector(start), Vector(end)
    bpy.ops.mesh.primitive_cone_add(vertices=48, radius1=radius, radius2=end_radius or radius,
                                    depth=(end - start).length, location=(start + end) / 2)
    obj = bpy.context.object
    obj.rotation_euler = (end - start).to_track_quat('Z', 'Y').to_euler()
    bevel = obj.modifiers.new('Bevel', 'BEVEL')
    bevel.width, bevel.segments = radius * .3, 4
    obj.data.materials.append(material)
    smooth(obj)
    return obj


def add_telescope(x, y, z, scale):
    cream, brass, ink = clay('Tube', '#F6E3B8'), clay('Brass', '#E2A765'), clay('Leg', '#9DBBE6')
    at = lambda dx, dy, dz: (x + dx * scale, y + dy * scale, z + dz * scale)
    for dx, dy in ((-.30, -.1), (.30, -.1), (.02, .3)):
        rod(at(0, 0, .62), at(dx, dy, -.06), .034 * scale, ink)
    ellipsoid(at(0, 0, .66), (.075 * scale,) * 3, brass)
    aim = Vector((-.62, 0, .78)).normalized()
    along = lambda d: at(aim.x * d, -.06, .74 + aim.z * d)
    rod(along(-.36), along(.42), .105 * scale, cream)
    rod(along(.38), along(.58), .14 * scale, brass)
    rod(along(-.50), along(-.34), .06 * scale, brass)


def add_tree(x, y, z, scale, material):
    ellipsoid((x, y, z + .30 * scale), (.17 * scale, .17 * scale, .34 * scale), material)


def render_hills():
    scene = reset(SIZE, round(SIZE * .36), 8)
    ambient(scene, '#5A86C8', .5)
    sun((.1, .1, 1), '#FFE9BF', 1.7, 50)
    sun((-.5, -1, .45), '#FFE9BF', .55, 60)
    far, middle, near = clay('Far', '#5A86BE'), clay('Middle', '#3A659E'), clay('Near', '#264A7E')
    leaf = clay('Leaf', '#5F9C9E')
    ellipsoid((-2.7, 6, -2.5), (3.3, 2, 2.7), far)
    ellipsoid((2.9, 6, -2.6), (3.2, 2, 3.2), far)
    ellipsoid((.3, 4, -2.9), (3.6, 2, 2.55), middle)
    ellipsoid((-3.3, 1, -3.1), (3.5, 2, 2.45), near)
    ellipsoid((3.0, 1, -3.3), (4.4, 2, 2.95), near)
    for x, z, size in ((-2.62, -.72, .95), (-2.24, -.77, 1.25), (-1.92, -.88, .8)):
        add_tree(x, 1, z, size, leaf)
    for x, z, size in ((-.62, -.42, .7), (-.38, -.40, .95)):
        add_tree(x, 4, z, size, leaf)
    add_telescope(2.35, .9, -.36, .85)
    render(scene, 'hills')


def add_globe(name, paint, squash=1.0):
    """A clay ball coloured by paint(points), which takes unit vectors and returns linear RGB rows."""
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=7, radius=1)
    globe = bpy.context.object
    mesh = globe.data
    points = np.empty(len(mesh.vertices) * 3)
    mesh.vertices.foreach_get('co', points)
    points = points.reshape(-1, 3)
    colors = np.ones((len(points), 4))
    colors[:, :3] = paint(points)
    mesh.color_attributes.new('Tint', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', colors.ravel())
    mesh.materials.append(clay(name, '#FFFFFF', 'Tint', glow='#16304F'))
    globe.scale.z = squash
    smooth(globe)
    return globe


def bands(stops, softness=.025, wobble=0.0):
    """Paints horizontal stripes: stops are (lowest height, colour), from the south pole up."""
    def paint(points):
        x, y, z = points.T
        height = z + wobble * (np.sin(x * 7 + z * 9) + .6 * np.sin(x * 13 - y * 5))
        colors = np.tile(np.array(rgb(stops[0][1])), (len(points), 1))
        for start, color in stops[1:]:
            mix = 1 / (1 + np.exp(-(height - start) / softness))
            colors += (np.array(rgb(color)) - colors) * mix[:, None]
        return colors
    return paint


def light_planet(scene, direction=(-.55, -.75, .5)):
    ambient(scene, '#7FA6DC', .30)
    sun(direction, '#FFF6E2', 3.3, 16)


SATURN = [(-1, '#CFA56A'), (-.72, '#E8C58A'), (-.42, '#F6DFAE'), (-.16, '#E3BB7C'), (.02, '#FBE9C0'),
          (.24, '#EBC78C'), (.46, '#F7E2B4'), (.70, '#D9B078')]
JUPITER = [(-1, '#B98A66'), (-.74, '#E9CFA8'), (-.52, '#C98F63'), (-.38, '#F8E7C9'), (-.17, '#BE7A50'),
           (-.02, '#FBEDD2'), (.16, '#C5825A'), (.32, '#F5DFBC'), (.52, '#D4A277'), (.70, '#E6C9A2'), (.84, '#B98D6C')]


def add_ring(inner, outer, color):
    sides = 256
    half = .012
    points, faces = [], []
    for radius, z in ((inner, half), (outer, half), (outer, -half), (inner, -half)):
        points += [(radius * math.cos(a), radius * math.sin(a), z) for a in (math.tau * i / sides for i in range(sides))]
    for loop in range(4):
        for i in range(sides):
            j = (i + 1) % sides
            faces.append((loop * sides + i, loop * sides + j, (loop + 1) % 4 * sides + j, (loop + 1) % 4 * sides + i))
    mesh = bpy.data.meshes.new('Ring')
    mesh.from_pydata(points, [], faces)
    mesh.materials.append(clay('Ring', color, glow='#16304F'))
    ring = bpy.data.objects.new('Ring', mesh)
    bpy.context.scene.collection.objects.link(ring)
    return ring


def render_saturn():
    for tilt in (2, 7, 13, 20, 26):
        scene = reset(SIZE, SIZE, 4.72)
        light_planet(scene, (-.5, -.8, .62))
        parts = [add_globe('Saturn', bands(SATURN), .91)]
        parts += [add_ring(*ring) for ring in ((1.28, 1.52, '#B99A6E'), (1.54, 1.93, '#F7DFAE'), (2.03, 2.25, '#DDBB84'))]
        body = bpy.data.objects.new('Tilt', None)
        scene.collection.objects.link(body)
        for part in parts:
            part.parent = body
        # Tip the north side towards us, then lean the whole planet for character.
        body.rotation_euler = (math.radians(tilt), math.radians(-14), 0)
        render(scene, f'saturn-{tilt}')


def render_planets():
    scene = reset(SIZE, SIZE, 2.9)
    light_planet(scene)
    stripes = bands(JUPITER, .02, .012)

    def jupiter(points):
        colors = stripes(points)
        spot = np.sqrt(((points[:, 0] - .34) / .25) ** 2 + ((points[:, 2] + .33) / .135) ** 2)
        for edge, color in ((1.22, '#FBEBD0'), (1.0, '#C4562F')):
            mix = (1 / (1 + np.exp((spot - edge) / .05))) * (points[:, 1] < 0)
            colors += (np.array(rgb(color)) - colors) * mix[:, None]
        return colors

    globe = add_globe('Jupiter', jupiter, .94)
    globe.rotation_euler = (0, math.radians(-6), 0)
    for x, z, size, color in ((-1.36, -.14, .055, '#F2D9A0'), (-1.17, -.12, .045, '#E9EEF5'),
                              (1.18, .12, .062, '#D8C3A5'), (1.36, .14, .055, '#B9AFA6')):
        ellipsoid((x, 0, z), (size,) * 3, clay('Companion', color, glow='#16304F'))
    render(scene, 'jupiter')

    scene = reset(SIZE, SIZE, 2.06)
    light_planet(scene, (1, -.05, .3))
    add_globe('Venus', bands([(-1, '#F3DDB0'), (-.4, '#FFF0CC'), (.1, '#F6E0B4'), (.5, '#FFF3D6')], .12, .05))
    render(scene, 'venus')

    scene = reset(SIZE, SIZE, 2.06)
    light_planet(scene)

    def mars(points):
        x, y, z = points.T
        dark = np.sin(x * 3.1 + 1) + np.sin(z * 4.3 + x * 2) + .7 * np.sin(x * 6 - z * 5 + y * 3)
        mix = 1 / (1 + np.exp(-(dark - .8) / .12))
        colors = np.array(rgb('#E08A5B')) + (np.array(rgb('#B45F42')) - np.array(rgb('#E08A5B'))) * mix[:, None]
        cap = 1 / (1 + np.exp(-(z + .03 * np.sin(x * 14) - .90) / .012))
        return colors + (np.array(rgb('#FFF4E6')) - colors) * cap[:, None]

    add_globe('Mars', mars)
    render(scene, 'mars')


def render_beads():
    for name, color in (('good', '#FFE4A8'), ('mixed', '#F3EBDD'), ('poor', '#86A8DA')):
        scene = reset(SIZE, SIZE, 2.06)
        ambient(scene, '#FFE3B8' if name == 'good' else '#A9BFDF' if name == 'mixed' else '#8CB2E8', .5)
        sun((-.45, -.8, .8), '#FFF6E2', 2.4, 40)
        ellipsoid((0, 0, 0), (1, 1, 1), clay('Bead', color))
        render(scene, f'bead-{name}')


def render_drop():
    scene = reset(round(SIZE * .5), SIZE, 3.0)
    ambient(scene, '#A9CBF5', .55)
    sun((-.5, -.7, .7), '#FFFFFF', 2.6, 10)
    sun((.6, .6, .5), '#FFD98F', 3, 10)
    # A teardrop: a circle's outline whose top half is drawn up to a point, spun around the vertical.
    sides, rings = 64, 48
    points = []
    for ring in range(rings + 1):
        t = math.pi * ring / rings
        radius = .62 * math.sin(t) * math.sin(t / 2) ** 1.35
        height = 1.35 * math.cos(t)
        points += [(radius * math.cos(a), radius * math.sin(a), height)
                   for a in (math.tau * side / sides for side in range(sides))]
    faces = [(r * sides + i, r * sides + (i + 1) % sides, (r + 1) * sides + (i + 1) % sides, (r + 1) * sides + i)
             for r in range(rings) for i in range(sides)]
    mesh = bpy.data.meshes.new('Drop')
    mesh.from_pydata(points, [], faces)
    drop = bpy.data.objects.new('Drop', mesh)
    scene.collection.objects.link(drop)
    material = clay('Drop', '#9CC4F2')
    shader = next(n for n in material.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Roughness'].default_value = .22
    shader.inputs['Specular IOR Level'].default_value = .6
    mesh.materials.append(material)
    smooth(drop)
    render(scene, 'drop')


def render_icon():
    scene = reset(SIZE, SIZE, 2.75)
    scene.render.film_transparent = False
    ambient(scene, '#8CB2E8', .32)
    nodes, links = scene.world.node_tree.nodes, scene.world.node_tree.links
    # The camera sees a flat night blue; everything else is lit by the ambient colour.
    lit = next(n for n in nodes if n.type == 'BACKGROUND')
    output = next(n for n in nodes if n.type == 'OUTPUT_WORLD')
    flat, mix, path = (nodes.new(f'ShaderNode{n}') for n in ('Background', 'MixShader', 'LightPath'))
    flat.inputs['Color'].default_value = (*rgb('#14315F'), 1)
    links.new(path.outputs['Is Camera Ray'], mix.inputs[0])
    links.new(lit.outputs[0], mix.inputs[1])
    links.new(flat.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], output.inputs['Surface'])
    add_moon()
    sun((.55, -.75, .5), '#FFF6E2', 3.4, 18)
    sun((.55, .75, .55), '#FFD98F', 1.6, 12)
    cloud = add_cloud(CLOUDS[1], cloud_material('#D5E3F8', (.7, .85, 1)), 4)
    cloud.location, cloud.scale = (-.30, -2, -1.02), (.95,) * 3
    render(scene, 'icon')


{'moon': render_moon, 'clouds': render_clouds, 'hills': render_hills, 'saturn': render_saturn, 'planets': render_planets, 'beads': render_beads, 'drop': render_drop, 'icon': render_icon}[WHAT]()
