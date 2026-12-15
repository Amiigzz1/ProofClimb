"""Synthetic cross-framework evidence checks. No project or test case is executed."""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
import expectations as policy


class Expectations(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(content if isinstance(content, bytes) else content.encode())
        return path

    def inspect(self, *fields):
        return policy.infer(self.root, "books", list(fields) or ["title"])

    def title(self):
        return self.inspect()["rules"]["title"]

    def test_strict_positive_documentation_and_provenance(self):
        body = ("# Current requirements\n"
                "- books.title must be trimmed before saving.\n"
                "يجب حفظ books.code بأحرف كبيرة.\n"
                "books.note must be saved exactly as submitted.\n")
        path = self.write("docs/rules.md", body)
        result = self.inspect("title", "code", "note")
        self.assertEqual(result["gaps"], [])
        for i, (name, transform) in enumerate([("title", "strip"), ("code", "upper"), ("note", "identity")], 2):
            rule = result["rules"][name]
            self.assertEqual((rule["decision"], rule["transform"]), ("supported", transform))
            item = rule["evidence"][0]
            self.assertEqual((item["file"], item["line"]), ("docs/rules.md", i))
            self.assertEqual(item["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
        self.write("docs/rules.md", "books.title must be stored in lowercase.\n")
        self.assertNotEqual(self.title()["evidence"][0]["sha256"], item["sha256"])

    def test_negative_alone_does_not_select_an_alternative(self):
        self.write("README.md", "books.title must not be stored unchanged.\n")
        self.assertEqual(self.title()["decision"], "unknown")
        self.assertTrue(self.title()["evidence"][0]["negative"])
        self.write("docs/rules.md", "يجب حفظ books.title كما هو.\n")
        self.assertEqual(self.title()["decision"], "conflict")
        self.assertIsNone(self.title()["transform"])

    def test_scope_preserves_create_update_and_conflicting_negation(self):
        source = """function test_save() {
    $this->post('/books', ['title' => $label]);
    $this->assertDatabaseHas('books', ['title' => $label]);
}
function test_edit() {
    $this->patchJson('/api/books/4', ['title' => $label]);
    $this->assertDatabaseHas('books', ['title' => trim($label)]);
}"""
        self.write("BookTest.php", source)

        def rule(action):
            return policy.infer(self.root, "books", ["title"], action=action)["rules"]["title"]

        self.assertEqual(rule("create")["transform"], "identity")
        self.assertEqual(rule("update")["transform"], "strip")
        self.assertEqual(rule(None)["decision"], "conflict")
        self.write("README.md", "On update, books.title must not be stored trimmed.\n")
        self.assertEqual(rule("update")["decision"], "conflict")
        self.assertEqual(rule("create")["decision"], "supported")
        self.write("BookTest.php", source.replace("assertDatabaseHas", "assertDatabaseMissing"))
        self.write("README.md", "عند الإنشاء، يجب حفظ books.title كما هو.\n")
        self.assertEqual(rule("create")["decision"], "conflict")
        self.assertEqual(rule("update")["decision"], "unknown")
        with self.assertRaises(ValueError):
            rule("delete")

    def test_unscoped_or_incompatible_paths(self):
        template = """function test_save() {
    $this->%s(%s, ['title' => $label]);
    $this->assertDatabaseHas('books', ['title' => $label]);
}"""
        for method, path in [("post", "'/books/1'"), ("patch", "'/books'"),
                             ("post", "$path"), ("send", "'/books'")]:
            self.write("BookTest.php", template % (method, path))
            self.assertEqual(self.title()["decision"], "unknown")
        self.write("BookTest.php", template % ("post", "route('books.store')"))
        self.assertEqual(self.title()["transform"], "identity")

    def test_general_and_operation_specific_policies(self):
        self.write("docs/contract.md", "On update, books.title must be trimmed before saving.\n"
                   "On create, books.title must be stored unchanged.\n"
                   "books.code must be lowercased before saving.\n")
        for operation, mode in [("create", "identity"), ("update", "strip")]:
            rules = policy.infer(self.root, "books", ["title", "code"], action=operation)["rules"]
            self.assertEqual(rules["title"]["transform"], mode)
            self.assertEqual(rules["title"]["evidence"][0]["action"], operation)
            self.assertEqual(rules["code"]["transform"], "lower")
            self.assertIsNone(rules["code"]["evidence"][0]["action"])

    def test_historical_examples_and_conditional_prose_are_not_requirements(self):
        text = "books.title must be stored verbatim.\n"
        for path in ["archive/rules.md", "CHANGELOG.md", "vendor/policy.md", ".cache/README.md",
                     "docs/old.txt", "private/README.md", "docs/legacy/notes.md"]:
            self.write(path, text)
        self.write("docs/current.md", "<!--\n" + text + "-->\n~~~\n" + text + "~~~\n"
                   "books.title must be stored unchanged if the client opts in.\n"
                   "other.title must be stored unchanged.\n"
                   "# History\n## Former rule\n" + text)
        self.assertEqual(self.title()["evidence"], [])

    def test_laravel_maps_the_variable_submitted_in_the_same_test(self):
        body = """<?php
public function test_save(): void {
    $value = 'unreported-sample';
    $payload = [
        'title' => $value,
        'code' => 'unused',
    ];
    $response = $this->postJson('/api/v1/books', $payload);
    $response->assertCreated();
    $this->assertDatabaseHas('books', [
        'title' => trim($value),
        'code' => strtoupper($payload['code']),
    ]);
}
"""
        self.write("tests/BookTest.php", body)
        result = self.inspect("title", "code")
        for key, expected in [("title", "strip"), ("code", "upper")]:
            item = result["rules"][key]
            self.assertEqual(item["transform"], expected)
            self.assertEqual(item["evidence"][0]["input_line"], 8)
            self.assertEqual(item["evidence"][0]["line"], 10)
        self.assertNotIn("unreported-sample", json.dumps(result))

    def test_expected_expression_must_reference_the_submitted_field(self):
        body = """<?php
function test_save() {
    $this->post('/books', ['title' => $label, 'code' => $other]);
    $this->assertDatabaseHas('books', ['title' => $label]);
}
"""
        self.write("BookTest.php", body)
        self.assertEqual(self.title()["transform"], "identity")
        for old, new in [("'/books'", "'/catalog'"), ("'books',", "'authors',"),
                         ("assertDatabaseHas", "assertDatabaseMissing"),
                         ("'title' => $label]);", "'title' => $other]);"),
                         ("$label", "'same-literal'"), ("$other", "$label"),
                         ("function test_save", "function test_legacy_save")]:
            with self.subTest(change=new):
                self.write("BookTest.php", body.replace(old, new))
                self.assertEqual(self.title()["decision"], "unknown")

    def test_jest_hook_requires_a_persisted_read(self):
        body = """it('persists a title', async () => {
  const payload = {title: 'example'};
  await request(app).post('/books').send(payload);
  expect(await db.books.findUnique({where:{id:1}})).toMatchObject({title: payload.title.toLowerCase()});
});"""
        self.write("book.spec.ts", body)
        self.assertEqual(self.title()["transform"], "lower")
        for old, new in [("db.books", "response.body"), (".toMatchObject", ".not.toMatchObject"),
                         ("payload.title", "payload.code"), ("it(", "it.skip("),
                         ("persists a title", "legacy title rule"),
                         ("const payload", "return;\n  const payload")]:
            with self.subTest(change=new):
                self.write("book.spec.ts", body.replace(old, new))
                self.assertEqual(self.title()["decision"], "unknown")

    def test_python_store_read_and_conflicting_documentation(self):
        body = """raise RuntimeError('must never run')
def test_new_book():
    fields = {'title': 'example'}
    client.post('/books/', data=fields)
    assert db['books'].get(id=1)['title'] == fields['title'].strip()
"""
        self.write("tests/test_books.py", body)
        self.assertEqual(self.title()["transform"], "strip")
        self.write("docs/requirements.md", "books.title must be stored in uppercase.")
        self.assertEqual(self.title()["decision"], "conflict")
        self.assertIsNone(self.title()["transform"])
        self.assertEqual(len(self.title()["evidence"]), 2)

    def test_do_not_cross_test_boundaries_or_reassignments(self):
        body = """def test_new_book():
    fields = {'title': 'sample'}
    client.post('/books', data=fields)
    assert db.books.first().title == fields['title']
"""
        self.write("test_books.py", body)
        self.assertEqual(self.title()["transform"], "identity")
        for statement in ["def test_another():\n", "    fields = {'title':'other'}\n",
                          "    fields['title'] = 'other'\n", "    client.post('/books', fields)\n"]:
            with self.subTest(change=statement):
                self.write("test_books.py", body.replace("    assert", statement + "    assert"))
                self.assertEqual(self.title()["decision"], "unknown")

    def test_go_store_return_contract_is_identified_separately(self):
        body = """package example
func TestLabel(t *testing.T) {
    input := &model.Label{
        DisplayName: "sample",
        Key: "first",
    }
    saved, err := db.CreateLabel(ctx, input)
    require.NoError(t, err)
    require.Equal(t, input.DisplayName, saved.DisplayName)
}
"""
        def label(text):
            self.write("store/label_test.go", text)
            return policy.infer(self.root, "label", ["display_name"])["rules"]["display_name"]

        result = label(body)
        self.assertEqual(result["transform"], "identity")
        self.assertEqual(result["evidence"][0]["source"], "store-test")
        self.assertEqual(result["evidence"][0]["line"], 9)
        self.assertEqual(result["evidence"][0]["action"], "create")
        self.assertEqual(policy.infer(self.root, "label", ["display_name"], action="update")
                         ["rules"]["display_name"]["decision"], "unknown")
        for a, b in [("CreateLabel", "CreateOrder"), ("input.DisplayName", "other.DisplayName"),
                     ("saved.DisplayName", "saved.Key"), ("require.Equal", "require.NotEqual"),
                     ("require.NoError(t, err)", "saved.DisplayName = input.DisplayName")]:
            with self.subTest(change=b):
                self.assertEqual(label(body.replace(a, b))["decision"], "unknown")

    def test_comments_strings_implementation_and_malformed_inputs(self):
        body = """function test_title() {
    $this->post('/books', ['title' => $label]);
    $this->assertDatabaseHas('books', ['title' => $label]);
}"""
        self.write("src/handler.php", body)
        self.write("tests/CommentTest.php", "<?php\n/*\n" + body + "\n*/\n")
        self.write("test_doc.py", '"""books.title must be stored unchanged."""\n')
        self.assertEqual(self.title()["evidence"], [])
        self.write("tests/InvalidTest.php", body[:-1])
        self.write("test_bad.py", "def test_save(:\n  books)")
        self.assertIn("unparsed-test", self.inspect()["gaps"])
        self.assertEqual(self.title()["decision"], "unknown")

    def test_bounded_scope_and_links(self):
        with tempfile.TemporaryDirectory() as elsewhere:
            real = Path(elsewhere) / "notes.md"
            real.write_bytes(b"books.title must be stored trimmed.")
            os.link(real, self.root / "notes.md")
            self.assertEqual(self.title()["evidence"], [])
        self.write("rules.md", "books.title must be stored unchanged.")
        self.write("bad.md", b"\xff")
        self.assertIn("unreadable", self.inspect()["gaps"])
        with patch.object(policy, "_MAX_FILES", 1):
            self.assertIn("scan-limit", self.inspect()["gaps"])
            self.assertEqual(self.title()["decision"], "unknown")
        with patch.object(policy, "_MAX_FILE", 4):
            self.assertIn("oversized", self.inspect()["gaps"])

    def test_cache_reuses_facts_but_rechecks_action_content_path_and_scope(self):
        body = ("On create, books.title must be stored in lowercase.\n"
                "On update, books.title must be stored in uppercase.\n"
                "books.code must be stored unchanged.\n"
                "A synthetic note not for release.\n")
        path = self.write("docs/mapping.md", body)

        def title(action):
            return policy.infer(self.root, "books", ["title"], action=action)["rules"]["title"]

        with patch.object(policy, "_CACHE", policy.OrderedDict()), patch.object(
                policy, "_documentation", wraps=policy._documentation) as parse:
            first = title("create")
            self.assertEqual(first["transform"], "lower")
            first["evidence"].clear()
            self.assertEqual(title("update")["transform"], "upper")
            self.assertEqual(len(title("create")["evidence"]), 1)
            self.assertEqual(parse.call_count, 1)
            self.assertNotIn("synthetic note", repr(policy._CACHE))
            self.assertNotIn("mapping.md", repr(policy._CACHE))
            self.assertEqual(self.inspect("code")["rules"]["code"]["transform"], "identity")
            self.assertEqual(parse.call_count, 2)
            original = path.stat()
            self.write("docs/mapping.md", body.replace("lowercase", "uppercase"))
            os.utime(path, ns=(original.st_atime_ns, original.st_mtime_ns))
            self.assertEqual(title("create")["transform"], "upper")
            self.assertEqual(parse.call_count, 3)
            path.rename(self.root / "new.md")
            self.assertEqual(title("create")["evidence"][0]["file"], "new.md")
            (self.root / "new.md").unlink()
            self.assertEqual(title("create")["decision"], "unknown")

    def test_invalid_scope(self):
        for table, fields in [("bad.path", ["id"]), ("books", ["id", "id"]), ("books", []),
                              ("books", ["email"]), ("books", "title")]:
            with self.subTest(table=table, fields=fields), self.assertRaises(ValueError):
                policy.infer(self.root, table, fields)


if __name__ == "__main__":
    unittest.main()
