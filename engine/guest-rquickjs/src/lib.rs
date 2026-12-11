//! A QuickJS realm whose UI calls dispatch through the runtime's generated contract.
#![cfg_attr(not(feature = "std"), no_std)]
extern crate alloc;
#[cfg(all(test, not(feature = "std")))]
extern crate std;

use alloc::{
    borrow::ToOwned,
    format,
    string::{String, ToString},
    vec,
    vec::Vec,
};
use pocket_drivers::{
    abi::{
        POCKET_TEXT_COMMIT, POCKET_TEXT_COMPOSITION, POCKET_TEXT_COMPOSITION_END,
        POCKET_TEXT_KEY_DOWN, POCKET_TEXT_KEY_UP,
    },
    TextEvent,
};
use pocket_runtime::generated_ops::{
    ArgKind, OpDescriptor, ResultKind, BINDING_GENERATION, IDF_OPS, OP_DESCRIPTORS,
};
use pocket_runtime::{
    Guest, GuestEnvironment, GuestFrame, OpArg, OpContext, OpResult, RuntimeError,
};
use rquickjs::{
    function::Rest, Array, ArrayBuffer, Coerced, Context, Ctx, Exception, FromJs, Function, IntoJs,
    Object, Runtime, Value,
};

/// The canonical profile has required numeric arguments, JS integer coercion,
/// nonnegative duration clamping, lossy UTF-8, and borrowed ArrayBuffer/views.
/// IDF has its own numeric and buffer coercion contract.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum BindingProfile {
    #[default]
    Canonical,
    Idf,
}

pub struct RquickjsGuest {
    context: Option<Context>,
    runtime: Option<Runtime>,
    profile: BindingProfile,
    last_error: Option<String>,
    /// the environment's heap limit (0: none)
    heap_limit: usize,
    /// the collection threshold this guest set last (keep_collection_below_limit)
    threshold_set: usize,
}

/// The collection threshold QuickJS keeps for `context`'s runtime.
fn gc_threshold(context: &Context) -> usize {
    context.with(|ctx| {
        // SAFETY: `with` holds the runtime's lock, and the runtime outlives its context
        unsafe {
            rquickjs::qjs::JS_GetGCThreshold(rquickjs::qjs::JS_GetRuntime(ctx.as_raw().as_ptr()))
                as usize
        }
    })
}

/// QuickJS collects cycles once the heap passes a threshold, which it sets to
/// 1.5 times the heap a collection leaves and checks only when it creates an
/// object; an allocation past the memory limit fails without collecting
/// first. With the live heap above two thirds of the limit, 1.5 times it lies
/// past the limit, and garbage a collection would free runs the guest out of
/// memory; strings and buffers allocated between two objects pass the
/// threshold unchecked. This keeps the threshold at most halfway from the
/// heap the last collection left (QuickJS's threshold over 1.5) to the limit,
/// which lowers it once the live heap is above half the limit.
///
/// `limit` is the runtime's memory limit (0: none, and nothing changes) and
/// `set` the threshold the previous call answered; the call answers the
/// threshold it leaves, to pass back next time. It reads one field and writes
/// it when QuickJS has collected since. A realm calls it after every turn,
/// outside [`Context::with`], whether the turn returned or threw.
/// pocket-mod's realm calls it too.
pub fn keep_collection_below_limit(
    runtime: &Runtime,
    context: &Context,
    limit: usize,
    set: usize,
) -> usize {
    if limit == 0 {
        return set;
    }
    let threshold = gc_threshold(context);
    if threshold == set {
        return set;
    }
    // QuickJS's own: 1.5 times the heap its last collection left
    let live = threshold / 3 * 2;
    let halfway = live + limit.saturating_sub(live) / 2;
    if threshold <= halfway {
        return set;
    }
    runtime.set_gc_threshold(halfway);
    halfway
}

impl Default for RquickjsGuest {
    fn default() -> Self {
        Self::new(BindingProfile::Canonical)
    }
}
impl RquickjsGuest {
    pub fn new(profile: BindingProfile) -> Self {
        Self {
            context: None,
            runtime: None,
            profile,
            last_error: None,
            heap_limit: 0,
            threshold_set: 0,
        }
    }
    pub fn last_error(&self) -> Option<&str> {
        self.last_error.as_deref()
    }
    pub fn with<R>(&self, f: impl for<'js> FnOnce(Ctx<'js>) -> R) -> Option<R> {
        self.context.as_ref().map(|ctx| ctx.with(f))
    }
    /// After a turn, whether it returned or threw: [`keep_collection_below_limit`].
    fn keep_below_limit(&mut self) {
        if let (Some(runtime), Some(context)) = (&self.runtime, &self.context) {
            self.threshold_set =
                keep_collection_below_limit(runtime, context, self.heap_limit, self.threshold_set);
        }
    }
    fn remember<T, E: core::fmt::Display>(
        &mut self,
        result: Result<T, E>,
    ) -> Result<T, RuntimeError> {
        result.map_err(|error| {
            self.last_error = Some(error.to_string());
            RuntimeError::Guest
        })
    }
}
impl Guest for RquickjsGuest {
    fn initialize(
        &mut self,
        ops: OpContext,
        environment: &GuestEnvironment<'_>,
    ) -> Result<(), RuntimeError> {
        if environment.host_abi != BINDING_GENERATION {
            self.last_error = Some(format!(
                "Unsupported UI binding generation; expected {BINDING_GENERATION}"
            ));
            return Err(RuntimeError::Guest);
        }
        self.shutdown();
        self.last_error = None;
        let runtime = self.remember(Runtime::new())?;
        if environment.heap_limit != 0 {
            runtime.set_memory_limit(environment.heap_limit);
        }
        self.heap_limit = environment.heap_limit;
        self.threshold_set = 0;
        let context = self.remember(Context::full(&runtime))?;
        let result = context.with(|ctx| mount_ui(&ctx, ops, environment, self.profile));
        self.remember(result)?;
        self.context = Some(context);
        self.runtime = Some(runtime);
        Ok(())
    }
    fn evaluate(&mut self, code: &[u8]) -> Result<(), RuntimeError> {
        let context = self.context.as_ref().ok_or(RuntimeError::Guest)?;
        // Package JS includes one terminal NUL for C consumers. The rquickjs
        // evaluator appends its own terminator and expects a source-only span.
        let code = code.strip_suffix(&[0]).unwrap_or(code);
        let result = context.with(|ctx| {
            ctx.eval::<(), _>(code)
                .map_err(|error| engine_error(&ctx, error))
        });
        let turn = self.remember(result).and_then(|()| self.collect());
        // a turn that threw (out of memory among them) left QuickJS's threshold too
        self.keep_below_limit();
        turn
    }
    fn frame(&mut self, frame: &GuestFrame<'_>) -> Result<(), RuntimeError> {
        let context = self.context.as_ref().ok_or(RuntimeError::Guest)?;
        let result =
            context.with(|ctx| call_frame(&ctx, frame).map_err(|error| engine_error(&ctx, error)));
        let turn = self.remember(result).and_then(|()| self.collect());
        self.keep_below_limit();
        turn
    }
    fn collect(&mut self) -> Result<(), RuntimeError> {
        if let Some(runtime) = &self.runtime {
            while runtime.is_job_pending() {
                if let Err(error) = runtime.execute_pending_job() {
                    self.last_error = Some(error.to_string());
                    return Err(RuntimeError::Guest);
                }
            }
        }
        Ok(())
    }
    fn shutdown(&mut self) {
        self.context = None;
        self.runtime = None;
    }
}

