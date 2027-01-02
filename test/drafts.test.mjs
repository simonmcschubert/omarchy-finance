// What is typed and not saved yet, across a redraw (app/drafts.mjs).
// Run: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { putBack, typedIn } from "../app/drafts.mjs";

// A form as far as drafts.mjs needs one: fields that are [name, value], with
// how they differ from a text field.
function form(...fields) {
  const elements = fields.map(([name, value, props = {}]) => Object.assign(new EventTarget(), { name, value, tagName: "INPUT", type: "text", ...props }));
  const made = Object.assign(new EventTarget(), { elements, heard: [] });
  for (const el of elements) el.addEventListener("change", () => made.heard.push(el.name));
  made.addEventListener("input", () => made.heard.push("input"));
  made.field = (name, value = null) => elements.find((el) => el.name === name && (value === null || el.value === value));
  return made;
}
const select = { tagName: "SELECT", type: "select-one" };
const box = (checked) => ({ type: "checkbox", checked });

test("what was typed comes back, also in hidden and disabled fields", () => {
  const typed = typedIn(form(["name", "Rent"], ["", "unnamed"], ["age", "67", { hidden: true, disabled: true }]));
  const drawn = form(["name", ""], ["age", ""], ["new", "stays"]);
  putBack(drawn, [...typed, { name: "gone", value: "1" }]);
  assert.deepEqual(drawn.elements.map((el) => el.value), ["Rent", "67", "stays"]);
  assert.deepEqual(drawn.heard, ["input"]);
});

test("a form works out its lines also when nothing was typed", () => {
  const drawn = form(["points", "30"]);
  putBack(drawn, []);
  assert.deepEqual(drawn.heard, ["input"]);
});

test("choices and checkboxes that differ from how they were drawn are heard, others not", () => {
  const typed = typedIn(form(["from", "age", select], ["until", "none", select], ["different", "on", box(true)], ["essential", "on", box(false)], ["month", "01/2028"]));
  const drawn = form(["from", "none", select], ["until", "none", select], ["different", "on", box(false)], ["essential", "on", box(false)], ["month", ""]);
  putBack(drawn, typed);
  assert.deepEqual(drawn.heard, ["from", "different", "input"]);
  assert.equal(drawn.field("different").checked, true);
});

test("checkboxes that share a name are told apart by their value", () => {
  const typed = typedIn(form(["stops", "rent", box(false)], ["stops", "power", box(true)]));
  const drawn = form(["stops", "power", box(false)], ["stops", "rent", box(true)], ["stops", "new", box(true)]);
  putBack(drawn, typed);
  assert.deepEqual(["rent", "power", "new"].map((id) => drawn.field("stops", id).checked), [false, true, true]);
});

test("a field that a choice fills in keeps what was typed", () => {
  const typed = typedIn(form(["mode", "One total", select], ["amount", "500"]));
  const drawn = form(["mode", "Itemized", select], ["amount", ""]);
  drawn.field("mode").addEventListener("change", () => { drawn.field("amount").value = "the sum of the costs"; });
  putBack(drawn, typed);
  assert.equal(drawn.field("amount").value, "500");
});

test("fields that were switched out keep what was typed before", () => {
  const regular = typedIn(form(["amount", "900"], ["note", "old"]));
  const pension = typedIn(form(["points", "30"], ["note", "new"]), regular);
  const back = form(["amount", ""], ["note", ""]);
  putBack(back, pension);
  assert.deepEqual(back.elements.map((el) => el.value), ["900", "new"]);
});

test("a text field checks what is put back, as a month field does when it is typed", () => {
  const drawn = form(["month", "01/2027"], ["price", "5"]);
  const checked = [];
  for (const el of drawn.elements) el.addEventListener("input", () => checked.push(el.value));
  putBack(drawn, typedIn(form(["month", "13/2026"], ["price", "5"])));
  assert.deepEqual(checked, ["13/2026"]);
});
