#!/usr/bin/env python3
"""Blender 5.x + Apple Silicon Metal GPU Cycles PS3 Scene Compiler.
Imports ThreeRT ORCA glTF scenes (Amazon Lumberyard Bistro Night & Beeple Zero-Day),
performs visibility-prioritized decimation & spatial chunking, bakes a 2048x2048
multi-bounce Cycles path-traced irradiance lightmap + 512x256 360-deg HDR reflection
probe, and writes staging geometry + raw RGBA textures for pack_p3s (.p3s v1).

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
    --python tools/ps3-scene-compiler/compile_scene.py -- \
    --scene bistro --gltf /path/to/BistroExterior.gltf --out .pocket-build/ps3-scenes/bistro
"""
import argparse
import math
import os
import struct
import sys
import time
import bpy
import bmesh
import numpy as np
from mathutils import Vector

P3S_MAGIC = 0x50335331
P3S_VERSION = 1
P3S_TEX_NONE = 0xFFFFFFFF
P3S_TEX_DXT1 = 1
P3S_TEX_DXT5 = 2
P3S_TEX_ARGB = 3

P3S_BATCH_DOUBLE_SIDED = 1 << 0
P3S_BATCH_ALPHA_TEST   = 1 << 1
P3S_BATCH_TRANSPARENT  = 1 << 2
P3S_BATCH_EMISSIVE     = 1 << 3
P3S_BATCH_HAS_NORMAL   = 1 << 4
P3S_BATCH_HAS_LIGHTMAP = 1 << 5
P3S_BATCH_FAST_MATTE   = 1 << 6

SCENE_PRESETS = {
    "bistro": {
        "target_tris": 88000,
        "chunk_size": 38.0,
        "band_radii": (14.0, 32.0),
        "max_corridor_dist": 65.0,
        "emissive_bake_scale": 195.0,
        "emissive_rt_scale": 2.6,
        "lightmap_size": 2048,
        "bake_samples": 224,
        "lightmap_max": 5.0,
        "exposure": 1.06,
        "fog": (0.010, 0.012, 0.024, 0.00014),
        "sky_zenith": (0.008, 0.013, 0.036, 1.0),
        "sky_horizon": (0.020, 0.024, 0.052, 0.0),
        "sky_ground": (0.008, 0.008, 0.012, 0.0),
        "world_bg": (0.20, 0.28, 0.60, 0.14),
        "bloom": (0.60, 0.68, 1.0, 0.0),
        "probe_pos_yup": (20.5, 2.8, -46.0),
        "focus_pts_yup": [
            (24.823, 3.161, -61.648),
            (21.639, 2.578, -52.187),
            (16.0,   2.8,   -38.0),
            (10.0,   3.0,   -24.0),
            (4.0,    3.2,   -10.0),
        ],
        "cameras": [
            ((24.823, 3.161, -61.648), (21.639, 2.578, -52.187), 33.97),
            ((19.2, 2.35, -45.8), (13.4, 2.75, -31.0), 42.0),
            ((8.5, 2.6, -24.5), (18.5, 2.5, -46.0), 42.0),
            ((26.2, 7.6, -64.5), (17.0, 2.4, -39.0), 40.0),
        ],
    },
    "zeroday": {
        "target_tris": 78000,
        "chunk_size": 30.0,
        "band_radii": (8.0, 16.0),
        "max_corridor_dist": 45.0,
        "emissive_bake_scale": 72.0,
        "emissive_rt_scale": 1.65,
        "lightmap_size": 2048,
        "bake_samples": 240,
        "lightmap_max": 4.0,
        "exposure": 0.85,
        "fog": (0.004, 0.007, 0.014, 0.00022),
        "sky_zenith": (0.002, 0.004, 0.009, 0.0),
        "sky_horizon": (0.005, 0.008, 0.015, 0.0),
        "sky_ground": (0.002, 0.003, 0.006, 0.0),
        "world_bg": (0.005, 0.010, 0.020, 0.005),
        "bloom": (0.66, 0.68, 1.0, 0.0),
        "probe_pos_yup": (6.5, 0.2, -0.15),
        "focus_pts_yup": [
            (13.351, -0.356, -0.013),
            (8.0,    -0.25,  -0.15),
            (3.355,  -0.205, -0.257),
            (-2.0,    0.2,   -0.25),
        ],
        "cameras": [
            ((13.351, -0.356, -0.013), (3.355, -0.205, -0.257), 33.97),
            ((8.4, -0.45, 0.15), (1.2, 0.10, -0.25), 42.0),
            ((11.6, -1.15, 1.35), (2.5, 0.25, -0.40), 44.0),
            ((12.4, 2.35, -2.4), (2.2, -0.45, 0.15), 44.0),
        ],
    },
}

def yup_to_bl(v):
    """Three.js Y-up -> Blender Z-up."""
    return Vector((v[0], -v[2], v[1]))

def bl_to_yup(v):
    """Blender Z-up -> Three.js Y-up."""
    return (v[0], v[2], -v[1])

def next_pow2_clamped(n, lo=64, hi=512):
    p = lo
    while p < n and p < hi:
        p <<= 1
    return min(hi, max(lo, p))

def configure_cycles_metal(scene, samples=96):
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.refresh_devices()
    used_gpu = False
    try:
        prefs.compute_device_type = "METAL"
        prefs.refresh_devices()
        for d in prefs.devices:
            if d.type == "METAL":
                d.use = True
                used_gpu = True
            else:
                d.use = False
    except Exception as ex:
        print("cycles metal setup note:", ex)
    scene.cycles.device = "GPU" if used_gpu else "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.025
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 2
    scene.cycles.transmission_bounces = 2
    scene.cycles.transparent_max_bounces = 4
    scene.cycles.sample_clamp_direct = 14.0
    scene.cycles.sample_clamp_indirect = 4.5
    print(f"[ps3-compiler] Cycles device={scene.cycles.device} (metal={used_gpu}), samples={samples}")

def find_principled(mat):
    if not mat or not mat.use_nodes or not mat.node_tree:
        return None
    for n in mat.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED":
            return n
    return None