/// Encode the canonical frame facts into a host-owned QuickJS realm.
/// The owner drains its job queue before returning from the guest turn.
pub fn call_frame(ctx: &Ctx<'_>, frame: &GuestFrame<'_>) -> rquickjs::Result<()> {
    let value: Value = ctx.globals().get("frame")?;
    if value.is_undefined() {
        return Ok(());
    }
    let function = Function::from_js(ctx, value)?;
    let touches = Array::new(ctx.clone())?;
    let hits = Array::new(ctx.clone())?;
    let surfaces = Array::new(ctx.clone())?;
    for (i, value) in frame.touches.iter().enumerate() {
        touches.set(i, *value)?;
    }
    for (i, value) in frame.hits.iter().enumerate() {
        hits.set(i, *value)?;
    }
    for (i, value) in frame.touch_surfaces.iter().enumerate() {
        surfaces.set(i, *value)?;
    }
    let deltas = Array::new(ctx.clone())?;
    for (i, delta) in frame.axis_deltas.iter().enumerate() {
        let entry = Object::new(ctx.clone())?;
        entry.set("axis", delta.id)?;
        entry.set("delta", delta.delta)?;
        deltas.set(i, entry)?;
    }
    let motion = motion_value(ctx, frame.motion)?;
    // The frame's text events, the ninth argument, as the QuickJS C guest
    // shapes them: {kind, text, selectionStart, selectionEnd, repeat}.
    let text = Array::new(ctx.clone())?;
    let mut count = 0;
    for event in frame.text.iter() {
        let (kind, payload, start, end, repeat) = match event {
            TextEvent::Key {
                key,
                pressed,
                repeat,
            } => (
                if *pressed {
                    POCKET_TEXT_KEY_DOWN
                } else {
                    POCKET_TEXT_KEY_UP
                },
                key.as_str(),
                0,
                0,
                *repeat,
            ),
            TextEvent::Commit(payload) => (POCKET_TEXT_COMMIT, payload.as_str(), 0, 0, false),
            TextEvent::Composition {
                text,
                selection_start,
                selection_end,
            } => (
                POCKET_TEXT_COMPOSITION,
                text.as_str(),
                *selection_start,
                *selection_end,
                false,
            ),
            TextEvent::CompositionEnd => (POCKET_TEXT_COMPOSITION_END, "", 0, 0, false),
            _ => continue,
        };
        let entry = Object::new(ctx.clone())?;
        entry.set("kind", kind)?;
        entry.set("text", payload)?;
        entry.set("selectionStart", start)?;
        entry.set("selectionEnd", end)?;
        entry.set("repeat", repeat)?;
        text.set(count, entry)?;
        count += 1;
    }
    // The frame's pointer with its scroll, the tenth argument, as the
    // QuickJS C guest shapes it: {surface, x, y, buttons, scrollX, scrollY},
    // or null without a pointer.
    let pointer = match frame.pointer {
        Some(pointer) => {
            let entry = Object::new(ctx.clone())?;
            entry.set("surface", pointer.surface)?;
            entry.set("x", pointer.x as f64)?;
            entry.set("y", pointer.y as f64)?;
            entry.set("buttons", pointer.buttons)?;
            entry.set("scrollX", frame.scroll[0] as f64)?;
            entry.set("scrollY", frame.scroll[1] as f64)?;
            entry.into_value()
        }
        None => Value::new_null(ctx.clone()),
    };
    // The exact position of each touches word, the eleventh argument:
    // x then y per word, as the QuickJS C guest passes it.
    let positions = Array::new(ctx.clone())?;
    for (i, value) in frame.touch_positions.iter().enumerate() {
        positions.set(i, *value as f64)?;
    }
    function.call::<_, ()>((Rest(vec![
        frame.buttons.into_js(ctx)?,
        frame.analog.into_js(ctx)?,
        touches.into_value(),
        hits.into_value(),
        surfaces.into_value(),
        frame.right_analog.into_js(ctx)?,
        deltas.into_value(),
        motion,
        text.into_value(),
        pointer,
        positions.into_value(),
    ]),))
}

