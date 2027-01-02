//! `replace` and `replaceAll` with string patterns.

use super::lent::Str;
use super::owned::Text;
use super::parts::Size;

/// The operands of a replacement.
#[derive(Clone, Copy)]
struct Replace<'a> {
    text: Str<'a>,
    pattern: Str<'a>,
    replacement: Str<'a>,
    /// Every match and not the first only.
    all: bool,
}

impl Replace<'_> {
    /// Gives the pieces of the result in order.
    #[inline(never)]
    fn pieces(self, emit: &mut dyn FnMut(Str)) {
        let (mut copied, mut from) = (0, 0);
        while let Some(at) = self.text.find(self.pattern, from) {
            emit(self.text.part(copied, at));
            self.expand(at, emit);
            copied = at + self.pattern.len();
            if !self.all {
                break;
            }
            // An empty pattern matches before every unit, also between the halves of a pair.
            from = copied.max(at + 1);
        }
        emit(self.text.rest(copied));
    }

    /// Gives the pieces of the replacement of the match at `at`. `$$`, `$&`, `` $` `` and `$'`
    /// stand for a dollar sign, the match, and the text before and after it. `$1` and `$<name>`
    /// have no meaning for a string pattern and stay as written.
    fn expand(self, at: usize, emit: &mut dyn FnMut(Str)) {
        const DOLLAR: Str = Str::lit("$");
        let mut rest = self.replacement;
        let mut from = 0;
        while let Some(dollar) = rest.find(DOLLAR, from) {
            let piece = match rest
                .get(dollar + 1)
                .and_then(|unit| u8::try_from(unit).ok())
            {
                Some(b'$') => DOLLAR,
                Some(b'&') => self.pattern,
                Some(b'`') => self.text.part(0, at),
                Some(b'\'') => self.text.rest(at + self.pattern.len()),
                _ => {
                    from = dollar + 1;
                    continue;
                }
            };
            emit(rest.part(0, dollar));
            emit(piece);
            rest = rest.rest(dollar + 2);
            from = 0;
        }
        emit(rest);
    }

    /// The result, in one allocation: the pieces are measured and then written.
    #[inline(never)]
    fn run(self) -> Text {
        let mut size = Size::NONE;
        self.pieces(&mut |piece| size = size.and(piece.size()));
        let mut out = Text::with_room(size);
        self.pieces(&mut |piece| out.push(piece));
        out
    }
}

/// `text.replace(pattern, replacement)`: replaces the first match.
pub fn replace(text: Str, pattern: Str, replacement: Str) -> Text {
    Replace {
        text,
        pattern,
        replacement,
        all: false,
    }
    .run()
}

/// `text.replaceAll(pattern, replacement)`. An empty pattern matches before every unit and at the
/// end.
pub fn replace_all(text: Str, pattern: Str, replacement: Str) -> Text {
    Replace {
        text,
        pattern,
        replacement,
        all: true,
    }
    .run()
}