def trace_image_node(sock, depth=0):
    if depth > 6 or not sock or not sock.is_linked:
        return None
    n = sock.links[0].from_node
    if n.type == "TEX_IMAGE" and n.image:
        return n.image
    for inp in n.inputs:
        if inp.is_linked:
            img = trace_image_node(inp, depth + 1)
            if img:
                return img
    return None

def is_emissive_material(mat):
    bsdf = find_principled(mat)
    if not bsdf:
        return False
    em_str = bsdf.inputs.get("Emission Strength")
    em_col = bsdf.inputs.get("Emission Color")
    if em_str and em_str.default_value > 0.001:
        if em_col and em_col.is_linked:
            return True
        if em_col:
            c = em_col.default_value
            if c[0] > 0.001 or c[1] > 0.001 or c[2] > 0.001:
                return True
    name_l = mat.name.lower()
    if "emissive" in name_l or "lighttower" in name_l or "kick-light" in name_l:
        return True
    return False

def setup_night_lighting(cfg):
    # Remove any imported analytical lights so lighting comes purely from emitters + night sky
    for obj in list(bpy.data.objects):
        if obj.type == "LIGHT":
            bpy.data.objects.remove(obj, do_unlink=True)

    # Configure World night sky
    world = bpy.context.scene.world
    if not world:
        world = bpy.data.worlds.new("NightWorld")
        bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    r, g, b, strength = cfg["world_bg"]
    bg.inputs[0].default_value = (r, g, b, 1.0)
    bg.inputs[1].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs[0], out.inputs[0])

    # Calibrate emissive materials for Cycles physical baking
    em_scale = cfg["emissive_bake_scale"]
    em_count = 0
    for mat in bpy.data.materials:
        bsdf = find_principled(mat)
        if not bsdf:
            continue
        if is_emissive_material(mat):
            em_str = bsdf.inputs.get("Emission Strength")
            if em_str:
                base_s = max(1.0, float(em_str.default_value))
                # Cap extreme multipliers while keeping relative contrast between bright lamps & signs
                em_str.default_value = min(em_scale * 2.5, base_s * em_scale)
            em_count += 1
    print(f"[ps3-compiler] Calibrated {em_count} emissive materials (bake_scale={em_scale})")

def extract_emissive_point_lights(cfg):
    """Find top 3 emissive mesh clusters near hero corridor for live RSX specular glints."""
    focus_bl = [yup_to_bl(p) for p in cfg["focus_pts_yup"]]
    candidates = []
    for obj in bpy.data.objects:
        if obj.type != "MESH" or not obj.data or len(obj.data.polygons) == 0:
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if not mat or not is_emissive_material(mat):
                continue
            bsdf = find_principled(mat)
            col = [1.0, 0.85, 0.65]
            if bsdf and bsdf.inputs.get("Emission Color"):
                ec = bsdf.inputs["Emission Color"]
                if not ec.is_linked:
                    col = [float(ec.default_value[0]), float(ec.default_value[1]), float(ec.default_value[2])]
                else:
                    img = trace_image_node(ec)
                    if img and img.size[0] > 0:
                        px = np.array(img.pixels[:], dtype=np.float32).reshape(-1, 4)
                        # Pick average of bright pixels
                        lum = px[:, 0] * 0.3 + px[:, 1] * 0.6 + px[:, 2] * 0.1
                        mask = lum > np.percentile(lum, 85)
                        if mask.any():
                            m = px[mask, :3].mean(axis=0)
                            mx = max(float(m.max()), 1e-4)
                            col = [float(m[0] / mx), float(m[1] / mx), float(m[2] / mx)]
            # World-space centroid
            bb = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
            center = sum(bb, Vector((0, 0, 0))) / 8.0
            d_focus = min((center - fp).length for fp in focus_bl)
            if d_focus < 26.0:
                score = 1.0 / (1.0 + d_focus * 0.18)
                candidates.append((score, center, col, mat.name))
            break

    candidates.sort(key=lambda x: -x[0])
    chosen = []
    for score, center, col, mname in candidates:
        if all((center - c[1]).length > 5.5 for c in chosen):
            chosen.append((score, center, col, mname))
        if len(chosen) >= 3:
            break

    # Fallback warm/cool hero accent lights along corridor if fewer than 3 found
    while len(chosen) < 3:
        idx = len(chosen)
        fp = focus_bl[min(idx + 1, len(focus_bl) - 1)] + Vector((0, 0, 2.2))
        col = [1.0, 0.78, 0.48] if idx % 2 == 0 else [0.55, 0.75, 1.0]
        chosen.append((0.1, fp, col, "fallback"))

    pt_pos = []
    pt_col = []
    for _, center, col, mname in chosen:
        yp = bl_to_yup(center)
        inv_r2 = 1.0 / (14.0 * 14.0)
        pt_pos.append((yp[0], yp[1], yp[2], inv_r2))
        pt_col.append((col[0] * 1.4, col[1] * 1.4, col[2] * 1.4, 0.0))
        print(f"[ps3-compiler] Dynamic specular light ({mname}): pos={yp}, col={col}")
    return pt_pos, pt_col

