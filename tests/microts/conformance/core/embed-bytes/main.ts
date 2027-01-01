import { embedBytes, i32, type u8 } from "@pocketjs/framework/solid/std";

// @native-only: the guest function throws, because the compiler reads the file; native value [77,84,2,0,255]
export function case_contents(): u8[] {
  return embedBytes("./data.bin");
}

// @native-only: the guest function throws, because the compiler reads the file; native value 418
export function case_sum(): i32 {
  const data: u8[] = embedBytes("./data.bin");
  let sum: i32 = 0;
  for (const byte of data) sum += i32(byte);
  return sum;
}
