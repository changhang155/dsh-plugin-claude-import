// Tests for lib/client.js — the browser half, loaded the way the module system
// loads it: capture the __ModuleLoader__ registration, then build the module
// with a stubbed require. No DOM and no peers needed.

import { test } from "node:test";
import assert from "node:assert/strict";

let registration;
globalThis.window = {
  __ModuleLoader__: {
    load(entry) {
      registration = entry;
    },
  },
};

await import("../lib/client.js");

function stubs(spec) {
  if (spec === "react") {
    return {
      createElement: () => null,
      useState: () => [undefined, () => {}],
      useRef: () => ({ current: undefined }),
    };
  }
  if (spec === "@deepseek-ai/dsh-client-ui-primitives") {
    // Deliberately empty: the icon must be optional, not a hard dependency.
    return {};
  }
  throw new Error(`unexpected require("${spec}") — add a stub`);
}

function load() {
  assert.ok(registration, "the bundle must register itself with __ModuleLoader__");
  assert.equal(registration.id, "dsh-plugin-claude-import");
  return registration.factory(stubs);
}

function loadWith(React) {
  return registration.factory((spec) => {
    if (spec === "react") return React;
    if (spec === "@deepseek-ai/dsh-client-ui-primitives") return {};
    throw new Error("unexpected " + spec);
  });
}

test("the bundle registers under the package name", () => {
  const mod = load();
  assert.equal(typeof mod.apply, "function");
});

test("the client half injects only the slot service it needs to register", () => {
  const mod = load();
  assert.deepEqual([...mod.inject], ["slots"]);
});

test("en and zh dictionaries cover exactly the same keys", () => {
  const { MESSAGES } = load();
  assert.deepEqual(Object.keys(MESSAGES.en).sort(), Object.keys(MESSAGES.zh).sort());
});

test("every message is non-empty in both languages", () => {
  const { MESSAGES } = load();
  for (const lang of ["en", "zh"]) {
    for (const [key, value] of Object.entries(MESSAGES[lang])) {
      assert.equal(typeof value, "string", `${lang}.${key} must be a string`);
      assert.ok(value.trim().length > 0, `${lang}.${key} must not be empty`);
    }
  }
});

test("the agent prompt keeps its placeholders in both languages", () => {
  const { MESSAGES } = load();
  assert.match(MESSAGES.en.prompt, /\{target\}/);
  assert.match(MESSAGES.zh.prompt, /\{target\}/);
  assert.ok(MESSAGES.en.sent && MESSAGES.zh.sent, "the acknowledgement copy must exist in both");
});

test("the slot component renders without the icon export", () => {
  const React = {
    createElement: (type) => ({ type }),
    useState: () => [false, () => {}],
    useRef: () => ({ current: false }),
  };
  const mod = loadWith(React);
  const node = mod.ClaudeImportAction({});
  // The outer div must exist even when the icon is unavailable.
  assert.ok(node, "the action component must return an element");
});

test("a missing icon package does not break module load", () => {
  const mod = registration.factory((spec) => {
    if (spec === "react") return { createElement: () => null, useState: () => [false, () => {}], useRef: () => ({ current: false }) };
    if (spec === "@deepseek-ai/dsh-client-ui-primitives") throw new Error("not materialized");
    throw new Error("unexpected " + spec);
  });
  assert.equal(typeof mod.apply, "function");
});
