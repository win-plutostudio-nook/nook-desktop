import { test } from "node:test";
import assert from "node:assert/strict";
import {
  add,
  brief,
  escape,
  finished,
  hide,
  moved,
  parse,
  plain,
  receive,
  remove,
  toggle,
  unhide,
  visible,
} from "../src/checklist";
import { note } from "../src/model";

const rows = (body: string) => [...parse(body).known.values()];
const clear = (body: string) => remove(body, finished(parse(body).rows));

test("only real rows are found, and a toggle changes one character", () => {
  const body = [
    "# Shop",
    "",
    "- [ ] milk",
    "  - [ ] oat",
    "  - [X] soy",
    "* plain",
    "",
    "```",
    "- [ ] code",
    "```",
    "",
    "    - [ ] indented",
    "",
    "> 1. [ ] quoted",
    "",
    "\\- [ ] escaped",
    "",
    "- [x](https://a.b) link",
    "- [ ] `[ ]` **bold** 中文",
  ].join("\n");
  assert.deepEqual(
    rows(body).map((r) => r.text),
    ["milk", "oat", "soy", "quoted", "[ ] bold 中文"],
  );
  for (const row of rows(body)) {
    const next = toggle(body, row);
    assert.equal(next.length, body.length);
    assert.equal([...body].filter((c, i) => c !== next[i]).length, 1);
    const after = rows(next).filter((r, i) => r.done !== rows(body)[i].done);
    assert.deepEqual(
      after.map((r) => r.text),
      [row.text],
    );
    assert.equal(
      toggle(
        next,
        rows(next).find((r) => r.at === row.at)!,
      ).toLowerCase(),
      body.toLowerCase(),
    );
  }
  const crlf = "a\r\n\r\n- [ ] b\r\n- [ ] c\r\n";
  assert.equal(toggle(crlf, rows(crlf)[1]), "a\r\n\r\n- [ ] b\r\n- [x] c\r\n");
});

test("rows are added where the list is", () => {
  assert.equal(add("", ["a", "b"]), "- [ ] a\n- [ ] b");
  assert.equal(add("Hi\n", ["a"]), "Hi\n\n- [ ] a");
  assert.equal(
    add("- [ ] a\n  - [ ] in\n\nafter", ["b"]),
    "- [ ] a\n  - [ ] in\n- [ ] b\n\nafter",
  );
  assert.equal(add("9. [ ] a", ["b", "c"]), "9. [ ] a\n10. [ ] b\n11. [ ] c");
  const two = "- [ ] a\n\n## More\n\n- [ ] b";
  assert.equal(add(two, ["c"], 0), "- [ ] a\n- [ ] c\n\n## More\n\n- [ ] b");
  // Neighbouring structure is left as it was.
  assert.equal(add("- one\n- two", ["a"]), "- one\n- two\n\n* [ ] a");
  for (const open of ["```\ncode", "~~~~\ncode", "<!-- note", "<script>"]) {
    const next = add(open, ["a"]);
    assert.equal(rows(next).length, 1, open);
    assert.ok(next.includes(open));
  }
  const fenced = "- [ ] a\n  ```\n  code";
  assert.equal(rows(add(fenced, ["b"])).length, 2);
});

test("clearing keeps open rows and the rest of the note", () => {
  assert.equal(
    clear("Top\n\n- [x] a\n- [ ] b\n- [x] c\n\nEnd"),
    "Top\n\n- [ ] b\n\nEnd",
  );
  assert.equal(clear("Top\n\n- [x] a\n\nEnd"), "Top\n\nEnd");
  assert.equal(clear("- [x] a\n  - [ ] b\n  - [x] c"), "- [x] a\n  - [ ] b");
  assert.equal(clear("- [x] a\n  more\n  - [x] b\n- [ ] c"), "- [ ] c");
  assert.equal(
    clear("Buy:\n1. [x] a\n2. [ ] b\n3. [ ] c"),
    "Buy:\n1. [ ] b\n2. [ ] c",
  );
  assert.equal(clear("```\n- [x] a\n```"), "```\n- [x] a\n```");
  assert.equal(clear("- [x] a"), "");
  assert.deepEqual(
    rows(clear("- [x] a\n\n- [ ] b\n\n- [x] c\n\n- [ ] d")).map((r) => r.text),
    ["b", "d"],
  );
});

test("a moved row stays in the note, out of sight, and comes back as it was", () => {
  const n = note("- [ ] **milk** 2L\n  - [ ] oat\n- [ ] eggs");
  const [milk] = parse(n.body).rows;
  assert.equal(brief(milk), "milk 2L (oat)");
  assert.equal(milk.body, "- [ ] oat");
  const body = hide(n.body, milk, "daily", "abc-1")!;
  const gone = { ...n, body };
  assert.equal(moved(parse(body).rows)[0].text, "milk 2L");
  assert.equal(visible(gone).body, "- [ ] eggs");
  assert.equal(plain(body), n.body);
  assert.equal(unhide(body, moved(parse(body).rows)[0]), n.body);
  receive(gone, "abc-1", "milk 2L (oat)");
  assert.equal(gone.body, n.body);
  const renamed = { ...n, body };
  receive(renamed, "abc-1", "cream");
  assert.equal(visible(renamed).body, "- [ ] eggs\n- [ ] cream");
  // Finished-looking rows around a moved one are never cleared with it.
  const held = hide(
    "- [x] a\n  - [x] b",
    parse("- [x] a\n  - [x] b").rows[0].inside[0],
    "task",
    "t",
  )!;
  assert.equal(clear(held), held);
});

test("plain words survive a trip through Markdown", () => {
  for (const text of [
    "5*3*2 1~2瓶 ~a~",
    "snake_case _x_ __y__",
    "[a](b) <b>hi</b> `code` \\n",
    "https://a.b/c_d_e?x=*1*2 看看",
    "# not a heading",
    "&copy; R&D",
    "[x] again",
    "<!-- hm",
  ]) {
    const [row] = rows(add("", [escape(text)]));
    assert.equal(row?.text, text);
  }
  assert.equal(escape("snake_case 1~2瓶 R&D"), "snake_case 1~2瓶 R&D");
});
