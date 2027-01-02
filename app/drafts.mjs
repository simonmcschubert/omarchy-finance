// What is typed into a form and not saved yet, kept while the page is drawn
// again: typedIn() before, putBack() into the form drawn instead.

// What is in the fields of `form` that have a name, in their order, also in
// hidden and disabled ones: [{ name, value, checked (checkboxes only) }].
// before: an earlier typedIn(), kept for the fields that aren't there now.
export function typedIn(form, before = []) {
  const typed = [...form.elements].filter((el) => el.name)
    .map((el) => (el.type === "checkbox" ? { name: el.name, value: el.value, checked: el.checked } : { name: el.name, value: el.value }));
  return [...before.filter((old) => !typed.some((field) => isField(field, old))), ...typed];
}

// Checkboxes by name and value: several can share a name.
const isField = (a, b) => a.name === b.name && (a.checked === undefined) === (b.checked === undefined) && (a.checked === undefined || a.value === b.value);

// Puts typedIn()'s fields back into `form`, leaving out those it doesn't
// have. The form then hears of it as if it had been typed: a field that
// differs from how it was drawn gets its event, change for a choice or a
// checkbox and input for the rest, before the fields after it are put back
// (so a field that a choice fills in keeps what was typed), and at the end
// the form gets an input event, always.
// So what a form shows for its fields needs nothing but its own handlers.
export function putBack(form, typed) {
  const fields = [...form.elements].map((el) => ({ el, name: el.name, value: el.value, checked: el.type === "checkbox" ? el.checked : undefined }));
  for (const field of typed) {
    const el = fields.find((drawn) => isField(drawn, field))?.el;
    if (!el) continue;
    const key = field.checked === undefined ? "value" : "checked";
    if (el[key] === field[key]) continue;
    el[key] = field[key];
    el.dispatchEvent(new Event(el.tagName === "SELECT" || key === "checked" ? "change" : "input"));
  }
  form.dispatchEvent(new Event("input"));
}
