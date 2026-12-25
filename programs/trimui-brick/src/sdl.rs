//! GPU presentation on the Brick: one fullscreen SDL2 window with a GLES 2.0
//! context (SDL's `mali` driver sets up PowerVR's EGL on the panel), GLES 2
//! rendering through pocket-gles2, and a flush that swaps the window. Pacing
//! stays with the program's tick schedule, so the descriptor reports a timer.
use pocket_drivers::*;
use pocket_gles::{ContextAccess, TargetConfig, Viewport};
use std::{
    cell::RefCell,
    ffi::{c_char, c_int, c_void, CStr},
    io, ptr,
    rc::Rc,
};

#[allow(non_camel_case_types)]
mod ffi {
    use super::*;
    pub enum SDL_Window {}
    pub type SDL_GLContext = *mut c_void;
    pub const SDL_INIT_VIDEO: u32 = 0x20;
    pub const SDL_WINDOW_FULLSCREEN: u32 = 0x1;
    pub const SDL_WINDOW_OPENGL: u32 = 0x2;
    pub const SDL_WINDOWPOS_UNDEFINED: c_int = 0x1FFF0000;
    pub const SDL_GL_CONTEXT_MAJOR_VERSION: c_int = 17;
    pub const SDL_GL_CONTEXT_MINOR_VERSION: c_int = 18;
    pub const SDL_GL_CONTEXT_PROFILE_MASK: c_int = 21;
    pub const SDL_GL_CONTEXT_PROFILE_ES: c_int = 0x4;
    // Linked by build.rs.
    unsafe extern "C" {
        pub fn SDL_Init(flags: u32) -> c_int;
        pub fn SDL_Quit();
        pub fn SDL_GetError() -> *const c_char;
        pub fn SDL_GL_SetAttribute(attribute: c_int, value: c_int) -> c_int;
        pub fn SDL_CreateWindow(
            title: *const c_char,
            x: c_int,
            y: c_int,
            w: c_int,
            h: c_int,
            flags: u32,
        ) -> *mut SDL_Window;
        pub fn SDL_DestroyWindow(window: *mut SDL_Window);
        pub fn SDL_GL_CreateContext(window: *mut SDL_Window) -> SDL_GLContext;
        pub fn SDL_GL_DeleteContext(context: SDL_GLContext);
        pub fn SDL_GL_MakeCurrent(window: *mut SDL_Window, context: SDL_GLContext) -> c_int;
        pub fn SDL_GL_GetCurrentContext() -> SDL_GLContext;
        pub fn SDL_GL_SetSwapInterval(interval: c_int) -> c_int;
        pub fn SDL_GL_SwapWindow(window: *mut SDL_Window);
    }
}
use ffi::*;

fn sdl_error(what: &str) -> io::Error {
    let text = unsafe { CStr::from_ptr(SDL_GetError()) };
    io::Error::other(format!("{what}: {}", text.to_string_lossy()))
}

/// The window and its context; dropping it shuts SDL down.
struct Sdl {
    window: *mut SDL_Window,
    context: SDL_GLContext,
}
impl Drop for Sdl {
    fn drop(&mut self) {
        unsafe {
            if !self.context.is_null() {
                SDL_GL_DeleteContext(self.context);
            }
            if !self.window.is_null() {
                SDL_DestroyWindow(self.window);
            }
            SDL_Quit();
        }
    }
}

/// The renderer's view of SDL: the one window and its GL context.
pub struct Context {
    window: *mut SDL_Window,
    context: SDL_GLContext,
}
impl Context {
    fn make_current(&self) -> Result<(), RenderError> {
        if unsafe { SDL_GL_GetCurrentContext() } == self.context
            || unsafe { SDL_GL_MakeCurrent(self.window, self.context) } == 0
        {
            Ok(())
        } else {
            Err(RenderError::Failed)
        }
    }
}
// The renderer calls these on the program's one thread; the handles outlive it.
unsafe impl ContextAccess for Context {
    type NativeTarget = ();
    fn ensure_current(&mut self) -> Result<(), RenderError> {
        self.make_current()
    }
    fn bind_target(&mut self, _: &()) -> Result<(), RenderError> {
        self.make_current()
    }
}

type Driver = pocket_gles2::Renderer<Context>;

/// Every holder declares `driver` before `sdl`: fields drop in order, so the
/// GLES objects go while the GL context still exists.
pub struct Renderer {
    driver: Rc<RefCell<Driver>>,
    _sdl: Rc<Sdl>,
}
impl pocket_drivers::Renderer for Renderer {
    type Submission = pocket_gles::Submission;
    fn descriptor(&self) -> RendererDescriptor {
        pocket_drivers::Renderer::descriptor(&*self.driver.borrow())
    }
    fn render(&mut self, frame: &mut FrameInput<'_>) -> Result<Self::Submission, RenderError> {
        self.driver.borrow_mut().render(frame)
    }
    fn wait(&mut self, token: &Self::Submission) -> Result<(), RenderError> {
        self.driver.borrow_mut().wait(token)
    }
    fn retire(&mut self, token: Self::Submission) {
        self.driver.borrow_mut().retire(token);
    }
}

