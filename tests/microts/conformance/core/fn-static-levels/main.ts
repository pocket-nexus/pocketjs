// A function given to a parameter makes an instance of the callee. Each level below hands two
// functions down that call the one it was given.
import type { i32 } from "@pocketjs/framework/solid/std";

type Get = () => i32;

const read = (get: Get): i32 => get();

// Two functions per call of each level: the instances of a function double per level.
const two1 = (get: Get): i32 => read(() => get() + 1) + read(() => get() * 2);
const two2 = (get: Get): i32 => two1(() => get() + 1) + two1(() => get() * 2);
const two3 = (get: Get): i32 => two2(() => get() + 1) + two2(() => get() * 2);
const two4 = (get: Get): i32 => two3(() => get() + 1) + two3(() => get() * 2);
const two5 = (get: Get): i32 => two4(() => get() + 1) + two4(() => get() * 2);
const two6 = (get: Get): i32 => two5(() => get() + 1) + two5(() => get() * 2);

export function case_doubled_per_level(): i32 {
  return two6(() => 1);
}

// Two functions of one call capture the same two: each level has one instance.
const sum = (left: Get, right: Get): i32 => left() * 10 + right();
const both1 = (left: Get, right: Get): i32 => sum(() => left() + right(), () => left() - right());
const both2 = (left: Get, right: Get): i32 => both1(() => left() + right(), () => left() - right());
const both3 = (left: Get, right: Get): i32 => both2(() => left() + right(), () => left() - right());
const both4 = (left: Get, right: Get): i32 => both3(() => left() + right(), () => left() - right());
const both5 = (left: Get, right: Get): i32 => both4(() => left() + right(), () => left() - right());
const both6 = (left: Get, right: Get): i32 => both5(() => left() + right(), () => left() - right());
const both7 = (left: Get, right: Get): i32 => both6(() => left() + right(), () => left() - right());
const both8 = (left: Get, right: Get): i32 => both7(() => left() + right(), () => left() - right());
const both9 = (left: Get, right: Get): i32 => both8(() => left() + right(), () => left() - right());
const both10 = (left: Get, right: Get): i32 => both9(() => left() + right(), () => left() - right());

export function case_shared_captures(): i32 {
  let calls: i32 = 0;
  const value = both10(
    () => {
      calls++;
      return 3;
    },
    () => 1,
  );
  return value + calls;
}

// A function in an object is a value, which makes no instance.
interface Step {
  readonly get: Get;
}

const readStep = (step: Step): i32 => step.get();
const step1 = (step: Step): i32 => readStep({ get: () => step.get() + 1 }) + readStep({ get: () => step.get() + 2 });
const step2 = (step: Step): i32 => step1({ get: () => step.get() + 1 }) + step1({ get: () => step.get() + 2 });
const step3 = (step: Step): i32 => step2({ get: () => step.get() + 1 }) + step2({ get: () => step.get() + 2 });
const step4 = (step: Step): i32 => step3({ get: () => step.get() + 1 }) + step3({ get: () => step.get() + 2 });
const step5 = (step: Step): i32 => step4({ get: () => step.get() + 1 }) + step4({ get: () => step.get() + 2 });
const step6 = (step: Step): i32 => step5({ get: () => step.get() + 1 }) + step5({ get: () => step.get() + 2 });
const step7 = (step: Step): i32 => step6({ get: () => step.get() + 1 }) + step6({ get: () => step.get() + 2 });
const step8 = (step: Step): i32 => step7({ get: () => step.get() + 1 }) + step7({ get: () => step.get() + 2 });
const step9 = (step: Step): i32 => step8({ get: () => step.get() + 1 }) + step8({ get: () => step.get() + 2 });
const step10 = (step: Step): i32 => step9({ get: () => step.get() + 1 }) + step9({ get: () => step.get() + 2 });
const step11 = (step: Step): i32 => step10({ get: () => step.get() + 1 }) + step10({ get: () => step.get() + 2 });

export function case_stored_in_an_object(): i32 {
  return step11({ get: () => 1 });
}
