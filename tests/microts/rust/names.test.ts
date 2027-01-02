import { describe, expect, test } from "bun:test";
import {
  camelCase, ident, isIdent, isPathSegment, NameScope, screamingCase, snakeCase,
} from "../../../microts/compiler/backend/rust/names.ts";

const table = (convert: (name: string) => string, rows: Record<string, string>): void => {
  for (const [name, expected] of Object.entries(rows)) {
    test(`${name || "(empty)"} -> ${expected}`, () => {
      expect(convert(name)).toBe(expected);
      expect(isIdent(convert(name))).toBe(true);
    });
  }
};

describe("ident", () => {
  table(ident, {
    plain: "plain",
    rowCount: "rowCount",
    type: "r#type",
    try: "r#try",
    gen: "r#gen",
    self: "self_",
    Self: "Self_",
    crate: "crate_",
    super: "super_",
    "2d": "_2d",
    $el: "_el",
    "row-count": "row_count",
    "": "__",
    _: "__",
    _x: "_x",
    "变": "u53d8",
    "😀": "u1f600",
  });
});

describe("snakeCase", () => {
  table(snakeCase, {
    rowCount: "row_count",
    HTTPServer: "http_server",
    useHTTP2: "use_http2",
    "row-item": "row_item",
    _unused: "_unused",
    Type: "r#type",
    X: "x",
    already_snake: "already_snake",
    "3dView": "_3d_view",
  });
});

describe("camelCase", () => {
  table(camelCase, {
    rowCount: "RowCount",
    "row-item": "RowItem",
    HTTPServer: "HttpServer",
    self: "Self_",
    v1_2: "V1_2",
    "2d": "_2d",
  });
});

describe("screamingCase", () => {
  table(screamingCase, { rowCount: "ROW_COUNT", "2d": "_2D", type: "TYPE" });
});

test("isIdent and isPathSegment accept Rust spellings only", () => {
  for (const good of ["a", "_a", "r#type", "__"]) expect(isIdent(good)).toBe(true);
  for (const bad of ["", "_", "1a", "type", "self", "r#self", "a b", "a::b", "r#", "é"]) {
    expect(isIdent(bad)).toBe(false);
  }
  for (const root of ["self", "Self", "super", "crate"]) expect(isPathSegment(root)).toBe(true);
});

test("NameScope numbers repeated names in request order", () => {
  const scope = new NameScope();
  expect(["row", "row", "row_3", "row", "r#type", "r#type"].map((name) => scope.unique(name))).toEqual([
    "row", "row_2", "row_3", "row_4", "r#type", "type_2",
  ]);
  expect(() => scope.unique("type")).toThrow("not a Rust identifier");
});

test("NameScope puts one underscore before the number, also after a name that ends with one", () => {
  const scope = new NameScope();
  expect(["self_", "self_", "self_2", "self_"].map((name) => scope.unique(name))).toEqual(["self_", "self_2", "self_2_2", "self_3"]);
});

test("NameScope treats the raw and the plain spelling as one identifier", () => {
  const scope = new NameScope();
  expect(["row", "r#row", "r#col", "col"].map((name) => scope.unique(name))).toEqual(["row", "row_2", "r#col", "col_2"]);
});