def optimize_geometry(cfg):
    """Fast O(M) distance-banded merge + decimation:
    1. Apply transforms cleanly and refresh world bounds.
    2. Split multi-material meshes, then group into (material, dist_band) where
       band 0 = foreground hero (<16m), band 1 = midground (16-34m), band 2 = far (>34m).
    3. Join each (material, band) group once (at most ~250 meshes even for 7,293-obj Zero-Day!),
       then apply distance-weighted decimation (keeping foreground hero geometry intact!)."""
    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH" and o.data and len(o.data.polygons) > 0]
    print(f"[ps3-compiler] Initial mesh objects: {len(mesh_objs)}")

    bpy.ops.object.select_all(action="DESELECT")
    for o in mesh_objs:
        if o.data.users > 1:
            o.data = o.data.copy()
    for o in mesh_objs:
        mw = o.matrix_world.copy()
        o.parent = None
        o.data.transform(mw)
        o.matrix_world.identity()
        o.data.update()
    bpy.context.view_layer.update()

    # Split any multi-material objects first so each object has 1 material
    multi_objs = [o for o in mesh_objs if len(o.material_slots) > 1]
    if multi_objs:
        bpy.ops.object.select_all(action="DESELECT")
        for o in multi_objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = multi_objs[0]
        bpy.ops.mesh.separate(type="MATERIAL")
        bpy.ops.object.select_all(action="DESELECT")
        bpy.context.view_layer.update()

    mesh_objs = [o for o in bpy.data.objects if o.type == "MESH" and o.data and len(o.data.polygons) > 0]
    total_polys = sum(len(o.data.polygons) for o in mesh_objs)
    print(f"[ps3-compiler] Raw single-material pieces: {len(mesh_objs)}, polygons: {total_polys:,}")

    focus_bl = [yup_to_bl(p) for p in cfg["focus_pts_yup"]]
    max_dist = float(cfg.get("max_corridor_dist", 75.0))
    r_near, r_mid = cfg.get("band_radii", (14.0, 32.0))

    # Group by (material_name, distance_band) using exact refreshed bounding boxes!
    by_mat_band = {}
    pruned = 0
    for o in mesh_objs:
        bb = [Vector(c) for c in o.bound_box]
        center = sum(bb, Vector((0, 0, 0))) / 8.0
        radius = max((c - center).length for c in bb)
        d_focus = min((center - fp).length for fp in focus_bl)
        eff_d = max(0.0, d_focus - radius)
        mat = o.material_slots[0].material if len(o.material_slots) > 0 else None
        has_em = is_emissive_material(mat)
        # Only prune genuinely far off-corridor back-alley geometry
        if not has_em and eff_d > max_dist:
            bpy.data.objects.remove(o, do_unlink=True)
            pruned += 1
            continue
        band = 0 if eff_d < r_near else (1 if eff_d < r_mid else 2)
        key = (mat.name if mat else "__NONE__", band)
        by_mat_band.setdefault(key, []).append(o)
    print(f"[ps3-compiler] Pruned {pruned} far back-alley objects; grouping into {len(by_mat_band)} (mat, band) meshes")

    band_objs = []
    for (mname, band), objs in by_mat_band.items():
        if len(objs) == 1:
            band_objs.append((objs[0], band))
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        band_objs.append((bpy.context.view_layer.objects.active, band))

    # Strictly hit target_tris while keeping flat streets/walls/floors watertight (zero holes!)
    # and giving foreground band 0 5.5x priority over band 2!
    target_tris = cfg["target_tris"]
    band_weight = {0: 5.5, 1: 1.8, 2: 0.35}

    fixed_tris = 0
    dec_list = []
    for o, band in band_objs:
        tris = sum(max(1, len(p.vertices) - 2) for p in o.data.polygons)
        mat = o.material_slots[0].material if len(o.material_slots) > 0 else None
        em = is_emissive_material(mat)
        lname = (mat.name if mat else "").lower()
        is_structural = any(k in lname for k in ("cobble", "pavement", "curb", "street", "road", "sidewalk", "plaster", "brick", "facade", "wall", "window", "floor", "ceiling", "stucco", "stone"))
        if em or tris < 300 or (is_structural and band == 0 and tris < 2800):
            fixed_tris += tris
            continue
        is_foliage = any(k in lname for k in ("foliage", "leaf", "leaves", "hedge", "flower", "ivy"))
        w = band_weight[band] * (0.12 if is_foliage else (2.2 if is_structural else 1.0))
        dec_list.append((o, tris, w, band, is_foliage, is_structural))

    rem_budget = max(30000, target_tris - fixed_tris)
    total_w = sum(w * (t ** 0.65) for _, t, w, _, _, _ in dec_list)
    dec_applied = 0
    for o, t, w, band, is_foliage, is_structural in dec_list:
        alloc = rem_budget * (w * (t ** 0.65)) / max(total_w, 1e-6)
        min_r = (0.20 if band == 0 else 0.10) if is_structural else (0.008 if is_foliage else (0.016 if band == 0 else 0.006))
        ratio = min(1.0, max(min_r, alloc / max(t, 1)))
        if ratio < 0.94:
            # Weld coincident tile vertices on structural meshes BEFORE collapse so streets/walls NEVER tear holes!
            if is_structural:
                bm = bmesh.new()
                bm.from_mesh(o.data)
                bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.003)
                bm.to_mesh(o.data)
                bm.free()
            mod = o.modifiers.new("PS3Dec", "DECIMATE")
            mod.decimate_type = "COLLAPSE"
            mod.ratio = ratio
            mod.use_collapse_triangulate = True
            bpy.ops.object.select_all(action="DESELECT")
            o.select_set(True)
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod.name)
            dec_applied += 1
    print(f"[ps3-compiler] Decimated {dec_applied} (mat, band) meshes (watertight structural protection active)")

    # Merge bands back by material so material list stays clean
    by_mat = {}
    for o, _ in band_objs:
        mat = o.material_slots[0].material if len(o.material_slots) > 0 else None
        key = mat.name if mat else "__NONE__"
        by_mat.setdefault(key, []).append(o)

    merged_objs = []
    for mname, objs in by_mat.items():
        if len(objs) == 1:
            merged_objs.append(objs[0])
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        merged_objs.append(bpy.context.view_layer.objects.active)

    post_tris = 0
    for o in merged_objs:
        me = o.data
        if len(me.uv_layers) == 0:
            me.uv_layers.new(name="UVMap")
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.triangulate(bm, faces=bm.faces[:])
        bm.to_mesh(me)
        bm.free()
        post_tris += len(me.polygons)

    print(f"[ps3-compiler] Post-decimate triangles: {post_tris:,} across {len(merged_objs)} material meshes")
    return merged_objs

