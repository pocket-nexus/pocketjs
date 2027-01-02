//! **A release does not allocate**, whatever way the types of a group lead back to
//! themselves. The traits are written as generated code has them.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::process::Command;

use microts::link::{self, Holds, Leads, Lists, Place};
use microts::trap::Reason;
use microts::{Link, Nest, Vec, stack};

thread_local! {
    static TAKEN: Cell<usize> = const { Cell::new(0) };
    static HELD: Cell<isize> = const { Cell::new(0) };
}

/// Counts what each thread takes from the heap and what it holds.
struct Counting;
// SAFETY: every call goes to the allocator of the system.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let _ = TAKEN.try_with(|taken| taken.set(taken.get() + 1));
        let _ = HELD.try_with(|held| held.set(held.get() + 1));
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        let _ = HELD.try_with(|held| held.set(held.get() - 1));
        unsafe { System.dealloc(at, layout) }
    }
}
#[global_allocator]
static HEAP: Counting = Counting;

const STACK: usize = 64 * 1024;
const MANY: u32 = 200_000;

/// Builds a value and drops it on a stack of 64 KB: nothing is taken from the heap by the
/// drop, and nothing that the value held is left.
fn released<T>(make: impl FnOnce() -> T + Send + 'static) {
    let work = move || {
        let before = HELD.get();
        let value = make();
        let taken = TAKEN.get();
        drop(value);
        assert_eq!(TAKEN.get() - taken, 0, "allocations in the release");
        assert_eq!(HELD.get(), before, "blocks that are left");
    };
    std::thread::Builder::new()
        .stack_size(STACK)
        .spawn(work)
        .expect("a thread")
        .join()
        .expect("the work ends");
}

/// A sequence of numbers that a seed gives.
struct Random(u32);
impl Random {
    fn below(&mut self, limit: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 % limit
    }
}

// ---------------------------------------------------------------- arrays of two types

struct Folder {
    shelves: Nest<Vec<Shelf>, Shelves>,
}
struct Shelf {
    folders: Nest<Vec<Folder>, Shelves>,
}
struct Shelves {
    list_1: Option<Vec<Shelf>>,
    list_2: Option<Vec<Folder>>,
}
impl Lists for Shelves {
    fn new() -> Self {
        Self {
            list_1: None,
            list_2: None,
        }
    }
    fn advance(&mut self) -> bool {
        link::advance::<Vec<Shelf>, Self>(self) || link::advance::<Vec<Folder>, Self>(self)
    }
}

/// An array of `$elem`, whose field `$field` is an array of `$other`.
macro_rules! array_place {
    ($lists:ty, $elem:ty, $list:ident, $field:ident, $other:ty) => {
        impl Holds<Vec<$elem>> for $lists {
            fn hollow() -> Vec<$elem> {
                Vec::new()
            }
            fn open(value: &mut Vec<$elem>, lists: &mut Self) {
                link::drain(value, lists);
            }
        }
        impl Place<$lists> for Vec<$elem> {
            fn hollow() -> Self {
                Vec::new()
            }
            fn own(&mut self) -> Option<&mut Self> {
                None
            }
            fn open(&mut self, lists: &mut $lists) {
                for inner in self.iter_mut() {
                    link::drain(&mut inner.$field.0, lists);
                }
            }
            fn list(lists: &mut $lists) -> &mut Option<Self> {
                &mut lists.$list
            }
            fn next(&mut self) -> Option<&mut Self> {
                let through = link::through::<Vec<$other>, Self, $lists>;
                self.iter_mut()
                    .rev()
                    .find_map(|inner| through(&mut inner.$field.0))
            }
            fn rest(&mut self, lists: &mut $lists) {
                self.open(lists);
            }
        }
        impl Leads<Vec<$other>, $lists> for Vec<$elem> {
            fn slot(&mut self) -> Option<&mut Vec<$other>> {
                self.iter_mut()
                    .rev()
                    .find_map(|inner| Some(&mut inner.$field.0))
            }
        }
    };
}
array_place!(Shelves, Shelf, list_1, folders, Folder);
array_place!(Shelves, Folder, list_2, shelves, Shelf);

fn folder(shelves: Vec<Shelf>) -> Folder {
    Folder {
        shelves: Nest::new(shelves),
    }
}
fn shelf(folders: Vec<Folder>) -> Shelf {
    Shelf {
        folders: Nest::new(folders),
    }
}