pub struct Display {
    driver: Rc<RefCell<Driver>>,
    sdl: Rc<Sdl>,
    size: [u32; 2],
    target: u64,
    sequence: u64,
}

/// The panel as the runtime sees it: GPU-owned RGBA, double buffered.
pub fn descriptor(size: [u32; 2]) -> DisplayDescriptor {
    let mut d = DisplayDescriptor::new(
        DisplayRole::Primary,
        size[0],
        size[1],
        PixelFormat::Rgba8888,
        size[0] as usize * 4,
        TargetOwnership::DeviceOwned,
    );
    d.double_buffered = true;
    d.vsync = VsyncSource::Timer;
    d
}

impl DisplayOutput for Display {
    type Token = u64;
    fn descriptor(&self) -> DisplayDescriptor {
        descriptor(self.size)
    }
    fn acquire(&mut self, region: Rect) -> Result<Target<'_>, DisplayError> {
        if region != Rect::new(0, 0, self.size[0], self.size[1]) {
            return Err(DisplayError::InvalidTarget);
        }
        self.driver
            .borrow()
            .target(self.target)
            .map(Target::DeviceOwned)
            .map_err(|_| DisplayError::Failed)
    }
    fn flush(&mut self, _: &[Rect]) -> Result<u64, DisplayError> {
        unsafe { SDL_GL_SwapWindow(self.sdl.window) };
        self.sequence += 1;
        Ok(self.sequence)
    }
    fn wait(&mut self, token: u64) -> Result<(), DisplayError> {
        if token == self.sequence {
            Ok(())
        } else {
            Err(DisplayError::InvalidTarget)
        }
    }
    fn vsync(&mut self) -> VsyncSource {
        VsyncSource::Timer
    }
}

/// A fullscreen GLES 2.0 window the size of the panel and a GLES 2 renderer
/// drawing into it. `vsync` asks SDL for swap interval 1; otherwise 0.
pub fn open(size: [u32; 2], vsync: bool) -> io::Result<(Renderer, Display)> {
    if unsafe { SDL_Init(SDL_INIT_VIDEO) } != 0 {
        let error = sdl_error("SDL_Init");
        unsafe { SDL_Quit() };
        return Err(error);
    }
    // From here on, dropping `sdl` (on any early return) shuts SDL down.
    let mut sdl = Sdl {
        window: ptr::null_mut(),
        context: ptr::null_mut(),
    };
    unsafe {
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 2);
        SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
        sdl.window = SDL_CreateWindow(
            c"PocketJS".as_ptr(),
            SDL_WINDOWPOS_UNDEFINED,
            SDL_WINDOWPOS_UNDEFINED,
            size[0] as c_int,
            size[1] as c_int,
            SDL_WINDOW_FULLSCREEN | SDL_WINDOW_OPENGL,
        );
    }
    if sdl.window.is_null() {
        return Err(sdl_error("SDL_CreateWindow"));
    }
    sdl.context = unsafe { SDL_GL_CreateContext(sdl.window) };
    if sdl.context.is_null() {
        return Err(sdl_error("SDL_GL_CreateContext"));
    }
    let interval = vsync as c_int;
    // ponytail: a refused interval is reported, not fatal; the tick schedule paces anyway.
    let refused = if unsafe { SDL_GL_SetSwapInterval(interval) } != 0 {
        format!(", refused: {}", sdl_error("SDL_GL_SetSwapInterval"))
    } else {
        String::new()
    };
    let mut driver = Driver::new(Context {
        window: sdl.window,
        context: sdl.context,
    })
    .map_err(|e| io::Error::other(format!("GLES renderer: {e:?}")))?;
    let viewport = Viewport::new(0, 0, size[0], size[1]);
    let config = TargetConfig::new((), size, viewport, PixelFormat::Rgba8888);
    let target = driver
        .register_target(config)
        .map_err(|e| io::Error::other(format!("GLES target: {e:?}")))?;
    eprintln!(
        "display: SDL2 GLES2 (swap interval {interval}{refused}), panel {}x{}",
        size[0], size[1]
    );
    let driver = Rc::new(RefCell::new(driver));
    let sdl = Rc::new(sdl);
    Ok((
        Renderer {
            driver: driver.clone(),
            _sdl: sdl.clone(),
        },
        Display {
            driver,
            sdl,
            size,
            target,
            sequence: 0,
        },
    ))
}
