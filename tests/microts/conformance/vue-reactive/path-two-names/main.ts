// A local that names a part of the state and the path from the root are one dependency and one storage.
import { ref, watchEffect } from "vue";
import type { i32 } from "@pocketjs/framework/vue-vapor/std";

interface Shelf {
  title: string;
  books: { pages: i32 }[];
}

const shelf = ref<Shelf>({ title: "a", books: [{ pages: 1 }, { pages: 2 }] });
watchEffect(() => {
  const { books } = shelf.value;
  const first = books[0];
  console.log("first", first?.pages);
});

export function case_write_through_a_local(): i32 {
  const book = shelf.value.books[0]!;
  book.pages = 100;
  book.pages += 1;
  return shelf.value.books[0]!.pages;
}

export function case_write_through_a_found_element(): i32 {
  const book = shelf.value.books.find((candidate) => candidate.pages > 100);
  if (book) book.pages = 7;
  return shelf.value.books[0]!.pages;
}

export function case_local_sees_the_write(): i32[] {
  const book = shelf.value.books[0]!;
  const before = book.pages;
  shelf.value.books[0]!.pages = 8;
  return [before, book.pages];
}

export function case_local_array_grows(): i32 {
  const { books } = shelf.value;
  shelf.value.books.push({ pages: 3 });
  return books.length;
}