#[test]
fn arrays_of_two_types() {
    released(|| {
        (0..MANY).fold(folder(Vec::new()), |below, _| {
            folder(vec![shelf(vec![below])])
        })
    });
    released(|| {
        (0..MANY).fold(folder(Vec::new()), |below, _| {
            let side = folder(vec![shelf(Vec::new())]);
            let empty = || shelf(Vec::new());
            folder(vec![empty(), shelf(vec![below, side]), empty()])
        })
    });
    for seed in 1..200 {
        released(move || {
            let mut random = Random(seed);
            let mut folders = vec![folder(Vec::new())];
            let mut shelves = Vec::new();
            for _ in 0..500 {
                if random.below(2) == 0 {
                    let from = random.below(shelves.len() as u32 + 1) as usize;
                    folders.push(folder(shelves.split_off(from)));
                } else {
                    let from = random.below(folders.len() as u32 + 1) as usize;
                    shelves.push(shelf(folders.split_off(from)));
                }
            }
            (folders, shelves)
        });
    }
}

// ---------------------------------------------------------------- two unions with required links

enum Left {
    Same(Link<Left, Sides>),
    Turn(Link<Right, Sides>),
    End,
}
enum Right {
    Same(Link<Right, Sides>),
    Turn(Link<Left, Sides>),
    End,
}
struct Sides {
    list_1: Option<Left>,
    list_2: Option<Right>,
}
impl Lists for Sides {
    fn new() -> Self {
        Self {
            list_1: None,
            list_2: None,
        }
    }
    fn advance(&mut self) -> bool {
        link::advance::<Left, Self>(self) || link::advance::<Right, Self>(self)
    }
}
macro_rules! side {
    ($side:ident, $list:ident, $other:ident) => {
        impl Holds<$side> for Sides {
            fn hollow() -> $side {
                $side::End
            }
            fn open(value: &mut $side, lists: &mut Self) {
                match value {
                    $side::Same(inner) => link::drain(&mut *inner.0, lists),
                    $side::Turn(inner) => link::drain(&mut *inner.0, lists),
                    $side::End => {}
                }
            }
        }
        impl Place<Sides> for $side {
            fn hollow() -> Self {
                $side::End
            }
            fn own(&mut self) -> Option<&mut Self> {
                match self {
                    $side::Same(inner) => Some(&mut *inner.0),
                    _ => None,
                }
            }
            fn open(&mut self, lists: &mut Sides) {
                <Sides as Holds<$side>>::open(self, lists);
            }
            fn list(lists: &mut Sides) -> &mut Option<Self> {
                &mut lists.$list
            }
            fn next(&mut self) -> Option<&mut Self> {
                if Place::<Sides>::own(self).is_some() {
                    return Place::<Sides>::own(self);
                }
                match self {
                    $side::Turn(inner) => link::through::<$other, $side, Sides>(&mut *inner.0),
                    _ => None,
                }
            }
            fn rest(&mut self, lists: &mut Sides) {
                self.open(lists);
            }
        }
        impl Leads<$other, Sides> for $side {
            fn slot(&mut self) -> Option<&mut $other> {
                match self {
                    $side::Turn(inner) => Some(&mut *inner.0),
                    _ => None,
                }
            }
        }
    };
}
side!(Left, list_1, Right);
side!(Right, list_2, Left);

/// Runs of `run` values of one type, `steps` of them for each of the two.
fn runs(steps: u32, run: u32) -> Left {
    (0..steps).fold(Left::End, |left, _| {
        let turned = Right::Turn(Link::new(left));
        let right = (0..run).fold(turned, |below, _| Right::Same(Link::new(below)));
        let turned = Left::Turn(Link::new(right));
        (0..run).fold(turned, |below, _| Left::Same(Link::new(below)))
    })
}

#[test]
fn unions_of_two_types() {
    for (steps, run) in [(MANY, 0), (1, MANY), (MANY / 100, 100), (3, 7)] {
        released(move || runs(steps, run));
    }
    released(|| Left::Turn(Link::new(Right::End)));
}

// ---------------------------------------------------------------- three types and no ring

