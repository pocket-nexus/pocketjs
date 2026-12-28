"""Render the original fastback model into a small set of GPU textures.

Run with Python + bpy. The model has no external geometry, HDRI or materials.
Positive Y points forward and one Blender unit is one metre.
"""

import argparse
from math import cos, sin, radians, pi
from pathlib import Path

import bpy
from mathutils import Vector


def material(name, rgb, metal=0, rough=0.28, coat=0, emission=0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    inputs = mat.node_tree.nodes["Principled BSDF"].inputs
    inputs["Base Color"].default_value = (*rgb, 1)
    inputs["Metallic"].default_value = metal
    inputs["Roughness"].default_value = rough
    inputs["Coat Weight"].default_value = coat
    if emission:
        inputs["Emission Color"].default_value = (*rgb, 1)
        inputs["Emission Strength"].default_value = emission
    return mat


def mesh(name, vertices, faces, mat, subsurf=0):
    data = bpy.data.meshes.new(name)
    data.from_pydata(vertices, [], faces)
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    if subsurf:
        mod = obj.modifiers.new("Sculpted body", "SUBSURF")
        mod.render_levels = subsurf
    return obj


def grid(name, rows, mat, subsurf=2, flip=False):
    n = len(rows[0])
    faces = [
        (i, i + 1, i + n + 1, i + n)
        for j in range(len(rows) - 1)
        for i in range(j * n, j * n + n - 1)
    ]
    if flip:
        faces = [f[::-1] for f in faces]
    return mesh(name, [v for row in rows for v in row], faces, mat, subsurf)


def solid(name, loc, dims, mat, bevel):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    obj = bpy.context.object
    obj.name = name
    for v in obj.data.vertices:
        v.co = (v.co.x * dims[0], v.co.y * dims[1], v.co.z * dims[2])
    obj.data.materials.append(mat)
    mod = obj.modifiers.new("Edge highlights", "BEVEL")
    mod.width = bevel
    mod.segments = 5
    obj.modifiers.new("Flat panels", "WEIGHTED_NORMAL")
    return obj


def tube(name, points, radius, mat):
    curve = bpy.data.curves.new(name, type="CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 10
    curve.bevel_resolution = 3
    curve.bevel_depth = radius
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(len(points) - 1)
    for p, xyz in zip(spline.bezier_points, points):
        p.co = xyz
        p.handle_left_type = p.handle_right_type = "AUTO"
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)


def lamp(pos, size, height, power, rgb):
    bpy.ops.object.light_add(type="AREA", location=pos)
    light = bpy.context.object
    light.data.energy = power
    light.data.shape = "RECTANGLE"
    light.data.size = size
    light.data.size_y = height
    light.data.color = rgb
    light.rotation_euler = (Vector((0, 0, 0.9)) - Vector(pos)).to_track_quat("-Z", "Y").to_euler()


def model():
    paint = material("Liquid porcelain", (0.68, 0.737, 0.8), 0.43, 0.25, 0.55)
    chrome = material("Polished trim", (0.27, 0.31, 0.38), 0.83, 0.17, 0.5)
    gloss = material("Obsidian", (0.009, 0.013, 0.02), 0.45, 0.21, 0.42)
    glass = material("Smoked glass", (0.008, 0.014, 0.024), 0.55, 0.155, 0.6)
    tire = material("Rubber", (0.014, 0.016, 0.02), 0.06, 0.53)
    lens = material("Dark cherry lens", (0.19, 0.003, 0.006), 0.47, 0.2, 0.7)
    led = material("Tail lights", (0.78, 0.0003, 0.002), 0.04, 0.28, 0.2, 1.25)
    silver = material("Silver", (0.89, 0.93, 0.96), 0.15)
    # Transverse sections from splitter to front lip. The first ten rows
    # wrap around the bumper, then follow the boot, waistline and hood.
    sections = [
        (-2.08, 0.277, 0.64),
        (-2.19, 0.36, 0.73),
        (-2.26, 0.42, 0.866),
        (-2.304, 0.448, 0.898),
        (-2.314, 0.45, 0.94),
        (-2.315, 0.48, 0.944),
        (-2.294, 0.54, 0.95),
        (-2.258, 0.66, 0.954),
        (-2.266, 0.78, 0.95),
        (-2.288, 0.89, 0.938),
        (-2.304, 0.94, 0.924),
        (-2.324, 0.978, 0.91),
        (-2.313, 1.001, 0.905),
        (-2.21, 1.022, 0.92),
        (-1.91, 1.041, 0.958),
        (-1.65, 1.050, 0.97),
        (-1.48, 1.043, 0.971),
        (-1.1, 1.016, 0.944),
        (-0.78, 0.996, 0.932),
        (-0.42, 0.97, 0.93),
        (0.8, 0.94, 0.925),
        (1.2, 0.908, 0.946),
        (1.6, 0.835, 0.949),
        (2.12, 0.765, 0.914),
        (2.26, 0.667, 0.883),
        (2.347, 0.542, 0.85),
        (2.31, 0.23, 0.84),
    ]
    rows = []
    for y, z, w in sections:
        row = []
        for u in (0, 0.19, 0.42, 0.62, 0.76, 0.86, 0.92, 0.967, 0.985, 0.994, 1):
            x = u * w
            yy = y + 0.192 * u**4 * max(0, min(1, -y - 1)) - 0.26 * u**5 * max(0, min(1, y - 1))
            zz = z - 0.043 * u**2 + (0.11 * u**5 if -1.99 < y < 1.99 else 0)
            row.append((x, yy, zz))
        if -2.2 < y < 2.25 and z > 0.7:
            row.extend(
                [
                    (w + 0.003, yy, zz - 0.038),
                    (w - 0.005, yy, zz - 0.09),
                    (w - 0.025, y, 0.62),
                    (w - 0.037, y, 0.38),
                    (w - 0.06, y, 0.24),
                ]
            )
        else:
            row.extend(
                [
                    (w + 0.003, yy + 0.01, zz - 0.018),
                    (w - 0.005, yy + 0.032, zz - 0.034),
                    (w - 0.02, yy + 0.071, zz - 0.04),
                    (w - 0.055, yy + 0.12, zz - 0.045),
                    (w - 0.11, yy + 0.142, zz - 0.048),
                ]
            )
        rows.append([(-x, y, z) for x, y, z in row[:0:-1]] + row)
    grid("Continuous body shell", rows, paint, 3)
    # The cabin uses a second loft. Pillars follow its spline, leaving a
    # separate inset roof and a broad raked backlight.
    canopy = [
        (-2.08, 1.016, 0.815),
        (-1.88, 1.093, 0.809),
        (-1.37, 1.273, 0.789),
        (-0.91, 1.426, 0.747),
        (-0.50, 1.512, 0.705),
        (-0.06, 1.536, 0.690),
        (0.39, 1.494, 0.698),
        (0.72, 1.357, 0.728),
        (1.26, 0.966, 0.829),
        (1.44, 0.882, 0.844),
    ]

    def section(y, z, w, u):
        a = abs(u)
        return (w * u, y + max(0, -y - 0.4) * 0.106 * a**3, z - 0.04 * a * a - 0.063 * a**5)

    def shell(start, end, name, mat, left=False, right=False):
        us = [0.0, 0.24, 0.49, 0.72, 0.88, 0.952, 0.98, 1.0]
        if not left and not right:
            us = [-u for u in us[:0:-1]] + us
        else:
            us = [0.981, 0.99, 1.02, 1.051, 1.073, 1.091, 1.103]
            if left:
                us = [-u for u in us[::-1]]
        grid(name, [[section(y, z, w, u) for u in us] for y, z, w in canopy[start:end]], mat, 3)

    shell(0, 10, "Glazed roof and windshield", glass)
    tube(
        "Panoramic roof edge",
        [section(-0.765, 1.461, 0.733, i / 12) for i in range(-12, 13)],
        0.012,
        gloss,
    )
    shell(0, 10, "Left sail", paint, left=True)
    shell(0, 10, "Right sail", paint, right=True)
    for s in (-1, 1):
        side = []
        for y, z, w in canopy:
            x, yy, zz = section(y, z, w, s * 1.08)
            side.append(
                [
                    (x, yy, zz),
                    (x + 0.023 * s, yy, zz - 0.037),
                    (0.873 * s, y, 0.995),
                    (0.893 * s, y, 0.94),
                    (0.90 * s, y, 0.899),
                ]
            )
        grid("Side glass", side, glass, 2, flip=s < 0)
        tube(
            "Lower frame",
            [
                (s * 0.888, y, z)
                for y, z in [
                    (-1.62, 1.062),
                    (-1.05, 1.024),
                    (-0.6, 1.003),
                    (0.28, 0.971),
                    (1.19, 0.948),
                ]
            ],
            0.017,
            gloss,
        )
        tube(
            "Aero sill",
            [(s * 0.85, -2.06, 0.22), (s * 0.905, -0.88, 0.197), (s * 0.9, 1.96, 0.219)],
            0.04,
            gloss,
        )
        tube(
            "Mirror neck",
            [(s * 0.848, 0.659, 1.021), (s * 0.941, 0.606, 1.067), (s * 0.978, 0.548, 1.128)],
            0.034,
            gloss,
        )
        solid("Mirror body", (s * 0.987, 0.536, 1.126), (0.235, 0.145, 0.119), gloss, 0.052)
        solid("Mirror cap", (s * 0.989, 0.55, 1.159), (0.233, 0.142, 0.074), paint, 0.035)
        solid("Reflector", (s * 0.99, 0.46, 1.131), (0.173, 0.01, 0.065), chrome, 0.004)
        for y in (-1.685, 1.513):
            for radius, depth, x, mat in [
                (0.354, 0.257, 0.84, tire),
                (0.26, 0.016, 0.974, gloss),
                (0.233, 0.021, 0.975, chrome),
                (0.197, 0.024, 0.977, gloss),
            ]:
                bpy.ops.mesh.primitive_cylinder_add(
                    vertices=64,
                    radius=radius,
                    depth=depth,
                    location=(s * x, y, 0.355),
                    rotation=(0, pi / 2, 0),
                )
                obj = bpy.context.object
                obj.data.materials.append(mat)
                mod = obj.modifiers.new("Sidewall", "BEVEL")
                mod.width = min(0.035, depth * 0.44)
                mod.segments = 4
                obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
            for i in range(9):
                a = i * 2 * pi / 9
                spoke = solid(
                    "Spoke",
                    (s * 0.991, y + 0.104 * sin(a), 0.355 + 0.104 * cos(a)),
                    (0.016, 0.045, 0.21),
                    chrome,
                    0.006,
                )
                spoke.rotation_euler.x = -a

    def rear(x, z, offset):
        return x, -2.303 + 0.203 * (abs(x) / 0.934) ** 4 - offset, z - 0.04 * x * x

    # Tailgate, wraparound lamps and rear valance.
    xs = [
        -0.932,
        -0.915,
        -0.88,
        -0.82,
        -0.74,
        -0.6,
        -0.43,
        -0.33,
        -0.27,
        0,
        0.27,
        0.33,
        0.43,
        0.6,
        0.74,
        0.82,
        0.88,
        0.915,
        0.932,
    ]
    grid(
        "Black light bar",
        [
            [rear(x, 0.87 + dz * (0.3 + abs(x) ** 1.1), 0.021) for x in xs]
            for dz in (-0.074, -0.07, 0.01, 0.021, 0.022)
        ],
        gloss,
    )
    tube("Deck lip", [rear(x, 0.981, 0.014) for x in xs], 0.011, gloss)
    tube("Shoulder gleam", [rear(x, 0.915, 0.007) for x in xs], 0.007, chrome)
    for s in (-1, 1):
        profile = [
            (0.355, 0.86),
            (0.534, 0.864),
            (0.817, 0.869),
            (0.888, 0.866),
            (0.923, 0.85),
            (0.889, 0.831),
            (0.814, 0.814),
            (0.68, 0.795),
        ]
        tube("Lamp housing", [rear(s * x, z, 0.033) for x, z in profile], 0.028, lens)
        tube("Light signature", [rear(s * x, z, 0.053) for x, z in profile], 0.013, led)
        tube(
            "Auxiliary light",
            [rear(s * x, z, 0.051) for x, z in ((0.49, 0.832), (0.63, 0.835), (0.77, 0.84))],
            0.008,
            led,
        )
        tube(
            "Boot seam",
            [
                rear(s * x, z, -0.012)
                for x, z in (
                    (0.655, 0.93),
                    (0.65, 0.852),
                    (0.624, 0.63),
                    (0.576, 0.575),
                    (0.39, 0.565),
                    (0.0, 0.565),
                )
            ],
            0.007,
            chrome,
        )
        tube(
            "Rear reflector",
            [rear(s * x, z, 0.04) for x, z in ((0.686, 0.433), (0.762, 0.454), (0.86, 0.471))],
            0.012,
            lens,
        )
    # Original three-piece emblem, deliberately unbranded.
    for s in (-1, 1):
        tube(
            "Mark",
            [(0, -2.323, 0.72), (s * 0.051, -2.323, 0.757), (s * 0.084, -2.323, 0.754)],
            0.009,
            gloss,
        )
    solid("Plate recess", (0, -2.3, 0.471), (0.516, 0.071, 0.157), gloss, 0.027)
    solid("Plate", (0, -2.34, 0.473), (0.452, 0.018, 0.111), silver, 0.009)
    for i in range(7):
        solid("Plate mark", ((i - 3) * 0.051, -2.351, 0.473), (0.028, 0.007, 0.053), gloss, 0.002)
    grid(
        "Rear diffuser",
        [
            [rear(x * w, z + 0.242 * abs(x) ** 5, off - 0.03 * abs(x)) for x in xs]
            for z, off, w in (
                (0.254, -0.198, 0.80),
                (0.274, -0.119, 0.91),
                (0.306, -0.015, 0.94),
                (0.326, 0.039, 0.958),
                (0.34, 0.039, 0.937),
            )
        ],
        gloss,
    )
    tube(
        "Lower lip",
        [rear(0.941 * x, 0.305 + 0.23 * abs(x) ** 5, -0.002) for x in xs],
        0.018,
        chrome,
    )
    solid("Flat floor", (0, 0, 0.241), (1.557, 3.89, 0.137), tire, 0.06)


def traffic_model(tall):
    """Two simplified companion vehicles with different rooflines."""
    shell = material(
        "Fleet paint", (0.30, 0.35, 0.42) if tall else (0.16, 0.20, 0.24), 0.28, 0.27, 0.25
    )
    dark = material("Trim", (0.017, 0.023, 0.032), 0.35, 0.32)
    glass = material("Tinted", (0.035, 0.047, 0.065), 0.5, 0.19, 0.54)
    chrome = material("Plate", (0.42, 0.46, 0.51), 0.36)
    red = material("Brake lens", (0.6, 0.002, 0.006), 0.37, 0.15, 0.32, 0.5)
    rubber = material("Tyres", (0.009, 0.011, 0.016), 0, 0.67)
    for side in (-1, 1):
        for y in (-1.52, 1.48):
            bpy.ops.mesh.primitive_cylinder_add(
                vertices=32,
                radius=0.35,
                depth=0.226,
                location=(side * 0.827, y, 0.35),
                rotation=(0, pi * 0.5, 0),
            )
            wheel = bpy.context.object
            wheel.data.materials.append(rubber)
            mod = wheel.modifiers.new("Corner", "BEVEL")
            mod.width = 0.036
            mod.segments = 4
    solid("Lower bumper", (0, 0, 0.491), (1.865, 4.36, 0.446), dark, 0.146)
    solid("Side panels", (0, 0, 0.811), (1.93, 4.46, 0.808), shell, 0.214)
    solid("Rear dam", (0, -2.195, 0.41), (1.768, 0.129, 0.187), dark, 0.062)
    solid("Rear plate", (0, -2.24, 0.68), (0.47, 0.027, 0.129), chrome, 0.008)
    height = 1.88 if tall else 1.58
    rear = -2.11 if tall else -1.65

    def row(y, w, z):
        return [(-w, y, z), (w, y, z)]

    for s in (-1, 1):
        solid("Mirror", (s * 1.003, 0.55, 1.15), (0.209, 0.179, 0.12), dark, 0.052)
    # Raked glazing on a tapered cabin.
    for s in (-1, 1):
        grid(
            "Side glass",
            [
                [(s * x, y, z) for y in (a, b)]
                for x, z, a, b in (
                    (0.891, 1.095, -2.115, 1.24),
                    (0.876, 1.21, -2.079, 1.07),
                    (0.798, height - 0.073, rear, 0.50),
                )
            ],
            glass,
            1,
            s < 0,
        )
        for y in (-0.83, 0.08):
            tube(
                "Black pillar", [(s * 0.894, y, 1.118), (s * 0.796, y, height - 0.064)], 0.036, dark
            )
        tube(
            "Pillar",
            [
                (s * 0.839, -2.119, 1.069),
                (s * 0.846, -2.08, 1.218),
                (s * 0.769, rear, height - 0.069),
            ],
            0.077,
            shell,
        )
    grid(
        "Tail window",
        [
            row(-2.221, 0.815, 1.066),
            row(-2.206, 0.847, 1.17),
            row((rear - 2.2) * 0.5, 0.813, (height + 1.12) * 0.5),
            row(rear, 0.763, height - 0.067),
        ],
        glass,
        1,
    )
    solid("Roof", (0, (rear + 0.63) * 0.5, height - 0.09), (1.67, 0.63 - rear, 0.185), shell, 0.085)
    solid("Spoiler", (0, rear, height - 0.057), (1.724, 0.258, 0.093), shell, 0.042)
    solid("Rear glass base", (0, -2.221, 1.065), (1.716, 0.096, 0.117), dark, 0.039)
    solid("Brake strip", (0, rear - 0.132, height - 0.082), (0.539, 0.026, 0.036), red, 0.011)
    if tall:
        for s in (-1, 1):
            solid("Tail lamp", (s * 0.822, -2.183, 0.979), (0.142, 0.16, 0.389), dark, 0.061)
            solid("Vertical light", (s * 0.822, -2.271, 0.979), (0.045, 0.04, 0.269), red, 0.018)
            solid("Lamp", (s * 0.722, -2.256, 1.064), (0.215, 0.03, 0.055), red, 0.01)
    else:
        solid("Rear strip", (0, -2.245, 0.937), (1.749, 0.086, 0.137), dark, 0.04)
        for s in (-1, 1):
            tube(
                "C-shaped light",
                [
                    (s * 0.48, -2.281, 0.961),
                    (s * 0.790, -2.287, 0.961),
                    (s * 0.781, -2.285, 0.898),
                    (s * 0.643, -2.279, 0.893),
                ],
                0.019,
                red,
            )
    solid("Badge", (0, -2.291, 0.931), (0.132, 0.022, 0.045), chrome, 0.009)


def render(out, quality, poses, vehicle):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.use_nodes = True
    background = scene.world.node_tree.nodes.get("Background")
    background.inputs["Color"].default_value = (0.38, 0.428, 0.535, 1)
    background.inputs["Strength"].default_value = 0.42
    if vehicle == "car":
        model()
    else:
        traffic_model(vehicle == "van")
    lamp((-3.6, -3, 6.3), 5, 0.92, 870, (0.98, 0.99, 1))
    lamp((3.9, -2.35, 3.1), 2.2, 4, 430, (0.82, 0.89, 1))
    lamp((1, 4.8, 4.9), 6, 1.3, 590, (1, 1, 1))
    lamp((-4.1, 1.91, 1.59), 1.3, 3, 238, (0.75, 0.86, 1))
    bpy.ops.object.camera_add()
    scene.camera = cam = bpy.context.object
    cam.data.lens = 78
    scene.render.engine = "CYCLES"
    scene.cycles.samples = quality
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 5
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = 384
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    out.mkdir(parents=True, exist_ok=True)
    for angle in poses:
        rad = radians(angle)
        cam.location = (sin(rad) * 8.04, -cos(rad) * 8.04, 3.17)
        cam.rotation_euler = (
            (Vector((0, 0, 0.523)) - cam.location).to_track_quat("-Z", "Y").to_euler()
        )
        scene.render.filepath = str((out / f"{vehicle}-{angle}.png").absolute())
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("out", type=Path)
    cli.add_argument("--samples", type=int, default=24)
    cli.add_argument("--poses", type=int, nargs="+", default=list(range(0, 15, 2)))
    cli.add_argument("--vehicle", choices=["car", "crossover", "van", "all"], default="all")
    args = cli.parse_args()
    for vehicle in ("car", "crossover", "van"):
        if args.vehicle in (vehicle, "all"):
            render(args.out, args.samples, args.poses if vehicle == "car" else [0, 7, 14], vehicle)
