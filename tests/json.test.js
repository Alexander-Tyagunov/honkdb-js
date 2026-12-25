// The check of JSON before the parser of Node.js gets it.

import assert from "node:assert/strict";
import test from "node:test";

import { ProtocolError } from "../src/index.js";
import { MAX_DEPTH, problemOf, readJson, readSources, writeJson } from "../src/json.js";
import { chanceOf } from "./support.js";

const MAX_VALUES = 2_000_000;
const ROUNDS = Number(process.env.LOBSTER_ROUNDS ?? 20_000);

/** Counts commas, and lists with objects, from the parsed value. */
function count(value) {
  if (value === null || typeof value !== "object") return [0, 0];
  const parts = Object.values(value).map(count);
  const commas = Math.max(parts.length - 1, 0) + parts.reduce((sum, [one]) => sum + one, 0);
  return [commas, 1 + parts.reduce((sum, [, one]) => sum + one, 0)];
}

test("the counts agree with a full parse, also for broken JSON", () => {
  const { next, pick } = chanceOf(4);
  const pieces = ['\\"', "\\\\", "\n", "\u2028", ...'"\\[]{},:aé'];
  const text = () => Array.from({ length: next(8) }, () => pick(pieces)).join("");
  const make = (level) => {
    const kind = level ? next(4) : 0;
    if (kind === 1) return Array.from({ length: next(5) }, () => make(level - 1));
    if (kind === 2) {
      // The number makes each name different.
      const member = (_, at) => [`${at}x${text()}`, make(level - 1)];
      return Object.fromEntries(Array.from({ length: next(5) }, member));
    }
    return pick([null, 7, text(), text(), text()]);
  };
  const outcome = (read) => {
    try {
      return JSON.stringify(read());
    } catch (error) {
      return error instanceof ProtocolError ? error.code : "invalid_answer";
    }
  };
  const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (let round = 0; round < ROUNDS; round += 1) {
    const data = Buffer.from(JSON.stringify(make(5), null, next(2)));
    const [commas, containers] = count(JSON.parse(data.toString()));
    const most = pick([1, 4, 8, 40, commas, commas + 1, containers * 4]) || 1;
    const isLarge = commas >= most || containers > Math.max(Math.floor(most / 4), 1);
    const found = problemOf(data, most);
    assert.equal(found === "values" || found === "containers", isLarge, data.toString());
    if (!isLarge) assert.equal(found, null, data.toString());
    // A cut or changed text gives an error of this package, or the value of the parser.
    const broken = Buffer.from(data.subarray(0, next(data.length + 1)));
    if (broken.length && next(2)) broken[next(broken.length)] = pick([...Buffer.from('"\\[]{},:')]);
    const mine = outcome(() => readJson(broken, MAX_VALUES, () => true));
    const other = outcome(() => JSON.parse(strict.decode(broken)));
    assert.equal(mine, other, broken.toString("latin1"));
  }
});

test("a text ends at the right quote", () => {
  const good = ['""', String.raw`"\\"`, String.raw`"\""`, String.raw`"\\\""`, '"[{,:"', '"é😀"'];
  for (const one of good) {
    for (const text of [one, `[${one},[]]`, `{${one}:1}`, `{"n":${one},"m":${one}}`]) {
      const data = Buffer.from(text);
      assert.equal(problemOf(data, MAX_VALUES), null, text);
      // Without its last bytes, the text or a list has no end.
      for (let size = 1; size < data.length; size += 1) {
        assert.equal(problemOf(data.subarray(0, size), MAX_VALUES), "form", `${size} of ${text}`);
      }
    }
  }
  const wrong = ['"', '"\\', '"\\"', '["]', '["a]', '"a"]', '{"a":"}', '{"\\x":1}'];
  for (const text of wrong) {
    assert.equal(problemOf(Buffer.from(text), MAX_VALUES), "form", text);
  }
});

test("a repeated name is found in any form", () => {
  const names = ['"a"', String.raw`"\u0061"`, '"b"', String.raw`"\""`, String.raw`"\u0022"`];
  const place = (text) => {
    const places = [];
    assert.equal(problemOf(Buffer.from(text), MAX_VALUES, places), null, text);
    return places;
  };
  for (const [one, other, isSame] of [
    [names[0], names[0], true],
    [names[0], names[1], true],
    [names[3], names[4], true],
    [names[0], names[2], false],
    ['"é"', String.raw`"\u00e9"`, true],
  ]) {
    assert.deepEqual(place(`[1,{"k":{${one}:"a",${other}:"b"}}]`), isSame ? [[1, "k"]] : []);
  }
  // The same text as a value, or in another object, is not a repeated name.
  assert.deepEqual(place('[{"a":"a"},{"a":["a","a"],"b":"a"}]'), []);
});

test("the depth has a limit", () => {
  const nested = (depth) => Buffer.from("[".repeat(depth) + "]".repeat(depth));
  assert.equal(problemOf(nested(MAX_DEPTH), MAX_VALUES), null);
  assert.equal(problemOf(nested(MAX_DEPTH + 1), MAX_VALUES), "depth");
});

test("the number of values has a limit", () => {
  // The list around them also counts.
  const lists = MAX_VALUES / 4 - 1;
  const kinds = [
    ["0", MAX_VALUES, /values .*limit 2,000,000.*maxValues/],
    ["[]", lists, /lists and objects .*limit 500,000.*maxValues/],
    ["{}", lists, /lists and objects .*limit 500,000.*maxValues/],
  ];
  for (const [one, most, message] of kinds) {
    const list = (size) => Buffer.from(`[${Array(size).fill(one).join()}]`);
    assert.equal(readJson(list(most), MAX_VALUES).length, most);
    const expected = { code: "answer_too_large", message };
    assert.throws(() => readJson(list(most + 1), MAX_VALUES), expected);
    assert.equal(readJson(list(most + 1), MAX_VALUES + 4).length, most + 1);
  }
  // Commas and brackets in a text are not values.
  const text = ', [ { \\ " '.repeat(MAX_VALUES / 2);
  assert.deepEqual(readJson(Buffer.from(JSON.stringify([text, "\\"])), MAX_VALUES), [text, "\\"]);
});

test("a value goes back as the same text", () => {
  const texts = ["1.50E+0", "-0.0", String.raw`"\u0041\/"`, "true", "null", "1e400"];
  const read = readSources(Buffer.from(`{"rows":[[${texts.join(" , ")}]]}`));
  assert.equal(writeJson("edit", read).toString(), `{"rows":[[${texts.join()}]]}`);
});
