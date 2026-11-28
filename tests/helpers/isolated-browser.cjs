// Dependency-free Chromium CDP driver for isolated browser tests.
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");

exports.openBrowser = async function (origin, width, height) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "attendance-browser-"));
  const chrome = spawn(process.env.CHROMIUM_PATH || execFileSync("which", ["chromium"], { encoding: "utf8" }).trim(),
    ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-background-networking",
      "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"], detached: true });
  let ws, session, serial = 0;
  const pending = new Map(), errors = [], blocked = [], completed = [], responses = new Map();
  const send = (method, params = {}, browser = false) => new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); } });
    ws.send(JSON.stringify({ id, method, params, ...(!browser && session ? { sessionId: session } : {}) }));
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    ws?.close();
    // Chromium's profile writers are children, not just the launcher process.
    try { process.kill(-chrome.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    await new Promise(resolve => chrome.exitCode !== null ? resolve() : chrome.once("exit", resolve));
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  try {
    const address = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("Chromium startup timeout")), 15000);
      chrome.stderr.on("data", chunk => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      chrome.once("error", error => { clearTimeout(timer); reject(error); });
    });
    ws = new WebSocket(address);
    await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
    ws.on("message", raw => {
      const event = JSON.parse(String(raw));
      if (event.id) {
        const handler = pending.get(event.id);
        if (!handler) return;
        pending.delete(event.id);
        if (event.error) handler.reject(new Error(event.error.message)); else handler.resolve(event.result);
      } else if (event.method === "Runtime.exceptionThrown") {
        errors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
      } else if (event.method === "Network.responseReceived") {
        responses.set(event.params.requestId, event.params.response);
      } else if (event.method === "Network.loadingFinished") {
        const response = responses.get(event.params.requestId);
        if (response) { completed.push(response); responses.delete(event.params.requestId); }
      } else if (event.method === "Fetch.requestPaused") {
        const { requestId, request } = event.params;
        // No real app server, provider, analytics, remote font, or other external HTTP is reachable.
        const local = request.url.startsWith(`${origin}/`);
        if (!local) blocked.push(request.url);
        send(local ? "Fetch.continueRequest" : "Fetch.failRequest",
          local ? { requestId } : { requestId, errorReason: "BlockedByClient" }).catch(error => {
          // Navigation can cancel a paused request before continueRequest arrives.
          // This protocol race is not a JavaScript exception in the tested UI.
          if (!closed && error.message !== "Invalid InterceptionId.") errors.push(error.message);
        });
      }
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" }, true);
    session = (await send("Target.attachToTarget", { targetId, flatten: true }, true)).sessionId;
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || expression);
      return result.result.value;
    };
    const wait = async expression => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (await evaluate(expression)) return;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error(`Timed out: ${expression}\n${await evaluate("document.body.innerText.slice(-2500)")}\n${errors.join("\n")}`);
    };
    const click = async selector => {
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center",inline:"center"})`);
      const point = await evaluate(`(()=>{
        const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
        if(e.disabled||!e.contains(document.elementFromPoint(x,y)))throw Error("Button not reachable: "+${JSON.stringify(selector)});
        return {x,y};
      })()`);
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
    };
    const fill = async (selector, value) => {
      await click(selector);
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65 });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", windowsVirtualKeyCode: 8 });
      if (value) await send("Input.insertText", { text: value });
    };
    // Native date controls do not accept Input.insertText consistently across Chromium versions.
    const date = (selector, value) => evaluate(`(()=>{
      const e=document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,${JSON.stringify(value)});
      e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));
    })()`);
    return { send, evaluate, wait, click, fill, date, errors, blocked, completed, close,
      navigate: url => send("Page.navigate", { url }) };
  } catch (error) { await close(); throw error; }
};
