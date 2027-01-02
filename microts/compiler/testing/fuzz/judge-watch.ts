// A thread of the judging process that ends the process when its parent is gone. The main
// thread can be in a compilation that does not end and cannot see that nobody waits for it.

const POLL_MS = 500;
const parent = process.ppid;

setInterval(() => {
  if (process.ppid !== parent) process.kill(process.pid, "SIGKILL");
}, POLL_MS);
