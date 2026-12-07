"use strict";

const upstream = require("glob");

// Legacy archiver-utils uses .sync(); rimraf and test-exclude use callbacks.
// All traversal, pattern parsing and ignore handling stay in patched upstream.
function glob(pattern, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  const result = upstream.glob(pattern, options || {});
  if (typeof callback === "function") {
    result.then(files => callback(null, files), error => callback(error));
  }
  return result;
}

Object.assign(glob, upstream);
glob.glob = glob;
glob.sync = upstream.globSync;

module.exports = glob;
