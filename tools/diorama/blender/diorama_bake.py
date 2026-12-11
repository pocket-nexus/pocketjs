"""Blender (Cycles) helpers that bake the 2D image kits of PocketJS dioramas.

A recipe script appends this directory to ``sys.path``, imports the module and
runs headless:

    Blender -b --factory-startup --python <recipe.py> -- <args>

Kit space: 1 unit = 1 output pixel; x right, y down (screen order), z up from
the floor toward a top-down viewer. Blender world space is (x, -y, z) of kit
space; every function here takes and returns kit-space values.

Each render writes a 32-bit multilayer OpenEXR to a temporary directory, reads
its passes with OpenImageIO (bundled with Blender) and post-processes them in
numpy: box downsampling of the supersampled render, the view transform, and
the encodings of the output PNGs. PNGs are written by this module (8-bit, no
colour chunks), so their bytes depend on the pixels only.
"""

import json
import math
import os
import shutil
import tempfile
import time
import zlib
import struct

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

_STATE = {"view": "Standard", "exposure": 0.0, "tmp": None, "renders": 0, "seconds": 0.0, "ocio": {}}


# ------------------------------------------------------------------ spaces


def to_blender(p):
    """A kit-space point or direction (x, y[, z]) as a Blender vector."""
    return Vector((float(p[0]), -float(p[1]), float(p[2]) if len(p) > 2 else 0.0))


def from_blender(v):
    return [float(v[0]), -float(v[1]), float(v[2])]


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    return (v / np.linalg.norm(v)).tolist()


# ------------------------------------------------------------------- scene


