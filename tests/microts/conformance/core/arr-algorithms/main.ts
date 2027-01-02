import { fill, idiv, type i32 } from "@pocketjs/framework/solid/std";

export function case_binary_search(): i32[] {
  const sorted: i32[] = [1, 3, 5, 7, 9, 11];
  const find = (wanted: i32): i32 => {
    let low: i32 = 0;
    let high: i32 = sorted.length - 1;
    while (low <= high) {
      const middle: i32 = idiv(low + high, 2);
      const value = sorted[middle]!;
      if (value === wanted) return middle;
      if (value < wanted) low = middle + 1;
      else high = middle - 1;
    }
    return -1;
  };
  return [find(1), find(7), find(11), find(4), find(100)];
}

export function case_sieve(): i32[] {
  const limit: i32 = 40;
  const composite: boolean[] = fill(limit, false);
  const primes: i32[] = [];
  for (let n: i32 = 2; n < limit; n++) {
    if (composite[n]!) continue;
    primes.push(n);
    for (let multiple: i32 = n * n; multiple < limit; multiple += n) composite[multiple] = true;
  }
  return primes;
}

export function case_insertion_sort(): i32[] {
  const values: i32[] = [5, 2, 9, 1, 5, 6];
  for (let i: i32 = 1; i < values.length; i++) {
    const value = values[i]!;
    let j: i32 = i - 1;
    while (j >= 0 && values[j]! > value) {
      values[j + 1] = values[j]!;
      j--;
    }
    values[j + 1] = value;
  }
  return values;
}

function quickSort(values: i32[], low: i32, high: i32): void {
  if (low >= high) return;
  const pivot = values[high]!;
  let boundary: i32 = low;
  for (let i: i32 = low; i < high; i++) {
    const value = values[i]!;
    if (value < pivot) {
      values[i] = values[boundary]!;
      values[boundary] = value;
      boundary++;
    }
  }
  values[high] = values[boundary]!;
  values[boundary] = pivot;
  quickSort(values, low, boundary - 1);
  quickSort(values, boundary + 1, high);
}

export function case_quick_sort(): i32[] {
  const values: i32[] = [7, -2, 7, 0, 13, 4, 1];
  quickSort(values, 0, values.length - 1);
  return values;
}

function mergeSort(values: readonly i32[]): i32[] {
  if (values.length < 2) return values.slice();
  const middle: i32 = values.length >> 1;
  const left = mergeSort(values.slice(0, middle));
  const right = mergeSort(values.slice(middle));
  const out: i32[] = [];
  let i: i32 = 0;
  let j: i32 = 0;
  while (i < left.length && j < right.length) {
    if (left[i]! <= right[j]!) out.push(left[i++]!);
    else out.push(right[j++]!);
  }
  return [...out, ...left.slice(i), ...right.slice(j)];
}

export function case_merge_sort(): i32[] {
  return mergeSort([38, 27, 43, 3, 9, 82, 10]);
}

export function case_matrix_product(): i32[][] {
  const a: i32[][] = [
    [1, 2],
    [3, 4],
  ];
  const b: i32[][] = [
    [0, 1],
    [1, 0],
  ];
  return a.map((row) => [0, 1].map((x) => row[0]! * b[0]![x]! + row[1]! * b[1]![x]!));
}

export function case_game_of_life(): string[] {
  const width: i32 = 5;
  const cells: boolean[] = [..."......#....#....#........"].map((cell) => cell === "#");
  const next = cells.map((alive, index) => {
    const x: i32 = index % width;
    const y: i32 = idiv(index, width);
    let neighbours: i32 = 0;
    for (let dy: i32 = -1; dy <= 1; dy++) {
      for (let dx: i32 = -1; dx <= 1; dx++) {
        const nx: i32 = x + dx;
        const ny: i32 = y + dy;
        if ((dx !== 0 || dy !== 0) && nx >= 0 && nx < width && ny >= 0 && ny < width && cells[ny * width + nx]!) neighbours++;
      }
    }
    return neighbours === 3 || (alive && neighbours === 2);
  });
  const out: string[] = [];
  for (let y: i32 = 0; y < width; y++) {
    out.push(next.slice(y * width, (y + 1) * width).map((alive) => (alive ? "#" : ".")).join(""));
  }
  return out;
}

export function case_ring_buffer(): i32[] {
  const ring: i32[] = fill(3, 0);
  let head: i32 = 0;
  for (let value: i32 = 1; value <= 7; value++) {
    ring[head] = value;
    head = (head + 1) % ring.length;
  }
  return [head, ...ring];
}

export function case_prefix_sums(): i32[] {
  const prefix: i32[] = [0];
  for (const value of [3, 1, 4, 1, 5]) prefix.push(prefix[prefix.length - 1]! + value);
  return prefix;
}

export function case_coin_change(): i32[] {
  const coins: i32[] = [1, 5, 12];
  const best: i32[] = [0];
  for (let amount: i32 = 1; amount <= 16; amount++) {
    let fewest: i32 = 1000;
    for (const coin of coins) if (coin <= amount) fewest = Math.min(fewest, best[amount - coin]! + 1);
    best.push(fewest);
  }
  return [best[10]!, best[15]!, best[16]!];
}
