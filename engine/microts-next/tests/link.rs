//! The release, the copy and the comparison of types that hold themselves, on a stack that
//! has no room for a frame for each object. The traits are written as generated code has them.

use std::cell::Cell;

use microts::link::{self, Chain, CompareChain, Compares, Copies, CopyChain, Holds, Lists, Place};
use microts::val::equals;
use microts::{Link, Nest, Vec};

thread_local! {
    static LIVE: Cell<isize> = const { Cell::new(0) };
}

/// Counts the values that exist. Each object has one, and a release has to end at 0.
struct Counted(i32);
impl Counted {
    fn new(value: i32) -> Self {
        LIVE.set(LIVE.get() + 1);
        Counted(value)
    }
}
impl Clone for Counted {
    fn clone(&self) -> Self {
        Counted::new(self.0)
    }
}
impl Drop for Counted {
    fn drop(&mut self) {
        LIVE.set(LIVE.get() - 1);
    }
}

/// A tree of arity 2: a place has one of its own type at `left`.
struct Tree {
    value: Counted,
    left: At,
    right: At,
}
type At = Option<Link<Tree, TreeLinks>>;

struct TreeLinks {
    list: Option<At>,
}
impl Lists for TreeLinks {
    fn new() -> Self {
        Self { list: None }
    }
    fn advance(&mut self) -> bool {
        link::advance::<At, Self>(self)
    }
}
impl Holds<Tree> for TreeLinks {
    fn hollow() -> Tree {
        Tree {
            value: Counted::new(0),
            left: None,
            right: None,
        }
    }
    fn open(value: &mut Tree, lists: &mut Self) {
        link::drain(&mut value.left, lists);
        link::drain(&mut value.right, lists);
    }
}
impl Place<TreeLinks> for At {
    fn hollow() -> Self {
        None
    }
    fn own(&mut self) -> Option<&mut Self> {
        self.as_mut().map(|inner| &mut inner.0.left)
    }
    fn open(&mut self, lists: &mut TreeLinks) {
        if let Some(inner) = self {
            TreeLinks::open(&mut inner.0, lists);
        }
    }
    fn list(lists: &mut TreeLinks) -> &mut Option<Self> {
        &mut lists.list
    }
}
impl Copies<Tree> for TreeLinks {
    fn copy(value: &Tree) -> Tree {
        let mut copy = Tree {
            value: value.value.clone(),
            left: None,
            right: value.right.clone(),
        };
        link::copy_chain::<At, Self>(Some(&value.left), Some(&mut copy.left));
        copy
    }
}
impl Compares<Tree> for TreeLinks {
    fn equal(a: &Tree, b: &Tree) -> bool {
        a.value.0 == b.value.0
            && equals(&a.right, &b.right)
            && link::equal_chains::<At, Self>(Some(&a.left), Some(&b.left))
    }
}
impl Chain<TreeLinks> for At {
    fn peek(&self) -> Option<&Self> {
        self.as_ref().map(|inner| &inner.0.left)
    }
}
impl CopyChain<TreeLinks> for At {
    fn shell(&self) -> Self {
        self.as_ref().map(|inner| {
            Link::new(Tree {
                value: inner.0.value.clone(),
                left: None,
                right: inner.0.right.clone(),
            })
        })
    }
}
impl CompareChain<TreeLinks> for At {
    fn alike(&self, other: &Self) -> bool {
        match (self, other) {
            (Some(a), Some(b)) => a.0.value.0 == b.0.value.0 && equals(&a.0.right, &b.0.right),
            (None, None) => true,
            _ => false,
        }
    }
}

