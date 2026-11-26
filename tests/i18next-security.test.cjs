const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

// Isolate the advisory payload: a regression must not corrupt the test runner.
test("i18next deep resource merges cannot corrupt inherited built-ins", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import i18next from "i18next";
    const instance = i18next.createInstance();
    await instance.init({
      lng: "en",
      fallbackLng: "en",
      resources: { en: { translation: { greeting: "Hello {{name}}", nested: { first: "one" } } } },
    });
    const builtins = ["hasOwnProperty", "toString", "valueOf"];
    const originals = builtins.map(key => Object.getOwnPropertyDescriptors(Object.prototype[key]));
    for (const key of builtins) {
      instance.addResourceBundle("en", "translation", {
        [key]: { call: "corrupted" },
      }, true, true);
    }
    builtins.forEach((key, i) => {
      assert.deepEqual(Object.getOwnPropertyDescriptors(Object.prototype[key]), originals[i]);
    });
    assert.equal(Object.prototype.hasOwnProperty.call({ safe: true }, "safe"), true);
    instance.addResourceBundle("en", "translation", { nested: { second: "two" } }, true, true);
    assert.equal(instance.t("nested.first"), "one");
    assert.equal(instance.t("nested.second"), "two");
    assert.equal(instance.t("greeting", { name: "Factory" }), "Hello Factory");
  `], { encoding: "utf8", timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
