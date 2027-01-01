//! The host commands of the core language.

/// What a generated program asks of its host. The generated `App<H>` owns the host, and a
/// function that uses it receives a reference.
pub trait Host {
    /// `console.log(...)`: the operands as text, separated by one space.
    fn log(&mut self, message: &str);

    /// `Math.random()`: a number in `[0, 1)`.
    fn random(&mut self) -> f64;

    /// The clock of the program in milliseconds.
    fn now(&self) -> f64;
}