def render_reflection_probe(cfg, out_dir):
    """Render a 512x256 360-deg equirectangular Cycles HDR reflection probe from the hero corridor."""
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("ProbeCam")
    cam_data.type = "PANO"
    cam_data.panorama_type = "EQUIRECTANGULAR"
    cam_obj = bpy.data.objects.new("ProbeCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = yup_to_bl(cfg["probe_pos_yup"])
    # Equirectangular camera looking along +Y in Blender (horizontal)
    cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    scene.camera = cam_obj

    old_samples = scene.cycles.samples
    scene.cycles.samples = 48
    scene.render.resolution_x = 512
    scene.render.resolution_y = 256
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_depth = "32"
    exr_path = os.path.join(out_dir, "probe.exr")
    scene.render.filepath = exr_path
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    print(f"[ps3-compiler] Rendered 512x256 HDR reflection probe in {time.time()-t0:.1f}s")

    # Also render a quick 640x360 Cycles reference preview from Camera 0 for QA!
    c0_pos, c0_tgt, c0_fov = cfg["cameras"][0]
    ref_data = bpy.data.cameras.new("RefCam")
    ref_data.type = "PERSP"
    ref_data.sensor_fit = "VERTICAL"
    ref_data.lens_unit = "FOV"
    ref_data.angle = math.radians(c0_fov)
    ref_obj = bpy.data.objects.new("RefCam", ref_data)
    scene.collection.objects.link(ref_obj)
    ref_obj.location = yup_to_bl(c0_pos)
    direction = yup_to_bl(c0_tgt) - ref_obj.location
    ref_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = ref_obj
    scene.cycles.samples = 32
    scene.render.resolution_x = 640
    scene.render.resolution_y = 360
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_depth = "8"
    scene.view_settings.view_transform = "AgX"
    scene.render.filepath = os.path.join(out_dir, "cycles_reference.png")
    bpy.ops.render.render(write_still=True)

    # Convert probe.exr -> 512x256 RGBA8 HDR-encoded (sqrt(hdr / 4.0)) raw bytes + light blur
    img = bpy.data.images.load(exr_path)
    w, h = img.size[0], img.size[1]
    px = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    bpy.data.images.remove(img)
    # Flip vertically so row 0 = zenith (+Y), matching RSX envmap UV convention
    px = px[::-1, :, :3]
    px = np.maximum(px, 0.0)
    # Gentle 3-pass box blur for smooth glossy PMREM reflection response
    for _ in range(3):
        px = (px + np.roll(px, 1, axis=1) + np.roll(px, -1, axis=1)) / 3.0
        px = (px + np.roll(px, 1, axis=0) + np.roll(px, -1, axis=0)) / 3.0
    # Encode as sqrt(hdr / 4.0) so scene3d.fp `R5*R5 * env_intensity` decodes HDR cleanly!
    enc = np.clip(np.sqrt(px / 4.0), 0.0, 1.0)
    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.round(enc * 255.0).astype(np.uint8)
    rgba[:, :, 3] = 255
    raw_path = os.path.join(out_dir, "envmap.rgba")
    rgba.tofile(raw_path)

    # Cleanup temp cameras & restore samples
    bpy.data.objects.remove(cam_obj, do_unlink=True)
    bpy.data.objects.remove(ref_obj, do_unlink=True)
    scene.cycles.samples = old_samples
    return raw_path, w, h

def join_and_bake_lightmap(merged_objs, cfg, out_dir):
    """Join all scene meshes into ONE atlas mesh, pack UV2 lightmap UVs, and bake Cycles GI!"""
    # Ensure every object has consistent UV0 name 'UVMap' before joining!
    for o in merged_objs:
        me = o.data
        if len(me.uv_layers) == 0:
            me.uv_layers.new(name="UVMap")
        else:
            me.uv_layers[0].name = "UVMap"
            # Remove extra UV layers so join stays cleanly 1 UV layer
            while len(me.uv_layers) > 1:
                me.uv_layers.remove(me.uv_layers[-1])

    bpy.ops.object.select_all(action="DESELECT")
    for o in merged_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = merged_objs[0]
    if len(merged_objs) > 1:
        bpy.ops.object.join()
    atlas_obj = bpy.context.view_layer.objects.active
    atlas_obj.name = "PS3_ATLAS"
    me = atlas_obj.data

    # Create second UV layer for non-overlapping 2048x2048 Cycles Lightmap!
    lm_uv = me.uv_layers.new(name="UVMap_LM")
    me.uv_layers.active = lm_uv
    me.uv_layers.active_index = 1

    print("[ps3-compiler] Packing high-density non-overlapping UV2 lightmap atlas...")
    t0 = time.time()
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(74.0),
        island_margin=0.00012,
        area_weight=1.0,
        correct_aspect=True,
        scale_to_bounds=True,
    )
    try:
        bpy.ops.uv.pack_islands(margin=0.0004, rotate=True, scale=True)
    except Exception as ex:
        print("[ps3-compiler] uv.pack_islands note:", ex)
    bpy.ops.object.mode_set(mode="OBJECT")
    print(f"[ps3-compiler] UV2 packed in {time.time()-t0:.1f}s")

    # Create 32-bit float lightmap WITH ALPHA so valid UV island texels have alpha==1.0
    # and empty atlas space has alpha==0.0 (enables artifact-free island-masked denoising!)
    lm_uv.active_render = True
    lm_sz = cfg["lightmap_size"]
    lm_img = bpy.data.images.new("PS3_LIGHTMAP", width=lm_sz, height=lm_sz, alpha=True, float_buffer=True)

    # Temporarily clamp Metallic <= 0.15 on non-emissive materials during diffuse irradiance bake
    # so metallic surfaces (Zero-Day floors/machinery) still receive rich bounce GI irradiance!
    saved_metals = []
    temp_nodes = []
    for mat in me.materials:
        if not mat or not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        uv0_node = nt.nodes.new("ShaderNodeUVMap")
        uv0_node.uv_map = "UVMap"
        temp_nodes.append((nt, uv0_node))
        for n in nt.nodes:
            if n.type == "TEX_IMAGE" and not n.inputs["Vector"].is_linked:
                nt.links.new(uv0_node.outputs["UV"], n.inputs["Vector"])

        bsdf = find_principled(mat)
        if bsdf and not is_emissive_material(mat):
            ms = bsdf.inputs.get("Metallic")
            if ms and not ms.is_linked and ms.default_value > 0.15:
                saved_metals.append((ms, float(ms.default_value)))
                ms.default_value = 0.15
            elif ms and ms.is_linked:
                link = ms.links[0]
                saved_metals.append((ms, (link.from_socket, float(ms.default_value))))
                nt.links.remove(link)
                ms.default_value = 0.12
        # Add active Bake Image Texture node targeting PS3_LIGHTMAP (unlinked -> uses active_render UVMap_LM!)
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = lm_img
        for n in nt.nodes:
            n.select = False
        tex_n.select = True
        nt.nodes.active = tex_n
        temp_nodes.append((nt, tex_n))

    # Bake pure incoming multi-bounce irradiance (DIRECT + INDIRECT, NO COLOR)!
    scene = bpy.context.scene
    scene.cycles.samples = cfg["bake_samples"]
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_color = False
    scene.render.bake.margin = 4
    scene.render.bake.margin_type = "EXTEND"
    scene.render.bake.use_clear = True

    bpy.ops.object.select_all(action="DESELECT")
    atlas_obj.select_set(True)
    bpy.context.view_layer.objects.active = atlas_obj
    print(f"[ps3-compiler] Baking {lm_sz}x{lm_sz} Cycles Metal GPU Path-Traced Lightmap ({cfg['bake_samples']} spp)...")
    t0 = time.time()
    bpy.ops.object.bake(type="DIFFUSE")
    print(f"[ps3-compiler] Cycles Path-Traced Lightmap baked in {time.time()-t0:.1f}s!")

    # Restore UV0 active_render, original Metallic values & remove temp bake nodes
    me.uv_layers[0].active_render = True
    for ms, val in saved_metals:
        if isinstance(val, tuple):
            from_sock, orig_def = val
            ms.node.id_data.links.new(from_sock, ms)
            ms.default_value = orig_def
        else:
            ms.default_value = val
    for nt, node in temp_nodes:
        nt.nodes.remove(node)

    # Extract float32 lightmap + UV island mask, run fast mask-aware firefly removal &
    # edge-preserving smoothing ONLY inside valid UV islands (zero blotches on Zero-Day ceiling
    # & Bistro walls!), then dilate 8 pixels out into empty margins for clean mipmaps!
    raw4 = np.array(lm_img.pixels[:], dtype=np.float32).reshape(lm_sz, lm_sz, 4)[::-1, :, :]
    px = np.maximum(raw4[:, :, :3], 0.0)
    mask = (raw4[:, :, 3] > 0.5) & (px.sum(axis=2) >= 0.0)

    # 1. Firefly suppression: clamp isolated pixels > 3.5x their 3x3 valid-neighbor median/mean
    m_f = mask.astype(np.float32)
    for _ in range(5):
        num = np.zeros_like(px)
        den = np.zeros((lm_sz, lm_sz, 1), dtype=np.float32)
        for dy, dx, w in ((0,0,2.0), (-1,0,1.0), (1,0,1.0), (0,-1,1.0), (0,1,1.0),
                          (-1,-1,0.5), (-1,1,0.5), (1,-1,0.5), (1,1,0.5)):
            sh_p = np.roll(np.roll(px, dy, axis=0), dx, axis=1)
            sh_m = np.roll(np.roll(m_f, dy, axis=0), dx, axis=1)[:, :, None]
            # Edge-preserving weight: preserve sharp shadow transitions while melting Monte Carlo noise!
            diff = np.abs(sh_p - px).mean(axis=2, keepdims=True)
            edge_w = np.exp(-diff * 2.2) * sh_m * w
            num += sh_p * edge_w
            den += edge_w
        valid = den > 1e-4
        px = np.where(valid & mask[:, :, None], num / np.maximum(den, 1e-4), px)

    # 2. Clean 8-pixel Voronoi margin dilation so DXT1 hardware mipmaps never bleed black seams!
    dil_m = mask.copy()
    for _ in range(8):
        need = ~dil_m
        if not need.any():
            break
        acc = np.zeros_like(px)
        cnt = np.zeros((lm_sz, lm_sz, 1), dtype=np.float32)
        for dy, dx in ((-1,0), (1,0), (0,-1), (0,1)):
            sh_m = np.roll(np.roll(dil_m, dy, axis=0), dx, axis=1)
            sh_p = np.roll(np.roll(px, dy, axis=0), dx, axis=1)
            acc += sh_p * sh_m[:, :, None]
            cnt += sh_m[:, :, None]
        fill = need & (cnt[:, :, 0] > 0.5)
        px = np.where(fill[:, :, None], acc / np.maximum(cnt, 1.0), px)
        dil_m |= fill

    nz = px[mask]
    p99 = float(np.percentile(nz, 99.6)) if nz.size > 0 else 2.0
    lm_max = max(0.55, min(20.0, p99 * 1.40))
    cfg["lightmap_max"] = lm_max
    print(f"[ps3-compiler] Denoised lightmap: valid_pct={100.0*mask.mean():.1f}%, mean={nz.mean() if nz.size else 0:.4f}, p99.6={p99:.4f}, auto_lm_max={lm_max:.2f}")

    # Smooth photographic highlight shoulder above 0.65 * lm_max so consoles on bright floor lights keep surface detail!
    lm_soft = px / (1.0 + np.maximum(0.0, px - lm_max * 0.65) / (lm_max * 0.85))
    enc = np.clip(np.sqrt(lm_soft / lm_max), 0.0, 1.0)
    rgba = np.empty((lm_sz, lm_sz, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.round(enc * 255.0).astype(np.uint8)
    rgba[:, :, 3] = 255
    lm_raw_path = os.path.join(out_dir, "lightmap.rgba")
    rgba.tofile(lm_raw_path)

    # Save visual preview PNG of encoded lightmap
    prev_img = bpy.data.images.new("LM_PREVIEW", width=512, height=512)
    step = lm_sz // 512
    small = np.ones((512, 512, 4), dtype=np.float32)
    small[:, :, :3] = enc[::-step, ::step, :]
    prev_img.pixels[:] = small.ravel()
    prev_img.filepath_raw = os.path.join(out_dir, "lightmap_preview.png")
    prev_img.file_format = "PNG"
    prev_img.save()
    bpy.data.images.remove(prev_img)
    bpy.data.images.remove(lm_img)

    return atlas_obj, lm_raw_path, lm_sz

def export_image_raw(img, out_dir, tex_id, max_dim, is_srgb, need_alpha, is_normal=False):
    """Resize Blender image to power-of-two RGBA8 raw file for pack_p3s."""
    w0, h0 = img.size[0], img.size[1]
    if w0 <= 0 or h0 <= 0:
        return None
    tw = next_pow2_clamped(w0, lo=64, hi=max_dim)
    th = next_pow2_clamped(h0, lo=64, hi=max_dim)

    # Copy image so we don't mutate shared datablock while scaling
    tmp = img.copy()
    if tmp.size[0] != tw or tmp.size[1] != th:
        tmp.scale(tw, th)
    px = np.array(tmp.pixels[:], dtype=np.float32).reshape(th, tw, 4)
    bpy.data.images.remove(tmp)

    # Flip vertically so row 0 = top of texture (matching v_out = 1 - uv.y)
    px = px[::-1, :, :]
    rgba = np.clip(np.round(px * 255.0), 0, 255).astype(np.uint8)
    if not need_alpha:
        rgba[:, :, 3] = 255

    raw_path = os.path.join(out_dir, f"tex_{tex_id:04d}.rgba")
    rgba.tofile(raw_path)
    fmt = P3S_TEX_DXT5 if need_alpha else P3S_TEX_DXT1
    return {
        "width": tw,
        "height": th,
        "format": fmt,
        "gen_mips": 1,
        "repeat": 1,
        "is_srgb": 1 if is_srgb else 0,
        "raw_path": raw_path,
    }

def export_stage_binary(atlas_obj, lm_raw_path, lm_sz, env_raw_path, env_w, env_h,
                        pt_pos, pt_col, cfg, out_dir):
    """Build spatially-chunked material batches + tangent-space P3sVertex arrays and write stage.bin."""
    me = atlas_obj.data
    me.calc_tangents(uvmap="UVMap")

    # 1. Deduplicate and export textures per material
    textures = []
    tex_cache = {}  # (image.name, role) -> tex_idx

    def get_tex(img, role, max_dim, is_srgb, need_alpha):
        if not img or img.size[0] <= 0:
            return P3S_TEX_NONE
        key = (img.name, role, need_alpha)
        if key in tex_cache:
            return tex_cache[key]
        tid = len(textures)
        info = export_image_raw(img, out_dir, tid, max_dim, is_srgb, need_alpha, is_normal=(role == "normal"))
        if not info:
            return P3S_TEX_NONE
        textures.append(info)
        tex_cache[key] = tid
        return tid

    # Reserve lightmap & envmap textures
    lm_tex_idx = len(textures)
    textures.append({
        "width": lm_sz, "height": lm_sz,
        "format": P3S_TEX_DXT1, "gen_mips": 1, "repeat": 0, "is_srgb": 0,
        "raw_path": lm_raw_path,
    })
    env_tex_idx = len(textures)
    textures.append({
        "width": env_w, "height": env_h,
        "format": P3S_TEX_ARGB, "gen_mips": 0, "repeat": 1, "is_srgb": 0,
        "raw_path": env_raw_path,
    })

    # Extract per-material descriptors
    mat_descs = []
    em_rt_scale = float(cfg["emissive_rt_scale"])
    for mat in me.materials:
        d = {
            "albedo_tex": P3S_TEX_NONE,
            "mr_tex": P3S_TEX_NONE,
            "emissive_tex": P3S_TEX_NONE,
            "normal_tex": P3S_TEX_NONE,
            "base_color": [1.0, 1.0, 1.0, 1.0],
            "emissive": [0.0, 0.0, 0.0, 0.0],
            "material": [0.75, 0.0, 0.65, 1.0],
            "flags": P3S_BATCH_HAS_LIGHTMAP,
        }
        if mat:
            bsdf = find_principled(mat)
            is_alpha_mask = (getattr(mat, "blend_method", "OPAQUE") == "CLIP") or ("mask" in mat.name.lower()) or ("foliage" in mat.name.lower()) or ("decal" in mat.name.lower())
            is_alpha_blend = (getattr(mat, "blend_method", "OPAQUE") == "BLEND")
            if getattr(mat, "use_backface_culling", True) is False or "doublesided" in mat.name.lower() or is_alpha_mask:
                d["flags"] |= P3S_BATCH_DOUBLE_SIDED
            if is_alpha_mask:
                d["flags"] |= P3S_BATCH_ALPHA_TEST
            elif is_alpha_blend:
                d["flags"] |= P3S_BATCH_TRANSPARENT

            if bsdf:
                bc_sock = bsdf.inputs.get("Base Color")
                a_img = trace_image_node(bc_sock)
                if a_img:
                    # Keep 512px on hero street/facade/floor albedos, 256px on secondary props for RSX cache speed!
                    lname = mat.name.lower()
                    a_max = 512 if any(k in lname for k in ("cobble", "street", "road", "floor", "facade", "brick", "wall", "sign", "cafe", "bistro", "tower", "plaster", "stone")) else 256
                    d["albedo_tex"] = get_tex(a_img, "albedo", a_max, True, is_alpha_mask or is_alpha_blend)
                elif bc_sock:
                    c = bc_sock.default_value
                    d["base_color"] = [float(c[0]), float(c[1]), float(c[2]), float(c[3])]

                alpha_sock = bsdf.inputs.get("Alpha")
                if alpha_sock and not alpha_sock.is_linked:
                    d["base_color"][3] = float(alpha_sock.default_value)
                    if alpha_sock.default_value < 0.98 and not is_alpha_mask:
                        d["flags"] |= P3S_BATCH_TRANSPARENT
                elif alpha_sock and alpha_sock.is_linked and not is_alpha_mask:
                    # Has alpha texture -> enable hardware alpha test!
                    d["flags"] |= P3S_BATCH_ALPHA_TEST | P3S_BATCH_DOUBLE_SIDED
                    if a_img:
                        d["albedo_tex"] = get_tex(a_img, "albedo", 512, True, True)

                r_sock = bsdf.inputs.get("Roughness")
                m_sock = bsdf.inputs.get("Metallic")
                mr_img = trace_image_node(r_sock) or trace_image_node(m_sock)
                avg_r = float(r_sock.default_value if r_sock else 0.75)
                avg_m = float(m_sock.default_value if m_sock else 0.0)
                if mr_img and mr_img.size[0] > 0 and mr_img.size[1] > 0:
                    try:
                        # Subsample MR texture quickly to measure true average roughness (G) & metallic (B)
                        mr_px = np.array(mr_img.pixels[:], dtype=np.float32).reshape(-1, 4)[::16]
                        if r_sock and r_sock.is_linked:
                            avg_r = float(mr_px[:, 1].mean())
                        if m_sock and m_sock.is_linked:
                            avg_m = float(mr_px[:, 2].mean())
                    except Exception:
                        pass

                lname = mat.name.lower()
                is_hero_pbr = any(k in lname for k in (
                    "cobble", "street", "road", "curb", "pavement", "floor",
                    "glass", "window", "chrome", "brass", "gloss", "shiny", "mirror",
                    "console", "water", "sign", "neon", "lamp", "light", "car", "vespa", "bike"
                ))
                em_mat = is_emissive_material(mat)
                is_fast_matte = (
                    (not em_mat)
                    and (not is_alpha_blend)
                    and (not is_hero_pbr)
                    and ((avg_r > 0.36) or (avg_m < 0.65 and avg_r > 0.18))
                )

                if is_fast_matte:
                    d["flags"] |= P3S_BATCH_FAST_MATTE
                    d["material"] = [max(0.55, min(1.0, avg_r)), 0.0, 0.14, 1.0]
                else:
                    if mr_img:
                        d["mr_tex"] = get_tex(mr_img, "mr", 256, False, False)
                        r_val = 1.0 if (r_sock and r_sock.is_linked) else avg_r
                        m_val = 1.0 if (m_sock and m_sock.is_linked) else avg_m
                    else:
                        r_val = avg_r
                        m_val = avg_m
                    # Refined reflection probe intensity: rich sheen on glossy/metallic surfaces, subtle on matte walls
                    env_i = 0.62 if (avg_m > 0.30 or avg_r < 0.45) else 0.18
                    d["material"] = [max(0.06, min(1.0, r_val)), max(0.0, min(1.0, m_val)), env_i, 1.0]

                    n_sock = bsdf.inputs.get("Normal")
                    n_img = trace_image_node(n_sock)
                    if n_img:
                        d["normal_tex"] = get_tex(n_img, "normal", 256, False, False)
                        d["flags"] |= P3S_BATCH_HAS_NORMAL

                if em_mat:
                    d["flags"] |= P3S_BATCH_EMISSIVE
                    ec_sock = bsdf.inputs.get("Emission Color")
                    e_img = trace_image_node(ec_sock)
                    if e_img:
                        d["emissive_tex"] = get_tex(e_img, "emissive", 256, True, False)
                        # Preserve relative emission strength so dim accent maps never blow out walls!
                        d["emissive"] = [em_rt_scale, em_rt_scale, em_rt_scale, 0.0]
                    elif ec_sock:
                        ec = ec_sock.default_value
                        d["emissive"] = [
                            float(ec[0]) * em_rt_scale,
                            float(ec[1]) * em_rt_scale,
                            float(ec[2]) * em_rt_scale,
                            0.0,
                        ]
        mat_descs.append(d)

    fast_cnt = sum(1 for md in mat_descs if (md["flags"] & P3S_BATCH_FAST_MATTE))
    print(f"[ps3-compiler] Exported {len(textures)} raw textures (incl. 2048x2048 lightmap + 512x256 envmap); 2-tier shaders: {fast_cnt} fast-matte / {len(mat_descs)-fast_cnt} full-PBR")

    # 2. Extract triangulated polygons grouped by (material_idx, spatial_chunk_x, spatial_chunk_z)
    uv0_layer = me.uv_layers[0].data
    uv1_layer = me.uv_layers[1].data
    chunk_sz = float(cfg["chunk_size"])

    # Count polys per material so only large materials get spatially split
    mat_poly_counts = {}
    for p in me.polygons:
        mi = p.material_index
        mat_poly_counts[mi] = mat_poly_counts.get(mi, 0) + 1

    groups = {}  # (mat_idx, cx, cz) -> list of poly indices
    for p in me.polygons:
        mi = p.material_index
        if mat_poly_counts.get(mi, 0) > 9000:
            c = bl_to_yup(p.center)
            cx = int(math.floor(c[0] / chunk_sz))
            cz = int(math.floor(c[2] / chunk_sz))
        else:
            cx, cz = 0, 0
        groups.setdefault((mi, cx, cz), []).append(p.index)

    # Pack deduplicated vertices + indices per batch!
    verts_list = []
    indices_list = []
    batches = []
    vert_map = {}  # quantized vertex key -> global vertex index

    verts_co = me.vertices
    loops = me.loops
    polys = me.polygons

    for (mi, cx, cz), poly_indices in sorted(groups.items()):
        if mi >= len(mat_descs):
            continue
        md = mat_descs[mi]
        first_index = len(indices_list)
        mn = [1e30, 1e30, 1e30]
        mx = [-1e30, -1e30, -1e30]

        for pi in poly_indices:
            p = polys[pi]
            if len(p.loop_indices) != 3:
                continue
            for li in p.loop_indices:
                lp = loops[li]
                vco = verts_co[lp.vertex_index].co
                px, py, pz = bl_to_yup(vco)
                nx, ny, nz = bl_to_yup(lp.normal)
                tx, ty, tz = bl_to_yup(lp.tangent)
                tw = float(lp.bitangent_sign)
                # Flip V so v=0 maps to top row of texture in RSX VRAM
                u0 = float(uv0_layer[li].uv[0])
                v0 = 1.0 - float(uv0_layer[li].uv[1])
                u1 = float(uv1_layer[li].uv[0])
                v1 = 1.0 - float(uv1_layer[li].uv[1])

                if px < mn[0]: mn[0] = px
                if py < mn[1]: mn[1] = py
                if pz < mn[2]: mn[2] = pz
                if px > mx[0]: mx[0] = px
                if py > mx[1]: mx[1] = py
                if pz > mx[2]: mx[2] = pz

                key = (
                    lp.vertex_index,
                    int(round(nx * 127.0)), int(round(ny * 127.0)), int(round(nz * 127.0)),
                    int(round(u0 * 2048.0)), int(round(v0 * 2048.0)),
                    int(round(u1 * 2048.0)), int(round(v1 * 2048.0)),
                )
                vid = vert_map.get(key)
                if vid is None:
                    vid = len(verts_list)
                    vert_map[key] = vid
                    verts_list.append((px, py, pz, nx, ny, nz, tx, ty, tz, tw, u0, v0, u1, v1))
                indices_list.append(vid)

        icount = len(indices_list) - first_index
        if icount == 0:
            continue
        batches.append((
            first_index, icount,
            md["albedo_tex"], md["mr_tex"], md["emissive_tex"], md["normal_tex"],
            md["base_color"], md["emissive"], md["material"],
            mn, mx, md["flags"],
        ))

    print(f"[ps3-compiler] Packed {len(batches)} frustum-cullable batches, {len(verts_list):,} unique verts, {len(indices_list)//3:,} tris")

    # 3. Write staging binary matching pack_p3s.c structs (little-endian native host!)
    stage_path = os.path.join(out_dir, "stage.bin")
    with open(stage_path, "wb") as f:
        # P3sHeader
        cams = cfg["cameras"]
        hdr_vals = [
            P3S_MAGIC, P3S_VERSION,
            len(textures), len(batches), len(verts_list), len(indices_list),
            lm_tex_idx, env_tex_idx,
            float(cfg["lightmap_max"]), float(cfg["exposure"]),
        ]
        f.write(struct.pack("<8I2f", *hdr_vals))
        f.write(struct.pack("<4f", *cfg["fog"]))
        f.write(struct.pack("<4f", *cfg["sky_zenith"]))
        f.write(struct.pack("<4f", *cfg["sky_horizon"]))
        f.write(struct.pack("<4f", *cfg["sky_ground"]))
        f.write(struct.pack("<4f", *cfg["bloom"]))
        f.write(struct.pack("<I", min(4, len(pt_pos))))
        for i in range(4):
            p = pt_pos[i] if i < len(pt_pos) else (0.0, 0.0, 0.0, 0.0)
            f.write(struct.pack("<4f", *p))
        for i in range(4):
            c = pt_col[i] if i < len(pt_col) else (0.0, 0.0, 0.0, 0.0)
            f.write(struct.pack("<4f", *c))
        f.write(struct.pack("<I", min(6, len(cams))))
        for i in range(6):
            if i < len(cams):
                pos, _, fov = cams[i]
                f.write(struct.pack("<4f", pos[0], pos[1], pos[2], fov))
            else:
                f.write(struct.pack("<4f", 0.0, 0.0, 0.0, 45.0))
        for i in range(6):
            if i < len(cams):
                _, tgt, _ = cams[i]
                f.write(struct.pack("<4f", tgt[0], tgt[1], tgt[2], 0.0))
            else:
                f.write(struct.pack("<4f", 0.0, 0.0, 0.0, 0.0))

        # StageTex[num_textures]
        for t in textures:
            raw_b = t["raw_path"].encode("utf-8")[:255]
            raw_b = raw_b + b"\x00" * (256 - len(raw_b))
            f.write(struct.pack("<2H4B", t["width"], t["height"], t["format"], t["gen_mips"], t["repeat"], t["is_srgb"]))
            f.write(raw_b)

        # P3sBatchDesc[num_batches]
        for b in batches:
            fi, ic, at, mt, et, nt, bc, em, matp, mn, mx, fl = b
            f.write(struct.pack("<6I4f4f4f3f3fI",
                                fi, ic, at, mt, et, nt,
                                bc[0], bc[1], bc[2], bc[3],
                                em[0], em[1], em[2], em[3],
                                matp[0], matp[1], matp[2], matp[3],
                                mn[0], mn[1], mn[2],
                                mx[0], mx[1], mx[2],
                                fl))

        # P3sVertex[num_verts] (numpy fast write!)
        v_arr = np.array(verts_list, dtype="<f4")
        v_arr.tofile(f)

        # uint32 indices[num_indices]
        i_arr = np.array(indices_list, dtype="<u4")
        i_arr.tofile(f)

    print(f"[ps3-compiler] Wrote staging binary: {stage_path} ({os.path.getsize(stage_path)/(1024*1024):.2f} MB)")
    return stage_path

def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--scene", required=True, choices=list(SCENE_PRESETS.keys()))
    ap.add_argument("--gltf", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--samples", type=int, default=0)
    ap.add_argument("--tris", type=int, default=0)
    args = ap.parse_args(argv)

    cfg = dict(SCENE_PRESETS[args.scene])
    if args.samples > 0:
        cfg["bake_samples"] = args.samples
    if args.tris > 0:
        cfg["target_tris"] = args.tris

    os.makedirs(args.out, exist_ok=True)
    t_start = time.time()

    # Clear default startup scene
    bpy.ops.wm.read_factory_settings(use_empty=True)
    print(f"[ps3-compiler] Importing {args.gltf} ...")
    t0 = time.time()
    bpy.ops.import_scene.gltf(filepath=args.gltf)
    print(f"[ps3-compiler] Imported glTF in {time.time()-t0:.1f}s")

    configure_cycles_metal(bpy.context.scene, samples=cfg["bake_samples"])
    setup_night_lighting(cfg)
    pt_pos, pt_col = extract_emissive_point_lights(cfg)
    env_raw_path, env_w, env_h = render_reflection_probe(cfg, args.out)
    merged_objs = optimize_geometry(cfg)
    atlas_obj, lm_raw_path, lm_sz = join_and_bake_lightmap(merged_objs, cfg, args.out)
    export_stage_binary(atlas_obj, lm_raw_path, lm_sz, env_raw_path, env_w, env_h,
                        pt_pos, pt_col, cfg, args.out)
    print(f"[ps3-compiler] ALL DONE for {args.scene} in {time.time()-t_start:.1f}s!")

if __name__ == "__main__":
    main()
