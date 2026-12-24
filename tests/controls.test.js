// The checks of the other tests can fail. Each case has the fault that a check looks for.

import assert from "node:assert/strict";
import test from "node:test";

import * as sdk from "../src/index.js";
import { checkNoToken, fails, MARKER } from "./support.js";

const FAULTS = {
  "the message": (error) => {
    error.message = `x ${MARKER}`;
  },
  "a field": (error) => {
    error.detail = MARKER;
  },
  "a field that a log does not show": (error) => {
    Object.defineProperty(error, "x", { value: MARKER, enumerable: false });
  },
  "a field with a symbol": (error) => {
    error[Symbol("x")] = MARKER;
  },
  "the name of a field": (error) => {
    error[MARKER] = 1;
  },
  "the stack": (error) => {
    error.stack += MARKER;
  },
  "a deep object": (error) => {
    error.x = { a: [{ b: new Map([["c", { d: MARKER }]]) }] };
  },
  "a buffer": (error) => {
    error.x = Buffer.from(MARKER);
  },
  "an object without the token": (error) => {
    error.x = {};
  },
  "a function": (error) => {
    error.x = () => MARKER;
  },
  "a cause": (error) => {
    error.cause = new Error(MARKER);
  },
  "a cause without the token": (error) => {
    error.cause = "x";
  },
};

test("the check of an error finds each fault", async () => {
  const errorWith = (change) => {
    const error = new sdk.RequestError("x", { operation: "query", status: 400 });
    change(error);
    return error;
  };
  checkNoToken(errorWith(() => {}));
  for (const [name, change] of Object.entries(FAULTS)) {
    const error = errorWith(change);
    assert.throws(() => checkNoToken(error), { code: "ERR_ASSERTION" }, name);
    const action = () => Promise.reject(error);
    await assert.rejects(fails(sdk.RequestError, action), { code: "ERR_ASSERTION" }, name);
  }
});

test("no error, another kind and another code are not a success", async () => {
  const error = new sdk.RequestError("x");
  const wrong = [
    [sdk.RequestError, () => {}],
    [sdk.AuthError, () => Promise.reject(error)],
    [sdk.RequestError, () => Promise.reject(error), "y"],
  ];
  for (const [Kind, action, code] of wrong) {
    await assert.rejects(fails(Kind, action, code), { code: "ERR_ASSERTION" });
  }
  assert.equal(await fails(sdk.RequestError, () => Promise.reject(error), "x"), error);
});