/// The text of a guest failure: a thrown Error's message and stack (the
/// frame function, a job), or the thrown value coerced to a string.
fn engine_error(ctx: &Ctx<'_>, error: rquickjs::Error) -> String {
    if matches!(error, rquickjs::Error::Exception) {
        let value = ctx.catch();
        if let Some(exception) = value.as_exception() {
            let message = exception.message().unwrap_or_default();
            return match exception.stack() {
                Some(stack) if !stack.is_empty() => format!("{message}\n{stack}"),
                _ => message,
            };
        }
        return Coerced::<String>::from_js(ctx, value)
            .map(|value| value.0)
            .unwrap_or_else(|_| error.to_string());
    }
    error.to_string()
}
fn permitted(profile: BindingProfile, op: u16) -> bool {
    match profile {
        BindingProfile::Canonical => true,
        BindingProfile::Idf => IDF_OPS.contains(&op),
    }
}
/// Mount the generated UI contract into a host-owned realm. The host owns its
/// job loop and keeps the OpContext alive for every callback in this realm.
pub fn mount_ui<'js>(
    ctx: &Ctx<'js>,
    ops: OpContext,
    environment: &GuestEnvironment<'_>,
    profile: BindingProfile,
) -> rquickjs::Result<()> {
    if environment.host_abi != BINDING_GENERATION {
        return Err(Exception::throw_type(
            ctx,
            &format!("Unsupported UI binding generation; expected {BINDING_GENERATION}"),
        ));
    }
    let globals = ctx.globals();
    if globals.contains_key("ui")? {
        return Err(Exception::throw_type(ctx, "ui is already mounted"));
    }
    if !globals.contains_key("console")? {
        let console = Object::new(ctx.clone())?;
        for level in ["log", "info", "warn", "error", "debug"] {
            #[cfg(not(feature = "std"))]
            let log_level = match level {
                "warn" => log::Level::Warn,
                "error" => log::Level::Error,
                "debug" => log::Level::Debug,
                _ => log::Level::Info,
            };
            console.set(
                level,
                Function::new(
                    ctx.clone(),
                    move |ctx: Ctx<'js>, Rest(values): Rest<Value<'js>>| -> rquickjs::Result<()> {
                        let mut line = String::new();
                        for value in values {
                            if !line.is_empty() {
                                line.push(' ');
                            }
                            line.push_str(&string_value(
                                &ctx,
                                value,
                                BindingProfile::Canonical,
                                false,
                            )?);
                        }
                        #[cfg(feature = "std")]
                        eprintln!("{line}");
                        #[cfg(not(feature = "std"))]
                        log::log!(log_level, "{line}");
                        Ok(())
                    },
                )?,
            )?;
        }
        globals.set("console", console)?;
    }
    let ui = Object::new(ctx.clone())?;
    for descriptor in OP_DESCRIPTORS {
        if !permitted(profile, descriptor.id) || !ops.supports_op(descriptor.id) {
            continue;
        }
        let dispatcher = ops.clone();
        let function = Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, Rest(values): Rest<Value<'js>>| {
                invoke(&ctx, &dispatcher, descriptor, values, profile)
            },
        )?;
        function.set_name(descriptor.name)?;
        function.set_length(descriptor.args.len())?;
        ui.set(descriptor.name, function)?;
    }
    ui.set("__host", environment.host)?;
    ui.set("__hostAbi", environment.host_abi)?;
    ui.set("__tickHz", environment.tick_hz)?;
    let viewport = Object::new(ctx.clone())?;
    viewport.set("w", environment.viewport[0])?;
    viewport.set("h", environment.viewport[1])?;
    ui.set("__viewport", viewport)?;
    if let Some(assets) = environment.assets {
        let textures = Object::new_proto(ctx.clone(), None)?;
        for item in &assets.textures {
            textures.set(item.name.as_str(), item.handle)?;
        }
        let sprites = Object::new_proto(ctx.clone(), None)?;
        for item in &assets.sprites {
            let sprite = Object::new(ctx.clone())?;
            sprite.set("handle", item.handle)?;
            sprite.set("frames", item.frames)?;
            sprite.set("cols", item.columns)?;
            sprite.set("step", item.step)?;
            sprites.set(item.name.as_str(), sprite)?;
        }
        ui.set("__textures", textures)?;
        ui.set("__sprites", sprites)?;
    }
    if let Some(viewport) = environment.auxiliary_viewport {
        let auxiliary = Object::new(ctx.clone())?;
        auxiliary.set("root", environment.auxiliary_root)?;
        auxiliary.set("w", viewport[0])?;
        auxiliary.set("h", viewport[1])?;
        ui.set("__auxiliarySurface", auxiliary)?;
    }
    // Own this copy because an rquickjs ArrayBuffer can outlive a mount call.
    // The runtime retains its independent package source for native lookups.
    if !environment.pak.is_empty() {
        if globals.contains_key("__pak")? {
            return Err(Exception::throw_type(ctx, "__pak is already mounted"));
        }
        let pak = ArrayBuffer::new_copy(ctx.clone(), environment.pak)?;
        unsafe {
            rquickjs::qjs::JS_SetImmutableArrayBuffer(pak.as_value().as_raw(), true);
        }
        globals.set("__pak", pak)?;
    }
    // Guest frames per second: the host cadence. The framework clock latches
    // it, so `after(seconds)` counts frames at this rate.
    if environment.sim_hz != 0 {
        globals.set("__simHz", environment.sim_hz)?;
    }
    globals.set("ui", ui)
}