def reset_scene():
    """Empty factory scene. Returns the scene."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if _STATE["tmp"] is None:
        _STATE["tmp"] = tempfile.mkdtemp(prefix="diorama-")
    return bpy.context.scene


def _select_device(device):
    if device == "CPU":
        return "CPU"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    kinds = ["METAL", "OPTIX", "CUDA", "HIP", "ONEAPI"] if device == "AUTO" else [device]
    for kind in kinds:
        try:
            prefs.compute_device_type = kind
        except TypeError:
            continue
        prefs.get_devices()
        if any(d.type == kind for d in prefs.devices):
            for d in prefs.devices:
                d.use = d.type == kind
            return kind
    return "CPU"


def setup_cycles(samples=128, denoise=True, device="AUTO", view="Standard", exposure=0.0, transparent=True, bounces=8, seed=0, clamp_indirect=10.0):
    """Cycles with a fixed sample count (adaptive sampling off), OpenImageDenoise
    on the combined pass, a 1 px box pixel filter and a transparent film.

    device: "AUTO" takes the first GPU backend Blender finds (Metal, OptiX,
    CUDA, HIP, oneAPI) and falls back to the CPU; or name one of them, or "CPU".

    view: the view transform applied to colour outputs (render_piece,
    render_passes' glossy): "Standard" is the sRGB curve on the clipped linear
    value, so a linear value maps to one display value and a runtime that
    multiplies or adds light in linear space reproduces the bake. "AgX" and
    "Filmic" compress highlights and desaturate bright colours; they suit
    pieces that are only alpha-composited. Data outputs (normal, diffuse,
    shadow) are never view-transformed. Returns the device used.
    """
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    used = _select_device(device)
    c = sc.cycles
    c.device = "CPU" if used == "CPU" else "GPU"
    c.samples = samples
    c.use_adaptive_sampling = False
    c.seed = seed
    c.use_denoising = denoise
    if denoise:
        c.denoiser = "OPENIMAGEDENOISE"
        c.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        c.denoising_prefilter = "ACCURATE"
    c.pixel_filter_type = "BOX"
    c.filter_width = 1.0
    c.max_bounces = bounces
    c.diffuse_bounces = min(4, bounces)
    c.glossy_bounces = min(4, bounces)
    c.transmission_bounces = max(12, bounces)
    c.transparent_max_bounces = 8
    c.sample_clamp_indirect = clamp_indirect
    sc.render.film_transparent = transparent
    sc.render.use_persistent_data = False
    sc.display_settings.display_device = "sRGB"
    sc.view_settings.view_transform = view
    sc.view_settings.look = "None"
    sc.view_settings.exposure = exposure
    sc.view_settings.gamma = 1.0
    _STATE["view"] = view
    _STATE["exposure"] = exposure
    print("diorama: Cycles on %s, %d samples, view %s" % (used, samples, view))
    return used


# ------------------------------------------------------------------ lights


def socket(sockets, identifier):
    """A node socket by identifier ("A_Color"): names repeat on Mix nodes."""
    for s in sockets:
        if s.identifier == identifier:
            return s
    raise KeyError(identifier)


def _sun(name, direction, strength, color, angle, shadow):
    data = bpy.data.lights.get(name) or bpy.data.lights.new(name, "SUN")
    data.energy = strength * math.pi  # Cycles: a white diffuse surface facing a sun of energy E has value E / pi
    data.color = color
    data.angle = math.radians(angle)
    data.use_shadow = shadow
    ob = bpy.data.objects.get(name) or bpy.data.objects.new(name, data)
    if ob.name not in bpy.context.scene.collection.objects:
        bpy.context.scene.collection.objects.link(ob)
    # A sun shines along its local -Z: point +Z at the light.
    ob.rotation_mode = "QUATERNION"
    ob.rotation_quaternion = to_blender(direction).normalized().to_track_quat("Z", "Y")
    return ob


def light_rig(
    key_direction=(-0.5, -0.5, 0.71),
    key_strength=1.0,
    key_color=(1.0, 1.0, 1.0),
    key_angle=4.0,
    fill_direction=(0.6, 0.45, 0.66),
    fill_strength=0.1,
    fill_color=(1.0, 1.0, 1.0),
    fill_angle=30.0,
    fill_shadow=False,
    ambient_strength=0.3,
    ambient_color=(1.0, 1.0, 1.0),
    ambient_horizon=0.6,
    ambient_ground=0.2,
):
    """Key and fill sun lights and a world (sky) light, the same for every piece.

    Directions point toward the light in kit space and are normalised. A sun
    of strength S gives a white diffuse surface facing it the linear value S
    (the Blender light energy is S * pi);
    `angle` is the sun's angular diameter in degrees (shadow softness). The
    world radiance is ambient_strength * ambient_color times 1 at the zenith,
    `ambient_horizon` at the horizon (linear in the direction's z) and
    `ambient_ground` below it, so a white floor facing up receives
    ambient_strength * (ambient_horizon + (1 - ambient_horizon) * 2/3) from
    the sky. Returns the rig as a dict for kit.json.
    """
    key = _sun("diorama_key", key_direction, key_strength, key_color, key_angle, True)
    fill = _sun("diorama_fill", fill_direction, fill_strength, fill_color, fill_angle, fill_shadow)
    sc = bpy.context.scene
    world = bpy.data.worlds.get("diorama_world") or bpy.data.worlds.new("diorama_world")
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    coords = nt.nodes.new("ShaderNodeTexCoord")
    split = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    scale = nt.nodes.new("ShaderNodeMapRange")
    scale.inputs["From Min"].default_value = -1.0
    scale.inputs["From Max"].default_value = 1.0
    ramp.color_ramp.interpolation = "LINEAR"
    els = ramp.color_ramp.elements
    els[0].position, els[0].color = 0.0, (ambient_ground,) * 3 + (1.0,)
    els[1].position, els[1].color = 1.0, (1.0, 1.0, 1.0, 1.0)
    mid = els.new(0.5)
    mid.color = (ambient_horizon,) * 3 + (1.0,)
    below = els.new(0.499)
    below.color = (ambient_ground,) * 3 + (1.0,)
    tint = nt.nodes.new("ShaderNodeMix")
    tint.data_type = "RGBA"
    tint.blend_type = "MULTIPLY"
    socket(tint.inputs, "Factor_Float").default_value = 1.0
    socket(tint.inputs, "B_Color").default_value = tuple(ambient_color) + (1.0,)
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = ambient_strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(coords.outputs["Generated"], split.inputs[0])
    nt.links.new(split.outputs["Z"], scale.inputs["Value"])
    nt.links.new(scale.outputs["Result"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], socket(tint.inputs, "A_Color"))
    nt.links.new(socket(tint.outputs, "Result_Color"), bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return {
        "direction": [round(v, 6) for v in unit(key_direction)],
        "key": {"direction": [round(v, 6) for v in unit(key_direction)], "strength": key_strength, "color": list(key_color), "angle": key_angle},
        "fill": {"direction": [round(v, 6) for v in unit(fill_direction)], "strength": fill_strength, "color": list(fill_color), "angle": fill_angle, "shadow": fill_shadow},
        "ambient": {"strength": ambient_strength, "color": list(ambient_color), "horizon": ambient_horizon, "ground": ambient_ground},
    }


# ----------------------------------------------------------------- cameras


def _camera_object(name):
    data = bpy.data.cameras.get(name) or bpy.data.cameras.new(name)
    ob = bpy.data.objects.get(name) or bpy.data.objects.new(name, data)
    if ob.name not in bpy.context.scene.collection.objects:
        bpy.context.scene.collection.objects.link(ob)
    bpy.context.scene.camera = ob
    return ob


def ortho_camera(size, anchor=(0, 0), at=(0, 0), height=1000.0, name="diorama_camera"):
    """Straight top-down orthographic camera over a canvas of `size` px where
    1 unit = 1 px and the canvas point `anchor` (continuous px coordinates,
    origin at the canvas's top-left corner) sees the kit point `at`."""
    w, h = size
    ob = _camera_object(name)
    cam = ob.data
    cam.type = "ORTHO"
    cam.sensor_fit = "AUTO"
    cam.ortho_scale = float(max(w, h))
    cam.shift_x = cam.shift_y = 0.0
    cam.clip_start = 0.5
    cam.clip_end = height * 2.0
    cx = at[0] - anchor[0] + w / 2.0
    cy = at[1] - anchor[1] + h / 2.0
    ob.rotation_mode = "XYZ"
    ob.rotation_euler = (0.0, 0.0, 0.0)
    ob.location = to_blender((cx, cy, height))
    _set_resolution(size, 1)
    return ob


def perspective_camera(size, eye, target, fov_y=40.0, up=(0, -1, 0), name="diorama_camera", near=1.0, far=10000.0):
    """Perspective camera at kit point `eye` looking at `target` with a
    vertical field of view of `fov_y` degrees. `up` (kit space) is the
    direction that appears toward the top of the image."""
    ob = _camera_object(name)
    cam = ob.data
    cam.type = "PERSP"
    cam.sensor_fit = "VERTICAL"
    cam.angle_y = math.radians(fov_y)
    cam.shift_x = cam.shift_y = 0.0
    cam.clip_start = near
    cam.clip_end = far
    e, t, u = to_blender(eye), to_blender(target), to_blender(up).normalized()
    f = (t - e).normalized()
    r = f.cross(u).normalized()
    u = r.cross(f)
    rot = Matrix((r, u, -f)).transposed()
    ob.matrix_world = Matrix.Translation(e) @ rot.to_4x4()
    _set_resolution(size, 1)
    return ob


def _set_resolution(size, k):
    r = bpy.context.scene.render
    r.resolution_x = int(size[0] * k)
    r.resolution_y = int(size[1] * k)
    r.resolution_percentage = 100
    r.pixel_aspect_x = r.pixel_aspect_y = 1.0


def _rows(m):
    return [round(float(m[i][j]), 9) for i in range(4) for j in range(4)]


def export_camera(path, camera, size):
    """Write the camera as JSON (format pocket-diorama-camera/1).

    Matrices are row-major and act on column vectors in kit space:
    clip = projection @ view @ (x, y, z, 1). `screenFromWorld` adds the
    viewport transform: (sx, sy, sz, sw) = screenFromWorld @ (x, y, z, 1)
    gives the pixel (sx / sw, sy / sw), origin at the top-left corner of the
    viewport, y down. Camera space is Blender's: x right, y up, looking along
    -z.
    """
    w, h = size
    _set_resolution(size, 1)
    dg = bpy.context.evaluated_depsgraph_get()
    proj = camera.calc_matrix_camera(dg, x=w, y=h, scale_x=1.0, scale_y=1.0)
    flip = Matrix.Diagonal((1.0, -1.0, 1.0, 1.0))
    view = camera.matrix_world.inverted() @ flip
    vp = proj @ view
    viewport = Matrix(((w / 2.0, 0, 0, w / 2.0), (0, -h / 2.0, 0, h / 2.0), (0, 0, 0.5, 0.5), (0, 0, 0, 1)))
    data = camera.data
    doc = {
        "format": "pocket-diorama-camera/1",
        "projection": "orthographic" if data.type == "ORTHO" else "perspective",
        "space": "kit: 1 unit = 1 px, x right, y down, z up toward a top-down viewer",
        "viewport": [w, h],
        "position": [round(v, 6) for v in from_blender(camera.matrix_world.translation)],
        "near": data.clip_start,
        "far": data.clip_end,
        "view": _rows(view),
        "projectionMatrix": _rows(proj),
        "viewProjection": _rows(vp),
        "screenFromWorld": _rows(viewport @ vp),
    }
    if data.type == "ORTHO":
        doc["orthoScale"] = data.ortho_scale
    else:
        doc["fovY"] = round(math.degrees(data.angle_y), 6)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as f:
        json.dump(doc, f, indent=2)
        f.write("\n")
    return doc


# -------------------------------------------------------------- visibility


def _flatten(items):
    out = []
    if items is None:
        return out
    if isinstance(items, (bpy.types.Object, bpy.types.Collection)):
        items = [items]
    for it in items:
        if isinstance(it, bpy.types.Collection):
            out.extend(it.all_objects)
        elif isinstance(it, bpy.types.Object):
            out.append(it)
            out.extend(it.children_recursive)
        else:
            out.extend(_flatten(it))
    return out


class _Visibility:
    """Render only `camera` objects for camera rays; `lighting` objects stay in
    the scene for shadows, reflections and bounce light; `catcher` becomes a
    camera-visible shadow catcher; every other object leaves the render."""

    def __init__(self, camera=(), lighting=(), catcher=None):
        self.camera = {o.name for o in _flatten(camera)}
        self.lighting = {o.name for o in _flatten(lighting)}
        self.catcher = catcher.name if catcher is not None else None
        self.saved = []

    def __enter__(self):
        for ob in bpy.context.scene.objects:
            if ob.type in ("CAMERA", "LIGHT", "EMPTY"):
                continue
            self.saved.append((ob, ob.hide_render, ob.visible_camera, ob.is_shadow_catcher))
            ob.is_shadow_catcher = False
            if ob.name == self.catcher:
                ob.hide_render, ob.visible_camera, ob.is_shadow_catcher = False, True, True
            elif ob.name in self.camera:
                ob.hide_render, ob.visible_camera = False, True
            elif ob.name in self.lighting:
                ob.hide_render, ob.visible_camera = False, False
            else:
                ob.hide_render = True
        return self

    def __exit__(self, *exc):
        for ob, hide, cam, catcher in self.saved:
            ob.hide_render, ob.visible_camera, ob.is_shadow_catcher = hide, cam, catcher
        return False


# ------------------------------------------------------------------ render

_PASSES = {
    "normal": ("use_pass_normal",),
    "diffuse": ("use_pass_diffuse_direct", "use_pass_diffuse_indirect", "use_pass_diffuse_color"),
    "glossy": ("use_pass_glossy_direct", "use_pass_glossy_indirect", "use_pass_glossy_color"),
}


def read_exr_layers(path):
    """Every part of a multilayer EXR as {pass name: (h, w, c) float32}, top row first."""
    import OpenImageIO as oiio

    inp = oiio.ImageInput.open(path)
    if inp is None:
        raise RuntimeError("cannot open %s: %s" % (path, oiio.geterror()))
    layers = {}
    sub = 0
    while inp.seek_subimage(sub, 0):
        spec = inp.spec()
        px = np.asarray(inp.read_image(sub, 0, 0, spec.nchannels, oiio.FLOAT), dtype=np.float32)
        name = spec.get_string_attribute("name") or spec.channelnames[0].rsplit(".", 1)[0]
        layers[name.split(".", 1)[-1]] = px.reshape(spec.height, spec.width, spec.nchannels)
        sub += 1
    inp.close()
    return layers


def _render(size, supersample, passes=(), samples=None, shadow_catcher=False, label="render"):
    sc = bpy.context.scene
    vl = sc.view_layers[0]
    for flags in _PASSES.values():
        for flag in flags:
            setattr(vl, flag, False)
    for p in passes:
        for flag in _PASSES[p]:
            setattr(vl, flag, True)
    vl.cycles.use_pass_shadow_catcher = shadow_catcher
    _set_resolution(size, supersample)
    keep = sc.cycles.samples
    if samples:
        sc.cycles.samples = samples
    s = sc.render.image_settings
    if hasattr(s, "media_type"):  # Blender 5: the format list depends on the media type
        s.media_type = "MULTI_LAYER_IMAGE"
    s.file_format = "OPEN_EXR_MULTILAYER"
    s.color_depth = "32"
    s.exr_codec = "ZIP"
    _STATE["renders"] += 1
    path = os.path.join(_STATE["tmp"], "r%04d.exr" % _STATE["renders"])
    sc.render.filepath = path
    bpy.context.view_layer.update()
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    dt = time.time() - t0
    _STATE["seconds"] += dt
    sc.cycles.samples = keep
    print("diorama: %s %dx%d x%d, %d samples, %.1f s" % (label, size[0], size[1], supersample, samples or keep, dt))
    layers = read_exr_layers(path)
    os.remove(path)
    return layers


def render_seconds():
    """Total Cycles time of the renders so far."""
    return _STATE["seconds"]


def downsample(a, k):
    """Box filter: mean of each k x k block."""
    if k == 1:
        return a
    h, w = a.shape[:2]
    return a.reshape(h // k, k, w // k, k, *a.shape[2:]).mean(axis=(1, 3))


def _covered(value, alpha, eps=1e-6):
    a = alpha[..., None] if value.ndim == 3 else alpha
    return np.where(a > eps, value / np.maximum(a, eps), 0.0)


def _ocio_processor(view):
    procs = _STATE["ocio"]
    if view not in procs:
        import PyOpenColorIO as ocio

        cfg = ocio.Config.CreateFromFile(os.path.join(bpy.utils.resource_path("LOCAL"), "datafiles", "colormanagement", "config.ocio"))
        t = ocio.DisplayViewTransform(src="scene_linear", display="sRGB", view=view)
        procs[view] = cfg.getProcessor(t).getDefaultCPUProcessor()
    return procs[view]


def srgb_encode(linear):
    """The sRGB transfer curve on values clipped to 0..1."""
    x = np.clip(linear, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1.0 / 2.4) - 0.055)


def srgb_decode(encoded):
    x = np.clip(encoded, 0.0, 1.0)
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def to_display(rgb, view=None):
    """Linear scene colour (straight, not premultiplied) to 0..1 display values
    with the view transform set by setup_cycles (Blender's OCIO config)."""
    view = view or _STATE["view"]
    rgb = np.asarray(rgb, dtype=np.float32) * (2.0 ** _STATE["exposure"])
    if view == "Standard":
        return srgb_encode(rgb)
    flat = np.ascontiguousarray(rgb.reshape(-1, 3), dtype=np.float32)
    _ocio_processor(view).applyRGB(flat)
    return np.clip(flat.reshape(rgb.shape), 0.0, 1.0)


def render_piece(path, objects, size, anchor=(0, 0), at=(0, 0), supersample=8, samples=None, context=(), opaque=False, mask=None, camera=None):
    """Render `objects` alone onto a transparent canvas of `size` px and write
    an RGBA PNG (RGB if `opaque`) to `path` (skipped when None).

    The camera sees only `objects`; `context` objects stay in the scene for
    shadows, reflections and bounce light. The render runs at `supersample`
    times the canvas size and is box-downsampled with premultiplied alpha.
    `mask` (h, w) multiplies the alpha. An opaque piece is composited over
    black. Returns {"rgb": display colour (straight), "alpha", "linear":
    straight linear colour}.
    """
    camera = camera or ortho_camera(size, anchor, at)
    with _Visibility(camera=objects, lighting=context):
        layers = _render(size, supersample, samples=samples, label="piece %s" % os.path.basename(path or "-"))
    rgba = downsample(layers["Combined"], supersample)
    alpha = np.clip(rgba[..., 3], 0.0, 1.0)
    if opaque:
        linear = rgba[..., :3]
        alpha = np.ones_like(alpha)
    else:
        linear = _covered(rgba[..., :3], alpha)
    if mask is not None:
        alpha = alpha * mask
    rgb = to_display(linear)
    if path:
        write_png(path, rgb, None if opaque else alpha)
    return {"rgb": rgb, "alpha": alpha, "linear": linear}


def _catcher_floor(z, material, extent):
    mesh = bpy.data.meshes.new("diorama_catcher")
    r = extent
    mesh.from_pydata([(-r, -r, z), (r, -r, z), (r, r, z), (-r, r, z)], [], [(0, 1, 2, 3)])
    ob = bpy.data.objects.new("diorama_catcher", mesh)
    bpy.context.scene.collection.objects.link(ob)
    if material is None:
        material = principled("diorama_catcher_grey", (0.5, 0.5, 0.5), roughness=0.8, specular=0.2)
    mesh.materials.append(material)
    return ob


def _feather(size, px):
    w, h = size
    yy, xx = np.mgrid[0:h, 0:w]
    edge = np.minimum(np.minimum(xx + 0.5, w - xx - 0.5), np.minimum(yy + 0.5, h - yy - 0.5))
    return np.clip(edge / px, 0.0, 1.0)


def render_shadow(path, casters, size, anchor=(0, 0), at=(0, 0), floor_z=0.0, floor_material=None, supersample=4, samples=None, context=(), mask=None, weight=None, strength=1.0, ao=0.0, ao_distance=8.0, feather=0, camera=None):
    """Darkness that `casters` add to a floor plane at height `floor_z`.

    The casters are invisible to the camera; the floor is a Cycles shadow
    catcher, and its Shadow Catcher pass gives q = light with the casters /
    light without them, which covers the cast shadows of every
    shadow-casting light and the occlusion of the world light. With `ao` > 0
    the Ambient Occlusion pass (rays of length `ao_distance`, AO = 1 open,
    0 closed) adds a contact term: q *= 1 - ao * (1 - AO).

    darkness = clip(1 - q, 0, 1) * strength * mask, faded to 0 over
    `feather` px at the canvas edges. Bounce light that brightens the floor
    (q > 1) is dropped. `weight` (h, w) splits one shadow between pieces
    that tile: darkness = 1 - (1 - darkness) ** weight, so pieces whose
    weights sum to 1 multiply back to the full shadow. Writes RGBA with RGB = 0 and A = darkness: drawing it
    alpha-over multiplies the floor by (1 - A). A warning is printed when the
    darkness reaches the canvas edge (the canvas is too small). Returns the
    darkness array.
    """
    camera = camera or ortho_camera(size, anchor, at)
    floor = _catcher_floor(floor_z, floor_material, 4.0 * max(size) + 1000.0)
    sc = bpy.context.scene
    vl = sc.view_layers[0]
    vl.use_pass_ambient_occlusion = ao > 0.0
    if sc.world is not None:
        sc.world.light_settings.distance = ao_distance
    try:
        with _Visibility(lighting=list(_flatten(casters)) + _flatten(context), catcher=floor):
            layers = _render(size, supersample, samples=samples, shadow_catcher=True, label="shadow %s" % os.path.basename(path or "-"))
    finally:
        vl.use_pass_ambient_occlusion = False
        mesh = floor.data
        bpy.data.objects.remove(floor)
        bpy.data.meshes.remove(mesh)
    q = layers.get("Shadow Catcher", layers.get("Noisy Shadow Catcher"))
    q = np.clip(q[..., 0] * 0.2126 + q[..., 1] * 0.7152 + q[..., 2] * 0.0722, 0.0, 1.0)
    if ao > 0.0:
        q = q * (1.0 - ao * (1.0 - np.clip(layers["Ambient Occlusion"][..., 0], 0.0, 1.0)))
    dark = np.clip((1.0 - downsample(q, supersample)) * strength, 0.0, 1.0)
    if mask is not None:
        dark = dark * mask
    if weight is not None:
        dark = 1.0 - np.power(1.0 - np.minimum(dark, 0.9999), weight)
    border = max(dark[0].max(), dark[-1].max(), dark[:, 0].max(), dark[:, -1].max())
    if border > 1.0 / 255.0:
        print("diorama: %s: shadow %s reaches the canvas edge (darkness %.3f)" % ("feathered" if feather else "warning", path, border))
    if feather > 0:
        dark = dark * _feather(size, feather)
    if path:
        write_png(path, np.zeros(dark.shape + (3,)), dark)
    return dark


def render_passes(paths, objects, size, anchor=(0, 0), at=(0, 0), supersample=8, samples=None, context=(), diffuse_scale=2.0, camera=None):
    """Light passes of `objects` for runtime shading (impostor LUTs).

    `paths` maps any of "normal", "diffuse", "glossy", "alpha" to a PNG path.
    All values are averaged over the covered part of each pixel; A of every
    PNG is the antialiased coverage.

    normal  RGB = n * 0.5 + 0.5, n = unit camera-space normal with x right,
            y DOWN, z toward the viewer. Data, no transfer curve.
    diffuse RGB = (Diffuse Direct + Diffuse Indirect) / diffuse_scale, linear.
            Cycles divides its light passes by the material colour, so this
            is the irradiance a white-albedo surface receives. Pixels covered
            less than half are clamped to the largest value of the others.
    glossy  RGB = view transform of (Glossy Direct + Glossy Indirect) *
            Glossy Color, the specular light the surface reflects (display).
    alpha   grey = coverage.

    `context` objects (a floor, for example) shadow, occlude and light
    `objects` without appearing in the passes. Returns the arrays.
    """
    camera = camera or ortho_camera(size, anchor, at)
    with _Visibility(camera=objects, lighting=context):
        layers = _render(size, supersample, passes=("normal", "diffuse", "glossy"), samples=samples, label="passes %s" % os.path.basename(paths.get("normal", "-")))
    k = supersample
    alpha = np.clip(downsample(layers["Combined"][..., 3], k), 0.0, 1.0)
    rot = np.array(camera.matrix_world.to_3x3(), dtype=np.float64)
    n = downsample(layers["Normal"], k) @ rot  # world -> camera axes
    n = _covered(n, alpha)
    n[..., 1] *= -1.0
    length = np.linalg.norm(n, axis=-1, keepdims=True)
    n = np.where(length > 1e-6, n / np.maximum(length, 1e-6), 0.0)
    diffuse = _covered(downsample(layers["Diffuse Direct"] + layers["Diffuse Indirect"], k), alpha)
    solid = alpha >= 0.5
    if solid.any():
        # Few samples reach a pixel the surface barely covers; dividing by
        # its coverage magnifies their noise. Keep it inside the range of
        # the pixels covered at least half.
        diffuse = np.minimum(diffuse, diffuse[solid].max(axis=0))
    glossy = _covered(downsample((layers["Glossy Direct"] + layers["Glossy Indirect"]) * layers["Glossy Color"], k), alpha)
    out = {"alpha": alpha, "normal": n, "diffuse": diffuse, "glossy": glossy}
    if "normal" in paths:
        write_png(paths["normal"], np.where(alpha[..., None] > 0, n * 0.5 + 0.5, 0.5), alpha)
    if "diffuse" in paths:
        write_png(paths["diffuse"], diffuse / diffuse_scale, alpha)
    if "glossy" in paths:
        write_png(paths["glossy"], to_display(glossy), alpha)
    if "alpha" in paths:
        write_png(paths["alpha"], np.repeat(alpha[..., None], 3, axis=-1), None)
    return out


# --------------------------------------------------------------------- PNG


def _paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = np.abs(p - a), np.abs(p - b), np.abs(p - c)
    return np.where((pa <= pb) & (pa <= pc), a, np.where(pb <= pc, b, c))


def encode_png(pixels):
    """8-bit PNG bytes of a (h, w, c) uint8 array, c = 1 (grey), 2 (grey and
    alpha), 3 (RGB) or 4 (RGBA). Each row takes the filter whose output has
    the smallest sum of absolute values."""
    h, w, c = pixels.shape
    raw = pixels.reshape(h, w * c).astype(np.int16)
    left = np.zeros_like(raw)
    left[:, c:] = raw[:, :-c]
    up = np.zeros_like(raw)
    up[1:] = raw[:-1]
    upleft = np.zeros_like(raw)
    upleft[1:, c:] = raw[:-1, :-c]
    cands = np.stack([raw, raw - left, raw - up, raw - (left + up) // 2, raw - _paeth(left, up, upleft)]) & 0xFF
    score = np.abs(cands.astype(np.uint8).view(np.int8).astype(np.int32)).sum(axis=2)
    best = score.argmin(axis=0)
    rows = cands[best, np.arange(h)].astype(np.uint8)
    data = np.concatenate([best.astype(np.uint8)[:, None], rows], axis=1).tobytes()

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)

    colour = {1: 0, 2: 4, 3: 2, 4: 6}[c]
    head = struct.pack(">IIBBBBB", w, h, 8, colour, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(data, 9)) + chunk(b"IEND", b"")


def write_png(path, rgb, alpha=None):
    """Write 0..1 floats (rounded to 8 bits). `alpha` None writes RGB."""
    rgb = np.asarray(rgb, dtype=np.float64)
    parts = [rgb] if alpha is None else [rgb, np.asarray(alpha, dtype=np.float64)[..., None]]
    px = (np.clip(np.concatenate(parts, axis=-1), 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "wb") as f:
        f.write(encode_png(px))


def read_png(path):
    """(h, w, 4) float 0..1 with straight alpha."""
    import OpenImageIO as oiio

    cfg = oiio.ImageSpec()
    cfg.attribute("oiio:UnassociatedAlpha", 1)
    inp = oiio.ImageInput.open(path, cfg)
    spec = inp.spec()
    px = np.asarray(inp.read_image(0, 0, 0, spec.nchannels, oiio.UINT8), dtype=np.float64) / 255.0
    inp.close()
    px = px.reshape(spec.height, spec.width, spec.nchannels)
    if spec.nchannels == 3:
        px = np.concatenate([px, np.ones(px.shape[:2] + (1,))], axis=-1)
    elif spec.nchannels == 2:
        px = np.concatenate([px[..., :1].repeat(3, -1), px[..., 1:]], axis=-1)
    elif spec.nchannels == 1:
        px = np.concatenate([px.repeat(3, -1), np.ones(px.shape[:2] + (1,))], axis=-1)
    return px


# ---------------------------------------------------------------- geometry


def principled(name, base_color, roughness=0.5, metallic=0.0, specular=0.5, coat=0.0, coat_roughness=0.05, transmission=0.0, ior=1.5, emission=None, emission_strength=0.0):
    """A Principled BSDF material. Returns the material; its node tree is open
    for procedural inputs (node "Principled BSDF")."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    b = mat.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = tuple(base_color) + (1.0,)
    b.inputs["Roughness"].default_value = roughness
    b.inputs["Metallic"].default_value = metallic
    b.inputs["Specular IOR Level"].default_value = specular
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = coat_roughness
    b.inputs["Transmission Weight"].default_value = transmission
    b.inputs["IOR"].default_value = ior
    if emission is not None:
        b.inputs["Emission Color"].default_value = tuple(emission) + (1.0,)
        b.inputs["Emission Strength"].default_value = emission_strength
    return mat


def shade(ob, smooth=True, sharp_angle=40.0):
    """Smooth shading with edges sharper than `sharp_angle` degrees kept sharp,
    or flat shading."""
    if smooth:
        ob.data.shade_smooth()
        ob.data.set_sharp_from_angle(angle=math.radians(sharp_angle))
    else:
        ob.data.shade_flat()
    return ob


def _bm_object(name, bm, material, smooth, sharp_angle, location=(0, 0, 0)):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    ob = bpy.data.objects.new(name, mesh)
    ob.location = to_blender(location)
    bpy.context.scene.collection.objects.link(ob)
    if material is not None:
        mesh.materials.append(material)
    return shade(ob, smooth, sharp_angle)


def mesh_object(name, verts, faces, material=None, smooth=True, location=(0, 0, 0), sharp_angle=40.0):
    """An object from kit-space vertices and faces (vertex index lists, any
    winding: normals are recalculated outward). With `smooth`, edges whose
    faces meet at more than `sharp_angle` degrees stay sharp."""
    bm = bmesh.new()
    vs = [bm.verts.new(tuple(to_blender(v))) for v in verts]
    for f in faces:
        bm.faces.new([vs[i] for i in f])
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _bm_object(name, bm, material, smooth, sharp_angle, location)


def lathe(name, profile, segments=64, material=None, location=(0, 0, 0), smooth=True, phase=0.0, sharp_angle=40.0):
    """Surface of revolution about the vertical axis through `location`.
    `profile` lists (radius, z) points; a point with radius 0 becomes one
    vertex on the axis. Profile corners sharper than `sharp_angle` stay sharp."""
    verts, faces, rings = [], [], []
    for r, z in profile:
        if r <= 1e-9:
            rings.append([len(verts)])
            verts.append((0.0, 0.0, z))
            continue
        ring = []
        for i in range(segments):
            a = phase + 2.0 * math.pi * i / segments
            ring.append(len(verts))
            verts.append((r * math.cos(a), r * math.sin(a), z))
        rings.append(ring)
    for ra, rb in zip(rings, rings[1:]):
        if len(ra) == 1 and len(rb) == 1:
            continue
        for i in range(segments):
            j = (i + 1) % segments
            if len(ra) == 1:
                faces.append((ra[0], rb[i], rb[j]))
            elif len(rb) == 1:
                faces.append((ra[i], ra[j], rb[0]))
            else:
                faces.append((ra[i], ra[j], rb[j], rb[i]))
    return mesh_object(name, verts, faces, material, smooth, location, sharp_angle)


def rounded_rect(x0, y0, x1, y1, radius, segments=8):
    """Kit-space outline of a rectangle with rounded corners, clockwise on screen."""
    pts = []
    r = min(radius, (x1 - x0) / 2.0, (y1 - y0) / 2.0)
    corners = ((x1 - r, y0 + r, -90), (x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180))
    for cx, cy, start in corners:
        if r <= 1e-9:
            pts.append((cx, cy))
            continue
        for i in range(segments + 1):
            a = math.radians(start + 90.0 * i / segments)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def prism(name, outline, z0, z1, holes=(), material=None, bevel=0.0, bevel_segments=4, bevel_bottom=False, smooth=True, sharp_angle=30.0):
    """A solid between heights z0 and z1 whose cross-section is the polygon
    `outline` minus the polygons `holes` (kit-space (x, y) lists). `bevel`
    rounds the top edges (and the bottom edges with `bevel_bottom`) and the
    vertical corners sharper than 30 degrees with that radius."""
    bm = bmesh.new()
    edges = []
    for poly in [outline] + list(holes):
        vs = [bm.verts.new(tuple(to_blender((x, y, z0)))) for x, y in poly]
        for a, b in zip(vs, vs[1:] + vs[:1]):
            edges.append(bm.edges.new((a, b)))
    bmesh.ops.triangle_fill(bm, use_beauty=True, use_dissolve=True, edges=edges)
    ext = bmesh.ops.extrude_face_region(bm, geom=bm.faces[:])
    moved = [g for g in ext["geom"] if isinstance(g, bmesh.types.BMVert)]
    bmesh.ops.translate(bm, verts=moved, vec=(0.0, 0.0, z1 - z0))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bevel > 0.0:
        zmid = (z0 + z1) / 2.0
        pick = []
        for e in bm.edges:
            if len(e.link_faces) != 2 or e.calc_face_angle(0.0) < math.radians(30.0):
                continue
            top = all(v.co.z > zmid for v in e.verts)
            bottom = all(v.co.z < zmid for v in e.verts)
            if top or (bottom and bevel_bottom):
                pick.append(e)
        bmesh.ops.bevel(bm, geom=pick, offset=bevel, offset_type="OFFSET", segments=bevel_segments, profile=0.5, affect="EDGES", clamp_overlap=True)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _bm_object(name, bm, material, smooth, sharp_angle)


def cleanup():
    """Remove the temporary render directory."""
    if _STATE["tmp"] and os.path.isdir(_STATE["tmp"]):
        shutil.rmtree(_STATE["tmp"], ignore_errors=True)
        _STATE["tmp"] = None