/// An array in the elements of an array.
struct Item {
    _value: Counted,
    children: Nest<Vec<Item>, ItemLinks>,
}
struct ItemLinks {
    list: Option<Vec<Item>>,
}
impl Lists for ItemLinks {
    fn new() -> Self {
        Self { list: None }
    }
    fn advance(&mut self) -> bool {
        link::advance::<Vec<Item>, Self>(self)
    }
}
impl Holds<Vec<Item>> for ItemLinks {
    fn hollow() -> Vec<Item> {
        Vec::new()
    }
    fn open(value: &mut Vec<Item>, lists: &mut Self) {
        link::drain(value, lists);
    }
}
impl Place<ItemLinks> for Vec<Item> {
    fn hollow() -> Self {
        Vec::new()
    }
    fn own(&mut self) -> Option<&mut Self> {
        self.iter_mut().next_back().map(|item| &mut item.children.0)
    }
    fn open(&mut self, lists: &mut ItemLinks) {
        for item in self.iter_mut() {
            link::drain(&mut item.children.0, lists);
        }
    }
    fn list(lists: &mut ItemLinks) -> &mut Option<Self> {
        &mut lists.list
    }
}

/// Runs `work` on a stack of 64 KB and checks that every object it made is released.
fn on_small_stack(work: fn()) {
    let checked = move || {
        work();
        assert_eq!(LIVE.get(), 0);
    };
    std::thread::Builder::new()
        .stack_size(64 * 1024)
        .spawn(checked)
        .expect("a thread")
        .join()
        .expect("the work ends");
}

const MANY: i32 = 200_000;

fn tree(value: i32, left: Option<Tree>, right: Option<Tree>) -> Tree {
    Tree {
        value: Counted::new(value),
        left: left.map(Link::new),
        right: right.map(Link::new),
    }
}

fn left_chain(len: i32) -> Tree {
    (1..len).fold(tree(0, None, None), |below, value| {
        tree(value, Some(below), Some(tree(-1, None, None)))
    })
}

#[test]
fn a_chain_is_released_in_a_loop() {
    on_small_stack(|| drop(left_chain(MANY)));
    on_small_stack(|| {
        drop((1..MANY).fold(tree(0, None, None), |below, value| {
            tree(value, None, Some(below))
        }))
    });
    // The chain changes its side, so each turn of the drain finds the next one at another place.
    on_small_stack(|| {
        let zigzag = (1..MANY).fold(tree(0, None, None), |below, value| {
            let other = Some(tree(-1, None, None));
            if value % 2 == 0 {
                tree(value, Some(below), other)
            } else {
                tree(value, other, Some(below))
            }
        });
        drop(zigzag);
    });
}

#[test]
fn nested_arrays_are_released_in_a_loop() {
    fn item(children: Vec<Item>) -> Item {
        Item {
            _value: Counted::new(0),
            children: Nest::new(children),
        }
    }
    on_small_stack(|| drop((0..MANY).fold(item(Vec::new()), |below, _| item(vec![below]))));
    on_small_stack(|| {
        let middle = |below, _| item(vec![item(Vec::new()), below, item(Vec::new())]);
        drop((0..MANY).fold(item(Vec::new()), middle));
    });
}

#[test]
fn a_chain_is_copied_and_compared_in_a_loop() {
    on_small_stack(|| {
        let a = Link::<Tree, TreeLinks>::new(left_chain(MANY));
        let mut b = a.clone();
        assert!(equals(&a, &b));
        assert!(!equals(&a, &Link::new(left_chain(MANY - 1))));
        b.0.value.0 = -5;
        assert!(!equals(&a, &b));
    });
}

#[test]
fn a_content_that_is_taken_leaves_nothing_behind() {
    on_small_stack(|| {
        let Tree { left, .. } = Link::<Tree, TreeLinks>::new(left_chain(5)).into_inner();
        let below = left.expect("a chain of five").into_inner();
        assert_eq!(below.value.0, 3);
        let item = Item {
            _value: Counted::new(1),
            children: Nest::new(Vec::new()),
        };
        assert_eq!(
            Nest::<Vec<Item>, ItemLinks>::new(vec![item])
                .into_inner()
                .len(),
            1
        );
    });
}
