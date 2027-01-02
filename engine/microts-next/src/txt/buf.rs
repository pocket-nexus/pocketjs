//! The storage of a wide text.

use alloc::{boxed::Box, vec, vec::Vec};

use super::limit;

/// Units in one allocation. The first two hold the length, its low half first, so that the value
/// is a pointer and the room: 8 bytes on a 32-bit target. An empty box has neither length nor
/// units.
pub(super) struct Buf(Box<[u16]>);

/// The units in front of the text.
const HEAD: usize = 2;

impl Buf {
    /// An empty buffer with room for `units`.
    pub fn with_room(units: usize) -> Self {
        limit(units);
        Buf(vec![0; units.saturating_add(HEAD)].into_boxed_slice())
    }

    #[inline]
    pub fn len(&self) -> usize {
        match &*self.0 {
            [low, high, ..] => usize::from(*low) | usize::from(*high) << 16,
            _ => 0,
        }
    }

    fn set_len(&mut self, len: usize) {
        if let [low, high, ..] = &mut *self.0 {
            *low = len as u16;
            *high = (len >> 16) as u16;
        }
    }

    #[inline]
    pub fn units(&self) -> &[u16] {
        self.0.get(HEAD..HEAD + self.len()).unwrap_or(&[])
    }

    /// Makes room for `more` units after the last one. The room at least doubles when it grows.
    pub fn reserve(&mut self, more: usize) {
        let units = self.len().saturating_add(more);
        limit(units);
        let want = units.saturating_add(HEAD);
        if want > self.0.len() {
            self.grow(want);
        }
    }

    #[cold]
    #[inline(never)]
    fn grow(&mut self, want: usize) {
        let mut units = Vec::from(core::mem::take(&mut self.0));
        let room = want.max(2 * units.len());
        units.reserve_exact(room - units.len());
        units.resize(room, 0);
        self.0 = units.into_boxed_slice();
    }

    /// A buffer of the exact room for these units.
    pub fn of(units: &[u16]) -> Self {
        let mut all = Vec::with_capacity(HEAD + units.len());
        all.extend([units.len() as u16, (units.len() >> 16) as u16]);
        all.extend_from_slice(units);
        Buf(all.into_boxed_slice())
    }

    /// The places of `more` units after the last one, which count as written. The room for them was
    /// reserved.
    pub fn claim(&mut self, more: usize) -> &mut [u16] {
        let from = HEAD + self.len();
        self.set_len(from - HEAD + more);
        self.0.get_mut(from..from + more).unwrap_or(&mut [])
    }
}
