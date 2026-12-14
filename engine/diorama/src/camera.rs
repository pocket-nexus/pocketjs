//! A baked camera: the row-major view-projection the bake exported
//! (tools/diorama/blender `export_camera`), for actors placed in 3D, such as
//! a ball with a height above a court. Screen coordinates are px with y
//! down; `w` is the clip-space w, the depth scale of a perspective camera.

/// A view-projection and the viewport it maps clip space onto.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Camera {
    pub matrix: [f32; 16],
    pub width: f32,
    pub height: f32,
}

/// A projected point: screen px and the clip-space w.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Projected {
    pub x: f32,
    pub y: f32,
    pub w: f32,
}

impl Camera {
    /// Project the world point (x, y, z); None behind the camera.
    pub fn project(&self, x: f32, y: f32, z: f32) -> Option<Projected> {
        let m = &self.matrix;
        let cx = m[0] * x + m[1] * y + m[2] * z + m[3];
        let cy = m[4] * x + m[5] * y + m[6] * z + m[7];
        let cw = m[12] * x + m[13] * y + m[14] * z + m[15];
        if !(cw > 1.0e-6) {
            return None;
        }
        let (nx, ny) = (cx / cw, cy / cw);
        Some(Projected { x: (nx + 1.0) * 0.5 * self.width, y: (1.0 - ny) * 0.5 * self.height, w: cw })
    }

    /// Screen scale of an object at (x, y, z) relative to one at w = 1.
    pub fn scale_at(&self, x: f32, y: f32, z: f32) -> Option<f32> {
        self.project(x, y, z).map(|p| 1.0 / p.w)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_orthographic_top_down_camera_maps_the_board_to_pixels() {
        // x ∈ [0, 466] → clip [-1, 1]; y down on screen is -y in clip.
        let s = 2.0 / 466.0;
        let camera = Camera { matrix: [s, 0.0, 0.0, -1.0, 0.0, -s, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0], width: 466.0, height: 466.0 };
        let p = camera.project(100.0, 50.0, 0.0).unwrap();
        assert!((p.x - 100.0).abs() < 1.0e-3 && (p.y - 50.0).abs() < 1.0e-3);
        assert_eq!(camera.scale_at(0.0, 0.0, 10.0), Some(1.0));
    }

    #[test]
    fn a_perspective_camera_shrinks_distant_points_and_rejects_points_behind() {
        // w = z: a point twice as far is half as large.
        let camera = Camera { matrix: [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0], width: 200.0, height: 200.0 };
        assert_eq!(camera.scale_at(0.0, 0.0, 2.0), Some(0.5));
        assert_eq!(camera.project(0.0, 0.0, -1.0), None);
        let p = camera.project(1.0, 1.0, 2.0).unwrap();
        assert_eq!((p.x, p.y), (150.0, 50.0));
    }
}
