const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");
const { translate } = require("../app/i18n");

// The real Settings pages. A row is what its builder was asked to draw.
function settingsPages(prefs, catalog) {
  const sent = [];
  const asked = [];
  const row = (kind) => (title, detail, _, props) => ({
    kind,
    title,
    detail: detail || "",
    ...props,
  });
  const page = vm.createContext({
    window: { addEventListener() {} },
    panel: { addEventListener() {} },
    fail: assert.fail,
    choices: (_, rows) => ({ rows }),
    $: () => ({ querySelector() {} }),
    h: () => ({
      value: "",
      replaceChildren(content) {
        this.content = content;
      },
    }),
    tr: (text, values) => translate("en", text, values),
    tip: (text) => ({ kind: "tip", title: text, detail: "" }),
    row: row("row"),
    opens: row("opens"),
    toggles: (title, detail, on, change, props) => ({
      ...row("toggles")(title, detail, on, props),
      on,
      change,
    }),
    sky: {
      invoke: (...args) => {
        asked.push(JSON.parse(JSON.stringify(args)));
        if (args[0] === "models") return Promise.resolve(catalog);
        return new Promise(() => {});
      },
      send: (...args) => sent.push(args),
    },
    saved: {
      platform: "linux",
      provider: "chatgpt",
      configured: true,
      model: "gpt-6.1-terra",
      voice: true,
      autoListen: false,
      language: "auto",
      languages: [],
      permissions: {},
      shortcutKeys: [],
      hears: "ai",
      deaf: false,
      hearers: [],
      ...prefs,
    },
  });
  for (const file of ["ai.js", "settings.js"])
    vm.runInContext(
      fs.readFileSync(path.join(__dirname, "../app", file), "utf8"),
      page,
    );
  vm.runInContext("var prefs = saved", page);
  const open = (name) =>
    vm.runInContext(`pages.${name}()`, page).filter((r) => r?.title);
  const models = () => vm.runInContext("pages.models()", page);
  return { open, sent, asked, models };
}

test("More models finds the displayed name and the server ID beyond the first 60 rows", async () => {
  const id = "anthropic/claude-haiku-5.5";
  const { models, asked } = settingsPages({ provider: "openrouter" }, [
    ...Array.from({ length: 60 }, (_, i) => ({ id: "other/" + i })),
    { id },
  ]);
  const [find, list] = models();
  await Promise.resolve();
  assert.equal(list.content.rows.length, 60);
  for (const query of [id, "Claude Haiku 5.5", "  HAIKU 5  "]) {
    find.value = query;
    find.oninput();
    assert.equal(list.content.rows?.length, 1, query);
    assert.equal(list.content.rows[0].title, "Claude Haiku 5.5");
    assert.equal(list.content.rows[0].value, id);
  }
  find.value = "something else";
  find.oninput();
  assert.equal(list.content.kind, "tip");
  assert.deepEqual(asked, [["settings"], ["models"]]);
});

const speech = (rows) =>
  rows.find((r) => r.title === "Turn speech into text on this computer");

test("the Voice page doesn't say ChatGPT hears you when the chosen model can't", () => {
  const { open } = settingsPages({
    deaf: true,
    hearers: ["gpt-6.9-nova", "gpt-6.3-astra"],
  });
  const rows = open("voice");
  assert.equal(speech(rows).detail, "Off. This ChatGPT model can’t hear you.");
  assert.equal(speech(rows).warn, true);
  // It names a model people know from the list of models.
  const other = rows.at(-1);
  assert.equal(other.title, "Choose another model");
  assert.equal(other.detail, "GPT-6.3 Astra can hear you");
  assert.equal(other["data-page"], "ai");
  // Nothing goes to ChatGPT then, so the page doesn't say so either.
  assert(!rows.some((r) => /ChatGPT until|hears you/.test(r.detail)));
  const voice = open("main").find((r) => r["data-page"] === "voice");
  assert.equal(voice.detail, "This ChatGPT model can’t hear you");
  assert.equal(voice.warn, true);
});

test("without a ChatGPT model that can hear, the Voice page offers only the switch", () => {
  const rows = settingsPages({ deaf: true }).open("voice");
  assert.equal(rows.at(-1), speech(rows));
});

test("a ChatGPT model that can hear keeps the Voice page as it was", () => {
  const { open, sent } = settingsPages({ hearers: ["gpt-6.1-terra"] });
  const rows = open("voice");
  assert.equal(speech(rows).detail, "Off. ChatGPT hears you directly.");
  assert(!speech(rows).warn);
  assert.equal(rows.at(-1), speech(rows));
  assert.deepEqual(sent, []);
});

test("the Voice page asks ChatGPT only while the answer matters and isn't known", () => {
  // Starting the connector is enough. It reads which models can hear.
  const { open, sent } = settingsPages({ deaf: null });
  const rows = open("voice");
  assert.equal(speech(rows).detail, "Off. ChatGPT hears you directly.");
  assert.deepEqual(sent, [["warm"]]);
  for (const prefs of [
    { deaf: null, voice: false },
    { hears: "here" },
    { provider: "google", hears: "here" },
    { provider: "gemini" },
  ]) {
    const { open, sent } = settingsPages(prefs);
    open("voice");
    assert.deepEqual(sent, [], JSON.stringify(prefs));
  }
});

test("turning a live conversation on or off keeps both models somebody chose", () => {
  const models = {
    openai: "gpt-6.2-sol",
    api: "gpt-realtime-2.1",
    google: "gemini-4-neon",
    gemini: "gemini-3.8-live",
    openrouter: "x/some-model",
    routerlive: "google/gemini-3.8-live",
  };
  for (const [provider, on, next] of [
    ["openai", true, "api"],
    ["api", false, "openai"],
    ["google", true, "gemini"],
    ["gemini", false, "google"],
    ["openrouter", true, "routerlive"],
    ["routerlive", false, "openrouter"],
  ]) {
    const { open, asked } = settingsPages({
      provider,
      model: models[provider],
      models,
      credentials: {},
    });
    const row = open("ai").find((r) => r.title === "Live conversation");
    assert.equal(row.on, !on);
    row.change(on);
    assert.deepEqual(asked.at(-1), [
      "connect",
      { connection: next, model: models[next] },
    ]);
  }
});
