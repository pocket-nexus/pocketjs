// A function may take an object, change it and return it.
import type { i32 } from "@pocketjs/framework/solid/std";

interface Query {
  table: string;
  filters: string[];
  limit?: i32;
}

const from = (table: string): Query => ({ table, filters: [] });

function where(query: Query, filter: string): Query {
  query.filters.push(filter);
  return query;
}

function take(query: Query, limit: i32): Query {
  query.limit = limit;
  return query;
}

export function case_result_assigned_back(): Query {
  let query = from("users");
  query = where(query, "a > 1");
  query = where(query, "b < 2");
  query = take(query, 10);
  return query;
}

export function case_result_under_a_new_name(): Query {
  const query = from("users");
  const limited = take(query, 3);
  return limited;
}

export function case_result_ignored(): Query {
  const query = from("items");
  where(query, "x");
  take(query, 1);
  return query;
}

export function case_result_returned(): Query {
  const build = (): Query => {
    const query = from("rows");
    return where(query, "y");
  };
  return build();
}

function push(values: i32[], value: i32): i32[] {
  values.push(value);
  return values;
}

export function case_array(): i32[] {
  let values: i32[] = [];
  for (let i: i32 = 0; i < 3; i++) values = push(values, i);
  return values;
}

export function case_reduce(): Query {
  const filters: string[] = ["p", "q"];
  return filters.reduce((query, filter) => where(query, filter), from("all"));
}