enum Sky {
    Suns(Nest<Vec<Sun>, Sphere>),
    Moons(Nest<Vec<Moon>, Sphere>),
}
enum Sun {
    Skies(Nest<Vec<Sky>, Sphere>),
}
enum Moon {
    Skies(Nest<Vec<Sky>, Sphere>),
    Suns(Nest<Vec<Sun>, Sphere>),
}
struct Sphere {
    list_1: Option<Vec<Sun>>,
    list_2: Option<Vec<Sky>>,
    list_3: Option<Vec<Moon>>,
}
impl Lists for Sphere {
    fn new() -> Self {
        Self {
            list_1: None,
            list_2: None,
            list_3: None,
        }
    }
    fn advance(&mut self) -> bool {
        link::advance::<Vec<Sun>, Self>(self)
            || link::advance::<Vec<Sky>, Self>(self)
            || link::advance::<Vec<Moon>, Self>(self)
    }
}
/// An array of `$elem`. `near` are the variants by which the shortest way back goes.
macro_rules! body {
    ($elem:ident, $list:ident, near { $($near:ident),* }, all { $($all:ident),* }) => {
        impl Holds<Vec<$elem>> for Sphere {
            fn hollow() -> Vec<$elem> {
                Vec::new()
            }
            fn open(value: &mut Vec<$elem>, lists: &mut Self) {
                link::drain(value, lists);
            }
        }
        impl Place<Sphere> for Vec<$elem> {
            fn hollow() -> Self {
                Vec::new()
            }
            fn own(&mut self) -> Option<&mut Self> {
                None
            }
            fn open(&mut self, lists: &mut Sphere) {
                for inner in self.iter_mut() {
                    match inner {
                        $($elem::$all(inner) => link::drain(&mut inner.0, lists),)*
                    }
                }
            }
            fn list(lists: &mut Sphere) -> &mut Option<Self> {
                &mut lists.$list
            }
            fn next(&mut self) -> Option<&mut Self> {
                self.iter_mut().rev().find_map(|inner| match inner {
                    $($elem::$near(inner) => link::through(&mut inner.0),)*
                    #[allow(unreachable_patterns)]
                    _ => None,
                })
            }
            fn rest(&mut self, lists: &mut Sphere) {
                link::nested(self, lists);
            }
        }
    };
}
body!(Sun, list_1, near { Skies }, all { Skies });
body!(Sky, list_2, near { Suns, Moons }, all { Suns, Moons });
body!(Moon, list_3, near { Skies }, all { Skies, Suns });
macro_rules! leads {
    ($from:ident, $variant:ident, $to:ident) => {
        impl Leads<Vec<$to>, Sphere> for Vec<$from> {
            fn slot(&mut self) -> Option<&mut Vec<$to>> {
                self.iter_mut().rev().find_map(|inner| match inner {
                    $from::$variant(inner) => Some(&mut inner.0),
                    #[allow(unreachable_patterns)]
                    _ => None,
                })
            }
        }
    };
}
leads!(Sky, Suns, Sun);
leads!(Sky, Moons, Moon);
leads!(Sun, Skies, Sky);
leads!(Moon, Skies, Sky);

/// Each way back to a type is the longer one: no value has a `next`.
fn round(depth: u32) -> Sky {
    (0..depth).fold(Sky::Suns(Nest::new(Vec::new())), |sky, _| {
        let sun = Sun::Skies(Nest::new(vec![sky]));
        let moon = Moon::Suns(Nest::new(vec![sun]));
        Sky::Moons(Nest::new(vec![moon]))
    })
}

#[test]
fn three_types() {
    released(|| round(10));
    // The shorter ways are loops also here.
    released(|| {
        (0..MANY).fold(Sky::Suns(Nest::new(Vec::new())), |sky, at| {
            if at % 2 == 0 {
                Sky::Suns(Nest::new(vec![Sun::Skies(Nest::new(vec![sky]))]))
            } else {
                Sky::Moons(Nest::new(vec![Moon::Skies(Nest::new(vec![sky]))]))
            }
        })
    });
}

/// The process that [`the_recursion_of_a_release_is_checked`] starts.
#[test]
#[ignore = "the floor of the stack is one for the process"]
fn releases_deeper_than_the_stack() {
    let work = || {
        stack::set_floor(stack::here() - STACK);
        drop(round(MANY));
    };
    let room = std::thread::Builder::new().stack_size(4 * STACK);
    let end = room.spawn(work).expect("a thread").join();
    let reason = end.expect_err("a stop");
    let text = reason.downcast_ref::<String>().map(String::as_str);
    assert_eq!(text, Some(Reason::RecursionLimit.text()));
}

#[test]
fn the_recursion_of_a_release_is_checked() {
    let output = Command::new(std::env::current_exe().expect("the path of the tests"))
        .args(["--ignored", "--nocapture", "--exact"])
        .arg("releases_deeper_than_the_stack")
        .output()
        .expect("the process starts");
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("1 passed"), "{text}");
}