enum Prepared {
    Integer(i64),
    Real(f64),
    String(String),
    Bytes,
}
struct BorrowedBytes<'js> {
    buffer: ArrayBuffer<'js>,
    offset: usize,
    length: usize,
}
impl BorrowedBytes<'_> {
    /// # Safety
    ///
    /// No JavaScript may run while the returned slice is alive: JS can write
    /// into, detach, or resize the buffer, which invalidates the slice.
    unsafe fn bytes(&self) -> rquickjs::Result<&[u8]> {
        // SAFETY: the caller upholds the contract above.
        unsafe { self.buffer.as_bytes() }
            .and_then(|bytes| bytes.get(self.offset..self.offset + self.length))
            .ok_or(rquickjs::Error::new_from_js("detached buffer", "bytes"))
    }
}
fn byte_view<'js>(
    ctx: &Ctx<'js>,
    value: Value<'js>,
    profile: BindingProfile,
) -> rquickjs::Result<BorrowedBytes<'js>> {
    if profile == BindingProfile::Idf
        && !value
            .as_object()
            .is_some_and(|object| object.is_typed_array::<u8>())
    {
        return Err(Exception::throw_type(ctx, "expected Uint8Array"));
    }
    if let Ok(buffer) = ArrayBuffer::from_js(ctx, value.clone()) {
        let length = buffer.len();
        return Ok(BorrowedBytes {
            buffer,
            offset: 0,
            length,
        });
    }
    let mut offset = 0;
    let mut length = 0;
    let mut element = 0;
    let raw = unsafe {
        rquickjs::qjs::JS_GetTypedArrayBuffer(
            ctx.as_raw().as_ptr(),
            value.as_raw(),
            &mut offset,
            &mut length,
            &mut element,
        )
    };
    let buffer = unsafe { Value::from_raw(ctx.clone(), raw) };
    if buffer.is_exception() {
        return Err(rquickjs::Error::Exception);
    }
    let buffer = ArrayBuffer::from_js(ctx, buffer)?;
    let offset =
        usize::try_from(offset).map_err(|_| Exception::throw_type(ctx, "invalid byte offset"))?;
    let length =
        usize::try_from(length).map_err(|_| Exception::throw_type(ctx, "invalid byte length"))?;
    if offset > buffer.len() || length > buffer.len() - offset {
        return Err(Exception::throw_type(ctx, "invalid byte view"));
    }
    Ok(BorrowedBytes {
        buffer,
        offset,
        length,
    })
}
fn string_value<'js>(
    ctx: &Ctx<'js>,
    value: Value<'js>,
    profile: BindingProfile,
    empty_invalid: bool,
) -> rquickjs::Result<String> {
    let string = Coerced::<rquickjs::String>::from_js(ctx, value)?.0;
    let raw = string.to_cstring()?;
    let bytes = unsafe { core::slice::from_raw_parts(raw.as_ptr().cast::<u8>(), raw.len()) };
    if empty_invalid {
        return Ok(core::str::from_utf8(bytes).unwrap_or("").to_owned());
    }
    match profile {
        BindingProfile::Canonical => Ok(String::from_utf8_lossy(bytes).into_owned()),
        BindingProfile::Idf => core::str::from_utf8(bytes)
            .map(str::to_owned)
            .map_err(|_| Exception::throw_internal(ctx, "invalid UTF-8")),
    }
}
fn invoke<'js>(
    ctx: &Ctx<'js>,
    ops: &OpContext,
    descriptor: &OpDescriptor,
    values: Vec<Value<'js>>,
    profile: BindingProfile,
) -> rquickjs::Result<Value<'js>> {
    // IDF's text query wrappers return an empty answer before string coercion
    // when the old call omitted its text/width arguments.
    if profile == BindingProfile::Idf
        && ((descriptor.id == 16 && values.is_empty()) || (descriptor.id == 43 && values.len() < 3))
    {
        if let Some(value) = values.get(1) {
            let _ = Coerced::<i32>::from_js(ctx, value.clone())?;
        }
        return if descriptor.id == 16 {
            0.0.into_js(ctx)
        } else {
            Ok(Array::new(ctx.clone())?.into_value())
        };
    }
    let mut prepared: Vec<Prepared> = (0..descriptor.args.len())
        .map(|_| Prepared::Bytes)
        .collect();
    // Convert all scalars and strings before borrowing any JS backing storage.
    // User-defined valueOf/toString may reenter a UI operation here.
    for pass in 0..2 {
        for (index, arg) in descriptor.args.iter().enumerate() {
            if (arg.kind == ArgKind::String) != (pass == 1) || arg.kind == ArgKind::Bytes {
                continue;
            }
            let missing = index >= values.len();
            let value = values
                .get(index)
                .cloned()
                .unwrap_or_else(|| Value::new_undefined(ctx.clone()));
            let optional = arg.optional && (missing || value.is_undefined());
            if missing
                && !arg.optional
                && !(profile == BindingProfile::Idf
                    && !matches!(arg.kind, ArgKind::String | ArgKind::Bytes))
            {
                return Err(Exception::throw_type(ctx, "missing UI argument"));
            }
            prepared[index] = match arg.kind {
                ArgKind::Bytes => Prepared::Bytes,
                ArgKind::String => Prepared::String(string_value(
                    ctx,
                    value,
                    profile,
                    profile == BindingProfile::Idf && matches!(descriptor.id, 16 | 43),
                )?),
                ArgKind::Real => Prepared::Real(if optional || missing {
                    0.0
                } else {
                    Coerced::<f64>::from_js(ctx, value)?.0
                }),
                ArgKind::I32 | ArgKind::U32 | ArgKind::Boolean => {
                    let value = if missing {
                        0
                    } else {
                        Coerced::<i32>::from_js(ctx, value)?.0
                    };
                    Prepared::Integer(if arg.kind == ArgKind::U32 {
                        value as u32 as i64
                    } else {
                        value as i64
                    })
                }
                ArgKind::Nonnegative => Prepared::Integer(if missing {
                    0
                } else if profile == BindingProfile::Idf {
                    Coerced::<i32>::from_js(ctx, value)?.0 as u32 as i64
                } else {
                    Coerced::<f64>::from_js(ctx, value)?
                        .0
                        .max(0.0)
                        .min(u32::MAX as f64) as u32 as i64
                }),
            };
        }
    }
    let mut buffers = Vec::new();
    for (index, arg) in descriptor.args.iter().enumerate() {
        if arg.kind == ArgKind::Bytes {
            let value = values
                .get(index)
                .ok_or_else(|| Exception::throw_type(ctx, "missing UI bytes argument"))?;
            buffers.push((index, byte_view(ctx, value.clone(), profile)?));
        }
    }
    let mut args = Vec::with_capacity(prepared.len());
    for (index, value) in prepared.iter().enumerate() {
        args.push(match value {
            Prepared::Integer(value) => OpArg::Integer(*value),
            Prepared::Real(value) => OpArg::Real(*value),
            Prepared::String(value) => OpArg::Bytes(value.as_bytes()),
            Prepared::Bytes => {
                let view = &buffers.iter().find(|(i, _)| *i == index).unwrap().1;
                // SAFETY: every scalar and string coercion finished before
                // `byte_view`; `byte_view` runs no user JS; `dispatch` is a
                // native operation, and `args` is dropped before any JS result
                // or exception is constructed.
                OpArg::Bytes(unsafe { view.bytes()? })
            }
        });
    }
    let result = ops.dispatch(descriptor.id, &args);
    drop(args);
    let result = result.map_err(|_| Exception::throw_internal(ctx, "UI operation failed"))?;
    result_value(ctx, descriptor.result, result)
}
fn result_value<'js>(
    ctx: &Ctx<'js>,
    kind: ResultKind,
    result: OpResult,
) -> rquickjs::Result<Value<'js>> {
    match (kind, result) {
        (ResultKind::None, _)
        | (ResultKind::OptionalString | ResultKind::OptionalBytes, OpResult::None) => {
            Ok(Value::new_undefined(ctx.clone()))
        }
        (ResultKind::Boolean, OpResult::Integer(value)) => (value != 0).into_js(ctx),
        (ResultKind::Integer, OpResult::Integer(value)) => value.into_js(ctx),
        (ResultKind::Real, OpResult::Real(value)) => value.into_js(ctx),
        (ResultKind::String | ResultKind::OptionalString, OpResult::Bytes(bytes)) => {
            core::str::from_utf8(&bytes)
                .map_err(|_| Exception::throw_internal(ctx, "invalid string result"))?
                .into_js(ctx)
        }
        (ResultKind::U32Array, OpResult::Bytes(bytes)) => {
            if bytes.len() % 4 != 0 {
                return Err(Exception::throw_internal(ctx, "invalid array result"));
            }
            let array = Array::new(ctx.clone())?;
            for (index, value) in bytes.as_chunks::<4>().0.iter().enumerate() {
                array.set(index, u32::from_le_bytes(*value))?;
            }
            Ok(array.into_value())
        }
        (ResultKind::Bytes | ResultKind::OptionalBytes, OpResult::Bytes(bytes)) => {
            Ok(ArrayBuffer::new(ctx.clone(), bytes)?.into_value())
        }
        _ => Err(Exception::throw_internal(ctx, "invalid UI result")),
    }
}
fn motion_value<'js>(
    ctx: &Ctx<'js>,
    motion: Option<&pocket_drivers::MotionState>,
) -> rquickjs::Result<Value<'js>> {
    let Some(motion) = motion else {
        return Ok(Value::new_null(ctx.clone()));
    };
    let object = Object::new(ctx.clone())?;
    object.set("timestamp", motion.timestamp)?;
    macro_rules! vector { ($field:ident,$name:literal $(,$extra:ident=>$key:literal)*) => { if let Some(value)=&motion.$field { let estimate=Object::new(ctx.clone())?; let array=Array::new(ctx.clone())?; for (i,item) in value.value.iter().enumerate() {array.set(i,*item)?;} estimate.set("value",array)?; estimate.set("quality",value.quality)?; $(estimate.set($key,value.$extra)?;)* object.set($name,estimate)?; } }; }
    macro_rules! scalar {
        ($field:ident,$name:literal) => {
            if let Some(value) = &motion.$field {
                let estimate = Object::new(ctx.clone())?;
                estimate.set("value", value.value[0])?;
                estimate.set("quality", value.quality)?;
                object.set($name, estimate)?;
            }
        };
    }
    vector!(gravity_direction, "gravityDirection");
    scalar!(inclination, "inclination");
    vector!(linear_acceleration, "linearAcceleration");
    vector!(rotation_rate, "rotationRate");
    vector!(orientation,"orientation",reference_frame=>"referenceFrame",epoch=>"epoch");
    scalar!(screen_rotation, "screenRotation");
    vector!(tilt, "tilt");
    vector!(angles,"angles",reference_frame=>"referenceFrame",epoch=>"epoch");
    if let Some(value) = &motion.heading {
        let estimate = Object::new(ctx.clone())?;
        estimate.set("value", value.value[0])?;
        estimate.set("accuracy", value.value[1])?;
        estimate.set("quality", value.quality)?;
        estimate.set("referenceFrame", value.reference_frame)?;
        object.set("heading", estimate)?;
    }
    Ok(object.into_value())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pocket_runtime::AssetRegistry;
    fn environment(assets: Option<&AssetRegistry>) -> GuestEnvironment<'_> {
        GuestEnvironment {
            host: "binding-test",
            host_abi: BINDING_GENERATION,
            tick_hz: 60,
            sim_hz: 30,
            viewport: [480, 272],
            auxiliary_viewport: None,
            auxiliary_root: 0,
            raster_density: 1,
            heap_limit: 0,
            pak: &[],
            worker_javascript: &[],
            assets,
        }
    }
    fn guest(profile: BindingProfile) -> (RquickjsGuest, OpContext) {
        let ops = OpContext::from_ui(pocketjs_core::Ui::new());
        let mut guest = RquickjsGuest::new(profile);
        guest.initialize(ops.clone(), &environment(None)).unwrap();
        (guest, ops)
    }
    fn evaluate<T>(guest: &RquickjsGuest, source: &str) -> T
    where
        for<'js> T: FromJs<'js>,
    {
        guest.with(|ctx| ctx.eval(source).unwrap()).unwrap()
    }
    /// The ESP-IDF binding profile binds the physics ops when the runtime has
    /// an engine and the plan enables `ui.physics`, and takes its byte
    /// arguments as a Uint8Array only: a diorama tape sent that way reaches
    /// the engine.
    #[test]
    fn idf_profile_binds_physics_ops_and_takes_uint8array_tapes() {
        let mut ui = pocketjs_core::Ui::new();
        ui.set_physics(alloc::boxed::Box::new(pocket_diorama::Diorama::new()));
        let ops = OpContext::from_ui(ui);
        ops.set_physics_enabled(true).unwrap();
        for profile in [BindingProfile::Canonical, BindingProfile::Idf] {
            let mut guest = RquickjsGuest::new(profile);
            guest.initialize(ops.clone(), &environment(None)).unwrap();
            assert!(evaluate::<bool>(
                &guest,
                "['physicsCreate','physicsApply','physicsDestroy','physicsEvents','physicsQuery'].every(k=>typeof ui[k]==='function')"
            ));
        }
        let mut idf = RquickjsGuest::new(BindingProfile::Idf);
        idf.initialize(ops.clone(), &environment(None)).unwrap();
        // A tape: [0, tape, 0], then create world 1 with gravityY 123.
        let tape = "new Uint8Array(new Float64Array([0,21,0, 1,4,1,1, 23,123]).buffer)";
        assert!(evaluate::<bool>(&idf, &alloc::format!("ui.physicsApply({tape}),true")));
        // The IDF profile admits no ArrayBuffer for a byte argument.
        assert!(evaluate::<bool>(
            &idf,
            "(()=>{try{ui.physicsApply(new Float64Array([0,21,0]).buffer);return false}catch(e){return e instanceof TypeError}})()"
        ));
        // The engine ticks the world the tape created: kind 1, slot 1.
        let mut core = ops.core_mut().unwrap();
        core.ui.tick();
        let world = (1i32 << 28) | 1;
        assert_eq!(core.ui.physics_query(16, world, 0.0, 0.0, 0.0, 0.0), 123.0);
    }
    #[test]
    fn namespace_omits_unregistered_providers_and_preserves_metadata_presence() {
        let (guest, _) = guest(BindingProfile::Canonical);
        assert!(evaluate::<bool>(
            &guest,
            "ui.__host==='binding-test' && ui.__tickHz===60 && ui.__viewport.w===480"
        ));
        assert_eq!(evaluate::<u32>(&guest, "ui.__hostAbi"), BINDING_GENERATION);
        assert!(evaluate::<bool>(
            &guest,
            "['svcOpen','videoOpen','appLaunch','physicsCreate','loadTileTexture','hitTestAuxiliary','__textures','__sprites'].every(k=>!(k in ui))"
        ));
        assert!(evaluate::<bool>(
            &guest,
            "['setPropBatch','takeAnimationCompletions','fontStreamBatch','captureTexts','capturedTexts'].every(k=>typeof ui[k]==='function')"
        ));
        let mut native = RquickjsGuest::default();
        let assets = AssetRegistry::default();
        native
            .initialize(
                OpContext::from_ui(pocketjs_core::Ui::new()),
                &environment(Some(&assets)),
            )
            .unwrap();
        assert!(evaluate::<bool>(
            &native,
            "Object.getPrototypeOf(ui.__textures)===null && Object.keys(ui.__sprites).length===0"
        ));
    }
    #[test]
    fn binding_generation_is_checked_before_creating_or_replacing_a_guest() {
        for profile in [BindingProfile::Canonical, BindingProfile::Idf] {
            let mut guest = RquickjsGuest::new(profile);
            let ops = OpContext::from_ui(pocketjs_core::Ui::new());
            for generation in (0..12).chain([BINDING_GENERATION + 1, u32::MAX]) {
                let mut env = environment(None);
                env.host_abi = generation;
                assert_eq!(
                    guest.initialize(ops.clone(), &env),
                    Err(RuntimeError::Guest)
                );
                assert!(guest
                    .last_error()
                    .unwrap()
                    .contains("Unsupported UI binding generation"));
                assert!(guest.context.is_none() && guest.runtime.is_none());
            }
            guest.initialize(ops.clone(), &environment(None)).unwrap();
            assert_eq!(evaluate::<u32>(&guest, "ui.__hostAbi"), BINDING_GENERATION);
            guest
                .evaluate(b"globalThis.retained=ui.createNode;globalThis.marker=42")
                .unwrap();
            let mut bad = environment(None);
            bad.host_abi = 0;
            assert_eq!(guest.initialize(ops, &bad), Err(RuntimeError::Guest));
            assert!(evaluate::<bool>(
                &guest,
                "marker===42 && retained===ui.createNode && retained(0)>0"
            ));
        }
    }
    #[test]
    fn host_owned_mount_rejects_other_generations_without_publishing_globals() {
        for profile in [BindingProfile::Canonical, BindingProfile::Idf] {
            let engine = Runtime::new().unwrap();
            let context = Context::full(&engine).unwrap();
            let ops = OpContext::from_ui(pocketjs_core::Ui::new());
            context.with(|ctx| {
                for generation in (0..12).chain([BINDING_GENERATION + 1, u32::MAX]) {
                    let mut env = environment(None);
                    env.host_abi = generation;
                    env.pak = &[1, 2, 3];
                    assert!(mount_ui(&ctx, ops.clone(), &env, profile).is_err());
                    let _ = ctx.catch();
                    assert!(ctx.eval::<bool, _>("!('ui' in globalThis)&&!('__pak' in globalThis)&&!('console' in globalThis)").unwrap());
                }
                mount_ui(&ctx, ops.clone(), &environment(None), profile).unwrap();
                assert_eq!(ctx.eval::<u32, _>("ui.__hostAbi").unwrap(), BINDING_GENERATION);
            });
        }
    }
    #[test]
    fn typed_array_offset_is_borrowed_after_reentrant_scalar_coercion() {
        let (guest, ops) = guest(BindingProfile::Canonical);
        let handle = evaluate::<i32>(
            &guest,
            "ui.uploadTexture(new Uint8Array([99,99,99,99,10,20,30,255]).subarray(4), {valueOf(){ui.createNode(0);return 1}},1,3)",
        );
        let core = ops.core().unwrap();
        assert_eq!(core.ui.texture(handle).unwrap().pixels, &[10, 20, 30, 255]);
    }
    #[test]
    fn reentrant_string_coercion_does_not_hold_core_borrow() {
        let (guest, ops) = guest(BindingProfile::Canonical);
        let id = evaluate::<i32>(
            &guest,
            "(()=>{let id=ui.createNode(1);ui.setText(id,{toString(){ui.createNode(0);return 'ok'}});return id})()",
        );
        assert_eq!(ops.core().unwrap().ui.node_text(id), Some("ok"));
        let lone = evaluate::<i32>(
            &guest,
            "(()=>{let id=ui.createNode(1);ui.setText(id,'\\ud800');return id})()",
        );
        assert!(ops
            .core()
            .unwrap()
            .ui
            .node_text(lone)
            .unwrap()
            .contains('\u{fffd}'));
    }
    #[test]
    fn missing_arguments_and_empty_results_follow_profile() {
        let (canonical, _) = guest(BindingProfile::Canonical);
        assert!(evaluate::<bool>(
            &canonical,
            "(()=>{try{ui.createNode();return false}catch(e){return e instanceof TypeError}})()"
        ));
        assert_eq!(
            evaluate::<String>(&canonical, "ui.takeAnimationCompletions()"),
            "[]"
        );
        assert_eq!(
            evaluate::<String>(&canonical, "JSON.stringify(ui.wrapText('',0,100))"),
            "[]"
        );
        let (idf, _) = guest(BindingProfile::Idf);
        assert!(evaluate::<bool>(
            &idf,
            "ui.createNode()>0 && ui.measureText()===0 && ui.wrapText('text').length===0 && !('takeAnimationCompletions' in ui)"
        ));
        assert!(evaluate::<bool>(
            &idf,
            "(()=>{try{ui.uploadTexture(new ArrayBuffer(4),1,1,3);return false}catch(e){return e instanceof TypeError}})()"
        ));
    }
    #[test]
    fn detached_views_are_rejected_after_coercion_before_dispatch() {
        let (guest, _) = guest(BindingProfile::Canonical);
        assert!(evaluate::<bool>(
            &guest,
            "(()=>{const buf=new ArrayBuffer(4);const view=new Uint8Array(buf);try{ui.uploadTexture(view,{valueOf(){buf.transfer();return 1}},1,3);return false}catch(e){return true}})()"
        ));
    }
    #[test]
    fn frame_passes_eleven_arguments_and_drains_jobs() {
        let (mut guest, _) = guest(BindingProfile::Canonical);
        guest.evaluate(b"globalThis.frame=(...args)=>{globalThis.received=args;Promise.resolve().then(()=>globalThis.drained=true)}").unwrap();
        let delta = pocket_drivers::AxisDelta { id: 1, delta: -5 };
        let mut motion = pocket_drivers::MotionState::default();
        motion.timestamp = 100;
        guest
            .frame(&GuestFrame {
                buttons: 9,
                analog: 0x8080,
                touches: &[0x40040000],
                hits: &[0],
                touch_surfaces: &[1],
                right_analog: 0x807f,
                axis_deltas: &[delta],
                motion: Some(&motion),
                text: &[
                    pocket_drivers::TextEvent::Commit("hi".into()),
                    pocket_drivers::TextEvent::Key {
                        key: "Enter".into(),
                        pressed: true,
                        repeat: false,
                    },
                ],
                pointer: Some(pocket_drivers::Pointer {
                    surface: 0,
                    x: 1500.5,
                    y: 7.25,
                    buttons: 0,
                }),
                scroll: [0.0, -12.5],
                touch_positions: &[0.0, 0.0],
            })
            .unwrap();
        assert!(evaluate::<bool>(
            &guest,
            "received.length===11 && received[10].length===2 && received[10][0]===0 && received[2][0]===0x40040000 && received[4][0]===1 && received[6][0].axis===1 && received[6][0].delta===-5 && received[7].timestamp===100 && received[8].length===2 && received[8][0].kind===2 && received[8][0].text==='hi' && received[8][1].kind===0 && received[8][1].text==='Enter' && received[8][1].repeat===false && JSON.stringify(received[9])==='{\"surface\":0,\"x\":1500.5,\"y\":7.25,\"buttons\":0,\"scrollX\":0,\"scrollY\":-12.5}' && drained"
        ));
    }
    #[test]
    fn garbage_is_collected_before_the_heap_limit_with_the_live_heap_above_half_of_it() {
        // the shell's case: a live heap near 70% of the limit, and every frame
        // makes garbage that only a cycle collection frees
        let ops = OpContext::from_ui(pocketjs_core::Ui::new());
        let mut guest = RquickjsGuest::new(BindingProfile::Canonical);
        let mut env = environment(None);
        env.heap_limit = 16 << 20;
        guest.initialize(ops, &env).unwrap();
        guest
            .evaluate(b"globalThis.keep=[];for(let i=0;i<10500;i++)keep.push('k'.repeat(1000)+i);globalThis.frames=0;globalThis.frame=()=>{for(let i=0;i<4000;i++){const a={pad:'g'.repeat(200)+i};const b={a};a.b=b}frames++}")
            .unwrap();
        let frame = GuestFrame {
            buttons: 0,
            analog: 0x8080,
            touches: &[],
            hits: &[],
            touch_surfaces: &[],
            right_analog: 0x8080,
            axis_deltas: &[],
            motion: None,
            text: &[],
            pointer: None,
            scroll: [0.0; 2],
            touch_positions: &[],
        };
        for i in 0..40 {
            guest
                .frame(&frame)
                .unwrap_or_else(|_| panic!("frame {i}: {:?}", guest.last_error()));
        }
        assert_eq!(evaluate::<i32>(&guest, "frames"), 40);
        assert_eq!(evaluate::<i32>(&guest, "keep.length"), 10500);
    }
    #[test]
    fn a_turn_that_throws_leaves_the_threshold_below_the_limit() {
        let limit = 16 << 20;
        let ops = OpContext::from_ui(pocketjs_core::Ui::new());
        let mut guest = RquickjsGuest::new(BindingProfile::Canonical);
        let mut env = environment(None);
        env.heap_limit = limit;
        guest.initialize(ops, &env).unwrap();
        let threshold = |guest: &RquickjsGuest| gc_threshold(guest.context.as_ref().unwrap());
        // ~12 MB live, then an object: QuickJS collects and sets 1.5 times
        // that, past the limit; then the evaluation throws
        assert!(guest
            .evaluate(b"globalThis.keep=[];for(let i=0;i<12000;i++)keep.push('k'.repeat(1000)+i);({});throw new Error('after the heap grew')")
            .is_err());
        assert!(guest.last_error().unwrap().contains("after the heap grew"));
        assert!(
            threshold(&guest) < limit,
            "{} of {limit}",
            threshold(&guest)
        );
        assert_eq!(threshold(&guest), guest.threshold_set);
        // the same after a frame that throws, QuickJS made to collect in it
        guest
            .evaluate(b"globalThis.frame=()=>{({});throw new Error('frame threw')}")
            .unwrap();
        guest.runtime.as_ref().unwrap().set_gc_threshold(1);
        let frame = GuestFrame {
            buttons: 0,
            analog: 0x8080,
            touches: &[],
            hits: &[],
            touch_surfaces: &[],
            right_analog: 0x8080,
            axis_deltas: &[],
            motion: None,
            text: &[],
            pointer: None,
            scroll: [0.0; 2],
            touch_positions: &[],
        };
        assert!(guest.frame(&frame).is_err());
        assert!(guest.last_error().unwrap().contains("frame threw"));
        assert!(
            threshold(&guest) < limit,
            "{} of {limit}",
            threshold(&guest)
        );
        assert_eq!(threshold(&guest), guest.threshold_set);
    }
    #[test]
    fn quickjs_sets_the_threshold_to_one_and_a_half_times_the_heap_a_collection_leaves() {
        // keep_collection_below_limit infers the live heap from this; an
        // rquickjs-sys whose QuickJS sets another threshold fails here
        let runtime = Runtime::new().unwrap();
        let context = Context::full(&runtime).unwrap();
        context.with(|ctx| {
            ctx.eval::<(), _>(
                "globalThis.keep=[];for(let i=0;i<4000;i++)keep.push('k'.repeat(1000)+i)",
            )
            .unwrap()
        });
        // the next object QuickJS creates collects (an explicit run_gc
        // leaves the threshold as it is)
        runtime.set_gc_threshold(1);
        context.with(|ctx| ctx.eval::<(), _>("({})").unwrap());
        let threshold = gc_threshold(&context) as f64;
        let heap = runtime.memory_usage().malloc_size as f64;
        // what the evaluation allocated after the collection is a few KiB of ~4 MB
        let ratio = threshold / heap;
        assert!(
            (1.45..=1.51).contains(&ratio),
            "threshold {threshold} for a heap of {heap}"
        );
    }
    #[test]
    fn evaluates_the_nul_terminated_source_span_returned_by_package_admission() {
        let (mut guest, _) = guest(BindingProfile::Canonical);
        guest.evaluate(b"globalThis.fromPackage=41;\0").unwrap();
        guest.evaluate(b"globalThis.fromPackage++;").unwrap();
        assert_eq!(evaluate::<i32>(&guest, "fromPackage"), 42);
        assert!(guest.evaluate(b"globalThis.fromPackage=\0 1;\0").is_err());
    }
    #[cfg(not(feature = "std"))]
    #[test]
    fn console_levels_reach_the_log_facade_without_std() {
        use std::sync::Mutex;
        struct Capture(Mutex<Vec<(log::Level, String)>>);
        impl log::Log for Capture {
            fn enabled(&self, _: &log::Metadata<'_>) -> bool {
                true
            }
            fn log(&self, record: &log::Record<'_>) {
                self.0
                    .lock()
                    .unwrap()
                    .push((record.level(), record.args().to_string()));
            }
            fn flush(&self) {}
        }
        static CAPTURE: Capture = Capture(Mutex::new(Vec::new()));
        log::set_logger(&CAPTURE).unwrap();
        log::set_max_level(log::LevelFilter::Trace);
        let (mut guest, _) = guest(BindingProfile::Canonical);
        guest
            .evaluate(b"for(const level of ['log','info','warn','error','debug'])console[level]('console',level,1)")
            .unwrap();
        let records: Vec<_> = CAPTURE
            .0
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, line)| line.starts_with("console "))
            .cloned()
            .collect();
        use log::Level::{Debug, Error, Info, Warn};
        assert_eq!(
            records,
            [
                (Info, "console log 1".to_string()),
                (Info, "console info 1".to_string()),
                (Warn, "console warn 1".to_string()),
                (Error, "console error 1".to_string()),
                (Debug, "console debug 1".to_string()),
            ]
        );
    }
}
